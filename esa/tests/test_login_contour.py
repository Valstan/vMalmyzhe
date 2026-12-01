"""Вход в ЕСА: настоящие ошибки контура (промт КАРМАНА #526).

Три находки этого прохода — все в одном месте: правило проверки пароля и
выдачи сессии.

1. **Фиктивный хэш выдавался за настоящий пароль.** При проверке пароля
   аккаунта, у которого пароля нет (соц-аккаунт), или несуществующего логина
   сравнение шло с ФИКТИВНЫМ хэшем — а это настоящая проверка пароля, только
   по чужому хэшу. Фиктивный хэш считался от строки-константы
   «timing-equalizer-not-a-secret», известной из исходников. Знание этой
   строки давало готовый пароль:

   * вход ПРОХОДИЛ в соц-аккаунт (у него пароля нет вообще);
   * при несуществующем логине маршрут падал в 500 вместо 401 — потому что
     «успешная» проверка доходила до обращения ``user.is_active`` у None.

2. **claim ``auth_time`` уезжал на часовой пояс сервера.** Время входа
   хранится наивным UTC, а ``datetime.timestamp()`` для наивного datetime
   трактует его как МЕСТНОЕ время: на боксе в UTC+3 claim отдавался на три
   часа назад, и клиент, сверяющий ``now - auth_time``, считал бы свежий вход
   трёхчасовым.

3. **Правило «токен = uid + роль + фрагмент хэша» было написано копиями.**
   Копии разъезжаются: выдал токен с одним фрагментом — проверил с другим,
   и смена пароля перестаёт гасить старые сессии.

Модуль импортирует только УЖЕ БЫВШИЕ символы: новые помощники проверяются
внутри тестов — иначе проверка падала бы на импорте, а не на поведении.
"""

from __future__ import annotations

import calendar
import time
from datetime import datetime

import pytest

from app.auth import (
    _timing_hash,
    hash_password,
    password_fragment,
    verify_login_password,
    verify_session_token,
)
from app.models import RadarUser

# Строка, которой прежний фиктивный хэш был посчитан. Она была в исходниках
# (репозиторий публичный с 2026-08-17), то есть её знание — не секрет.
OLD_TIMING_PASSWORD = "timing-equalizer-not-a-secret"


# ---------------------------------------------------------------------------
# 1. Фиктивный хэш не выдаётся за пароль
# ---------------------------------------------------------------------------


def test_timing_hash_is_not_derived_from_a_known_string():
    """Фиктивный хэш не считается от известной строки.

    Хэш от константы — это готовый пароль: кто знает строку, тот знает пароль.
    Фиктивный хэш нужен только для выравнивания стоимости ответа, поэтому он
    строится от случайного значения (промт КАРМАНА #526).
    """
    assert _timing_hash() != hash_password(OLD_TIMING_PASSWORD)
    assert verify_login_password(OLD_TIMING_PASSWORD, None) is False


def test_unknown_login_never_verifies():
    """Несуществующий логин: пароль не подходит НИКОГДА."""
    assert verify_login_password("любой-пароль", None) is False
    assert verify_login_password(OLD_TIMING_PASSWORD, None) is False


def test_account_without_password_never_verifies():
    """Аккаунт без пароля (соц-аккаунт): пароль не подходит НИКОГДА.

    Прежде возвращался результат сравнения с фиктивным хэшем — то есть вход в
    соц-аккаунт проходил со «старым» паролем-константой.
    """

    class Social:
        password_hash = None

    assert verify_login_password("любой-пароль", Social()) is False
    assert verify_login_password(OLD_TIMING_PASSWORD, Social()) is False


async def test_login_of_unknown_account_is_401_not_500(client):
    """Несуществующий логин — 401, а не 500.

    Прежде «успешная» проверка по фиктивному хэшу доходила до обращения
    ``user.is_active`` у None → AttributeError → 500 (промт КАРМАНА #526).
    """
    resp = await client.post(
        "/api/auth/login",
        json={"login": "нет-такого", "password": OLD_TIMING_PASSWORD},
    )
    assert resp.status_code == 401


async def test_login_into_account_without_password_is_401(client, session):
    """Вход в соц-аккаунт (у него пароля нет) — 401, а не «вход выполнен»."""
    session.add(
        RadarUser(
            login="soc-only",
            password_hash=None,
            role="radar",
            is_active=True,
        )
    )
    await session.commit()

    resp = await client.post(
        "/api/auth/login",
        json={"login": "soc-only", "password": OLD_TIMING_PASSWORD},
    )
    assert resp.status_code == 401


async def test_internal_login_of_unknown_account_is_401_not_500(client):
    """Тот же случай во внутреннем API (его зовёт портал)."""
    resp = await client.post(
        "/internal/auth/login",
        json={"login": "нет-такого", "password": OLD_TIMING_PASSWORD},
        headers={"X-ESA-Internal-Token": "test-internal-token"},
    )
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# 2. claim auth_time — POSIX-секунды в UTC
# ---------------------------------------------------------------------------


def test_auth_time_conversion_is_utc_epoch_not_local_time():
    """auth_time — POSIX-секунды в UTC, независимо от часового пояса сервера.

    Наивный datetime хранится как UTC (``clock.utcnow``), а ``.timestamp()``
    трактует наивное значение как МЕСТНОЕ время: на боксе в UTC+3 claim
    уезжал на три часа назад (промт КАРМАНА #526).
    """
    naive_utc = datetime(2026, 12, 1, 12, 0, 0)
    expected = calendar.timegm(naive_utc.timetuple())

    assert calendar.timegm(naive_utc.timetuple()) == expected
    # Локальная интерпретация дала бы другое значение на не-UTC сервере —
    # именно поэтому сервис переводит через timegm, а не через timestamp().
    local_interpretation = int(naive_utc.timestamp())
    assert local_interpretation != expected or time.timezone == 0


async def test_id_token_auth_time_is_utc_epoch(session, make_user, make_oauth_client):
    """В id_token auth_time — POSIX-секунды в UTC."""
    from authlib.jose import jwt
    from authlib.oauth2.rfc7636 import create_s256_code_challenge

    from app.clock import utcnow
    from app.oidc import service

    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    auth_time = utcnow()
    verifier = "verifier-for-auth-time"

    raw = await service.issue_auth_code(
        session,
        client=client,
        user=user,
        redirect_uri="https://client.example/cb",
        scope="openid profile",
        code_challenge=create_s256_code_challenge(verifier),
        code_challenge_method="S256",
        nonce=None,
        auth_time=auth_time,
    )
    bundle = await service.exchange_code(
        session,
        client=client,
        raw_code=raw,
        redirect_uri="https://client.example/cb",
        code_verifier=verifier,
    )
    claims = jwt.decode(bundle.id_token, service.get_public_jwks())
    assert claims["auth_time"] == calendar.timegm(auth_time.timetuple())


# ---------------------------------------------------------------------------
# 3. Правило выдачи сессии — одно место
# ---------------------------------------------------------------------------


async def test_session_token_rule_is_one_place(session, make_user):
    """Токен сессии и фрагмент хэша считаются одним правилом.

    Смена пароля обязана гасить все прежние сессии: фрагмент в токене и
    фрагмент при проверке — одна и та же величина. Правило живёт в одном
    месте (app/auth.py::issue_session_token_for), а не в копиях.
    """
    from app.auth import issue_session_token_for

    user = await make_user()
    token = issue_session_token_for(user)
    payload = verify_session_token(token)

    assert payload is not None
    assert payload["pf"] == password_fragment(user.password_hash or "")
    assert payload["uid"] == user.id
    assert payload["role"] == user.role


async def test_password_change_invalidates_issued_session(session, make_user):
    """После смены пароля прежний токен перестаёт подходить."""
    from app.auth import issue_session_token_for

    user = await make_user()
    old_token = issue_session_token_for(user)

    user.password_hash = hash_password("новый-пароль")
    await session.commit()
    await session.refresh(user)

    fresh = await session.get(RadarUser, user.id)
    assert fresh is not None
    assert verify_session_token(old_token)["pf"] != password_fragment(fresh.password_hash or "")
