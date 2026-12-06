"""Сканер копий и поведение: правило «срок подписанного блоба» — ОДНО место.

Причина (промт КАРМАНА #1404). Подписанный блоб с полем ``exp`` носят ДВА
независимых носителя:

- сессионный токен ЕСА (``app/auth.py``);
- подписанный state-blob ВК-входа (``app/oidc/vk_upstream.py``).

И запись срока, и его проверка были написаны в каждом носителе СВОИМИ словами
— четыре места, символ в символ одно и то же:

- ``app/auth.py::issue_session_token`` — ``"exp": int(now + ttl_seconds)``;
- ``app/oidc/vk_upstream.py::sign_oauth_state`` — ``body["exp"] = int(now + OAUTH_STATE_TTL)``;
- ``app/auth.py::verify_session_token`` — ``int(payload.get("exp", 0)) <= now``;
- ``app/oidc/vk_upstream.py::verify_oauth_state`` — то же выражение.

Копия копия: правка в одной копии не доезжала до другой — ровно тот дефект
(«правка в одной копии — не правка, а расхождение»), который проект закрывает
для правил cookie (#1218, #1240, #1361), для значений извне (#1338) и для
адреса возврата (#554, #1149, #1338, #1389). И сканера копий на это правило
не было: прежние сканеры смотрели на другие признаки.

Теперь правило одно — ``app/signed.py``: запись срока
(``seal_signed_with_expiry``) и его проверка (``open_signed_fresh``), а
потребители берут их оттуда.

Проверка живёт отдельным модулем, а не в тесте самого правила: так она падает
ПОНЯТНЫМ сообщением даже когда помощников ещё нет (то есть на прежнем коде),
а не ошибкой импорта при сборе тестов.
"""

from __future__ import annotations

import os
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent

# Признак копии — ВЫРАЖЕНИЕ правила, а не форма вызова: копии писались и как
# ``payload.get("exp", 0)``, и как ``payload.get('exp')``.
CHECK_EXPRESSION = 'get("exp"'

# Признак копии — запись срока. Берём форму индексации (``["exp"]``): у
# JWT-claim'ов в ``app/oidc/service.py`` срок записан литералом (``"exp":``),
# и это другое правило (срок токена OIDC, а не срок подписанного блоба).
WRITE_EXPRESSION = '["exp"]'


def _holders(expression: str) -> set[str]:
    return {
        path.relative_to(APP_DIR).as_posix()
        for path in (APP_DIR / "app").rglob("*.py")
        if expression in path.read_text(encoding="utf-8")
    }


def test_signed_expiry_check_lives_in_one_place_only():
    """Проверка срока подписанного блоба написана ровно в одном месте."""
    holders = _holders(CHECK_EXPRESSION)

    assert holders == {"app/signed.py"}, (
        "правило «срок подписанного блоба» продублировано: выражение проверки "
        f"живёт вне app/signed.py — {sorted(holders)}"
    )


def test_signed_expiry_write_lives_in_one_place_only():
    """Запись срока подписанного блоба написана ровно в одном месте."""
    holders = _holders(WRITE_EXPRESSION)

    assert holders == {"app/signed.py"}, (
        "правило «запись срока подписанного блоба» продублировано: выражение "
        f"живёт вне app/signed.py — {sorted(holders)}"
    )


def test_both_consumers_take_the_rule_from_signed():
    """Оба носителя берут правило из ``app/signed.py``."""
    auth = (APP_DIR / "app" / "auth.py").read_text(encoding="utf-8")
    vk_upstream = (APP_DIR / "app" / "oidc" / "vk_upstream.py").read_text(encoding="utf-8")

    assert "from .signed import" in auth, "auth.py должен брать правило из app/signed.py"
    assert "seal_signed_with_expiry" in auth, "auth.py должен писать срок общим помощником"
    assert "open_signed_fresh" in auth, "auth.py должен проверять срок общим помощником"

    assert "from ..signed import" in vk_upstream, (
        "vk_upstream.py должен брать правило из app/signed.py"
    )
    assert "seal_signed_with_expiry" in vk_upstream, (
        "vk_upstream.py должен писать срок общим помощником"
    )
    assert "open_signed_fresh" in vk_upstream, (
        "vk_upstream.py должен проверять срок общим помощником"
    )


def test_signed_expired_answers_the_same_way_as_the_old_expressions():
    """Поведение помощника — прежнее: та же граница, тот же ответ."""
    from app.signed import signed_expired

    # exp — момент, в который блоб УЖЕ мёртв (сравнение «включительно»).
    assert signed_expired({"exp": 100}, 100) is True
    assert signed_expired({"exp": 99}, 100) is True
    assert signed_expired({"exp": 101}, 100) is False
    # Блок без срока и блок с нечисловым сроком — недействительны.
    assert signed_expired({}, 100) is True
    assert signed_expired({"exp": "завтра"}, 100) is True
    assert signed_expired({"exp": None}, 100) is True


def test_open_signed_fresh_returns_none_for_expired_blob():
    """Истёкший блоб — «не наш», а не исключение."""
    from app.signed import open_signed_fresh, seal_signed

    secret = os.environ["ESA_WEB_SECRET"].encode()
    blob = seal_signed({"uid": 1, "exp": 100}, secret)

    assert open_signed_fresh(blob, secret, now=99) == {"uid": 1, "exp": 100}
    assert open_signed_fresh(blob, secret, now=100) is None
    # Подпись не сошлась — то же самое.
    assert open_signed_fresh(blob, b"other-secret", now=99) is None


def test_session_token_format_is_unchanged():
    """Токен сессии — байт-в-байт тот же, что и до правки.

    Формат токена — публичный контракт сервиса (от него зависят живые
    сессии): правка правила не должна была изменить ни байта.
    """
    from app.auth import issue_session_token
    from app.signed import seal_signed

    secret = os.environ["ESA_WEB_SECRET"].encode()
    now = 1_000_000.0
    expected = seal_signed(
        {
            "uid": 7,
            "role": "radar",
            "pf": "abcdef012345",
            "iat": int(now),
            "exp": int(now + 60),
        },
        secret,
    )

    assert issue_session_token(7, "radar", "abcdef012345", 60, _now=now) == expected


def test_vk_state_blob_format_is_unchanged():
    """state-blob ВК-входа — байт-в-байт тот же, что и до правки."""
    from app.oidc.vk_upstream import OAUTH_STATE_TTL, sign_oauth_state
    from app.signed import seal_signed

    secret = os.environ["ESA_WEB_SECRET"].encode()
    now = 1_000_000.0
    expected = seal_signed(
        {"st": "state-1", "cv": "verifier-1", "exp": int(now + OAUTH_STATE_TTL)},
        secret,
    )

    assert sign_oauth_state({"st": "state-1", "cv": "verifier-1"}, _now=now) == expected


def test_expired_session_token_and_state_blob_are_rejected():
    """Истёкший токен и истёкший state-blob не принимаются (поведение прежнее)."""
    from app.auth import issue_session_token, verify_session_token
    from app.oidc.vk_upstream import sign_oauth_state, verify_oauth_state

    now = 1_000_000.0
    token = issue_session_token(7, "radar", "abcdef012345", 60, _now=now)
    blob = sign_oauth_state({"st": "state-1", "cv": "verifier-1"}, _now=now)

    assert verify_session_token(token, _now=now + 59) is not None
    assert verify_session_token(token, _now=now + 60) is None
    assert verify_oauth_state(blob, _now=now + 599) is not None
    assert verify_oauth_state(blob, _now=now + 600) is None
