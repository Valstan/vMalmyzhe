"""Ядро OIDC-провайдера ЕСА: коды, токены, PKCE, ротация refresh.

Перенесено из ``modules/radar_id/service.py`` Сарафана. Семантика эндпоинтов,
коды ошибок и HTTP-статусы — те же: от них зависят живые клиенты (trener,
Сабантуй, Казанская, портал).

Безопасность:
- authorization code: single-use (``used_at``), TTL ~60с, хранится sha256;
- PKCE S256 обязателен для public-клиентов, поддержан для confidential;
- access/id_token — короткие RS256 JWT (kid в header);
- refresh: непрозрачный токен (sha256 в БД), ротация на каждый refresh,
  family-based reuse-detection: предъявление уже погашенного токена
  отзывает всю family.
"""

from __future__ import annotations

import calendar
import hashlib
import logging
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from authlib.jose import jwt
from authlib.oauth2.rfc7636 import create_s256_code_challenge
from sqlalchemy import select, update

from ..auth import verify_password
from ..clock import utcnow
from ..config import (
    SUPPORTED_SCOPES,
    get_access_token_ttl,
    get_auth_code_ttl,
    get_issuer,
    get_refresh_ttl_days,
)
from ..hostnames import ascii_host
from ..models import OAuthAuthCode, OAuthClient, OAuthRefreshToken, RadarUser
from ..return_target import is_unsafe_value
from .keys import get_kid, get_public_jwks, get_signing_key

logger = logging.getLogger(__name__)
audit = logging.getLogger("esa.audit")


class OidcError(Exception):
    """Протокольная ошибка OIDC (код по RFC 6749 + человекочитаемое описание)."""

    def __init__(self, error: str, description: str = ""):
        super().__init__(description or error)
        self.error = error
        self.description = description


@dataclass
class TokenBundle:
    """Ответ token-эндпоинта."""

    access_token: str
    id_token: Optional[str]
    refresh_token: Optional[str]
    expires_in: int
    scope: str
    token_type: str = "Bearer"

    def as_response(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "access_token": self.access_token,
            "token_type": self.token_type,
            "expires_in": self.expires_in,
            "scope": self.scope,
        }
        if self.id_token:
            out["id_token"] = self.id_token
        if self.refresh_token:
            out["refresh_token"] = self.refresh_token
        return out


def _sha256(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _utcnow() -> datetime:
    return utcnow()


# ---------------------------------------------------------------------------
# Клиенты и scopes
# ---------------------------------------------------------------------------


async def get_client(session, client_id: str) -> Optional[OAuthClient]:
    if not client_id:
        return None
    row = (
        await session.execute(
            select(OAuthClient).where(
                OAuthClient.client_id == client_id, OAuthClient.is_active.is_(True)
            )
        )
    ).scalar_one_or_none()
    return row


async def authenticate_client(session, client_id: str, client_secret: Optional[str]) -> OAuthClient:
    """Аутентификация клиента на token-эндпоинте.

    Confidential — обязателен верный secret (scrypt-hash в БД);
    public (без secret_hash) — client_id + PKCE (проверяется на обмене кода).
    """
    client = await get_client(session, client_id)
    if client is None:
        raise OidcError("invalid_client", "unknown client_id")
    if client.is_confidential:
        if not client_secret or not client.client_secret_hash:
            raise OidcError("invalid_client", "client authentication required")
        if not verify_password(client_secret, client.client_secret_hash):
            raise OidcError("invalid_client", "bad client credentials")
    return client


def resolve_scope(client: OAuthClient, requested: str) -> str:
    """Пересечение requested ∩ allowed(client) ∩ SUPPORTED; openid обязателен.

    Порядок канонический (по SUPPORTED_SCOPES) — детерминизм для тестов/логов.
    """
    req = set((requested or "").split())
    if "openid" not in req:
        raise OidcError("invalid_scope", "scope must include openid")
    allowed = set(client.scope_list()) & set(SUPPORTED_SCOPES)
    granted = req & allowed
    if "openid" not in granted:
        raise OidcError("invalid_scope", "client is not allowed to use openid")
    return " ".join(s for s in SUPPORTED_SCOPES if s in granted)


def validate_redirect_uri(client: OAuthClient, redirect_uri: str) -> None:
    """Точное совпадение с allowlist'ом (символ-в-символ, punycode — G108)."""
    uris = client.redirect_uris or []
    if not redirect_uri or redirect_uri not in uris:
        raise OidcError("invalid_request", "redirect_uri is not registered for this client")


# ---------------------------------------------------------------------------
# Граница значений, которые кладутся в строку authorization code
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #789). ``code_challenge`` и ``nonce`` приходят из
# запроса клиента, а колонки в БД ограничены: ``oauth_auth_codes.code_challenge``
# — ``varchar(128)``, ``oauth_auth_codes.nonce`` — ``varchar(255)``. Длинное
# значение упиралось в ограничение колонки: Postgres отдавал «value too long for
# type character varying(128)», то есть 500 на ПУБЛИЧНОМ ``/oidc/authorize``
# вместо отказа по существу. Проверка — на границе, до записи: мусорный
# параметр = ``invalid_request`` (клиенту), а не падение сервиса.
#
# Потолки — по ширине колонок, то есть ровно то, что база примет без ошибки.
# Ничего живого не отсекается: ``code_challenge`` по RFC 7636 — это
# BASE64URL(SHA256(verifier)), 43 символа; ``nonce`` — непрозрачная строка.
MAX_CODE_CHALLENGE_LEN = 128
MAX_NONCE_LEN = 255


def check_code_row_values(code_challenge: Optional[str], nonce: Optional[str]) -> None:
    """Проверить значения, которые лягут в строку кода (до записи в БД).

    Одно место на сервис: правило живёт тут, а не в маршруте authorize, — иначе
    следующий вызывающий правило обойдёт.
    """
    if code_challenge and len(code_challenge) > MAX_CODE_CHALLENGE_LEN:
        raise OidcError("invalid_request", "code_challenge is too long")
    if nonce and len(nonce) > MAX_NONCE_LEN:
        raise OidcError("invalid_request", "nonce is too long")


# ---------------------------------------------------------------------------
# Граница значений, которые приходят на token-эндпоинт извне
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #928). ``code_verifier`` приходит ИЗВНЕ (публичный
# ``POST /oidc/token``), а S256-хэш по RFC 7636 считается от ASCII-представления
# verifier'а: ``create_s256_code_challenge`` кодирует строку в ASCII. Не-ASCII
# символ (кириллица, эмодзи) даёт ``UnicodeEncodeError`` — и исключение уходило
# наружу, потому что маршрут ловит только ``OidcError``. То есть мусорный
# параметр уводил ПУБЛИЧНЫЙ эндпоинт в 500 вместо отказа по существу.
#
# Тот же класс, что закрыт для ``code_challenge``/``nonce`` (промт КАРМАНА
# #789): значение извне проверяется на границе, а не роняет сервис.
#
# Проверяем ТОЛЬКО то, что ломает сервис (не-ASCII). Длину и алфавит RFC 7636
# не режем: живые клиенты (trener, Сабантуй, Казанская, портал) присылают
# verifier'ы короче 43 символов, и отказ по длине сломал бы вход. Отказ по
# существу тот же, что при несовпадении хэшей (``invalid_grant``) — снаружи не
# видно, чем именно verifier неугоден.


def check_code_verifier(code_verifier: Optional[str]) -> str:
    """Проверить ``code_verifier`` и вернить пригодную строку.

    Одно место на сервис: значение приходит извне, а хэш считается от
    ASCII-представления строки.
    """
    if not code_verifier:
        raise OidcError("invalid_grant", "code_verifier required")
    if not code_verifier.isascii():
        raise OidcError("invalid_grant", "PKCE verification failed")
    return code_verifier


# ---------------------------------------------------------------------------
# Свежесть аутентификации: prompt и max_age (OIDC Core §3.1.2.1)
# ---------------------------------------------------------------------------
#
# Что ЕСА умеет на самом деле. `consent` и `select_account` сюда не входят
# СОЗНАТЕЛЬНО: consent-экрана нет (клиенты first-party, ADR-0002 §8), выбора
# аккаунта нет тоже. Спек в этом случае требует не «тихо проигнорировать», а
# вернуть клиенту честный отказ — `consent_required` / `account_selection_required`.
PROMPT_SUPPORTED = frozenset({"none", "login"})
PROMPT_KNOWN = PROMPT_SUPPORTED | frozenset({"consent", "select_account"})

_PROMPT_REFUSAL = {
    "consent": ("consent_required", "consent screen is not implemented"),
    "select_account": ("account_selection_required", "account selection is not implemented"),
}


def parse_prompt(raw: Optional[str]) -> frozenset:
    """Разобрать параметр ``prompt`` (space-delimited, регистрозависимый).

    Неизвестное значение — `invalid_request`: молча съесть его нельзя, иначе
    клиент решит, что его требование выполнено. По той же причине `none`
    вместе с чем-либо ещё — ошибка: «не показывай UI» и «покажи UI»
    одновременно неисполнимы.
    """
    values = frozenset((raw or "").split())
    if not values:
        return frozenset()
    unknown = values - PROMPT_KNOWN
    if unknown:
        raise OidcError("invalid_request", f"unsupported prompt value: {' '.join(sorted(unknown))}")
    if "none" in values and len(values) > 1:
        raise OidcError("invalid_request", "prompt=none cannot be combined with other values")
    for value, (error, description) in _PROMPT_REFUSAL.items():
        if value in values:
            raise OidcError(error, description)
    return values


def parse_max_age(raw: Optional[str]) -> Optional[int]:
    """``max_age`` в секундах: неотрицательное целое либо отсутствует."""
    if raw is None or raw == "":
        return None
    try:
        seconds = int(raw)
    except (TypeError, ValueError):
        raise OidcError("invalid_request", "max_age must be an integer number of seconds")
    if seconds < 0:
        raise OidcError("invalid_request", "max_age must not be negative")
    return seconds


def needs_reauth(
    *,
    prompt: frozenset,
    max_age: Optional[int],
    auth_time: Optional[datetime],
    now: Optional[datetime] = None,
    reauth_since: Optional[datetime] = None,
) -> bool:
    """Нужна ли СВЕЖАЯ аутентификация для этого запроса.

    Два независимых требования, оба сводятся к «вход должен быть новее X»:

    * ``max_age=N`` — вход не старше N секунд. Неизвестное время входа
      (сессия без ``iat``) требование **не выполняет**: доказать свежесть
      нечем, а клиент попросил именно доказательство;
    * ``prompt=login`` — вход должен произойти **заново, в рамках этого
      запроса**. Точка отсчёта приезжает в ``reauth_since`` (подписанная
      метка, поставленная при первом заходе на этот же authorize). Без метки
      требование не выполнено никогда — иначе достаточно старой сессии, и
      `prompt=login` превращается в украшение.

    Функция ничего не делает и ни на что не смотрит, кроме аргументов, —
    решение о редиректе принимает HTTP-слой.
    """
    now = now or _utcnow()
    if max_age is not None:
        if auth_time is None or (now - auth_time).total_seconds() > max_age:
            return True
    if "login" in prompt:
        if auth_time is None or reauth_since is None or auth_time < reauth_since:
            return True
    return False


# ---------------------------------------------------------------------------
# Authorization code
# ---------------------------------------------------------------------------


async def issue_auth_code(
    session,
    *,
    client: OAuthClient,
    user: RadarUser,
    redirect_uri: str,
    scope: str,
    code_challenge: Optional[str],
    code_challenge_method: Optional[str],
    nonce: Optional[str],
    auth_time: Optional[datetime] = None,
) -> str:
    """Выдать одноразовый authorization code (возвращает сырой код).

    ``auth_time`` — когда человек РЕАЛЬНО аутентифицировался (``iat`` его
    сессии). ``None`` (старая cookie без ``iat``) сохраняется как ``NULL`` и в
    ID-токен не попадает — отсутствующий claim честнее подставленного.
    """
    if code_challenge:
        if (code_challenge_method or "S256") != "S256":
            raise OidcError("invalid_request", "only S256 code_challenge_method is supported")
    elif not client.is_confidential:
        # Public-клиент без PKCE — запрещено (MUST).
        raise OidcError("invalid_request", "PKCE (S256) is required for public clients")
    # Граница значений, которые лягут в строку кода: длинный challenge или
    # nonce роняли запись в БД (500 на публичном /oidc/authorize) — теперь это
    # протокольный отказ по существу (промт КАРМАНА #789).
    check_code_row_values(code_challenge, nonce)

    raw = secrets.token_urlsafe(32)
    now = _utcnow()
    session.add(
        OAuthAuthCode(
            code_hash=_sha256(raw),
            client_id=client.client_id,
            user_id=user.id,
            redirect_uri=redirect_uri,
            scope=scope,
            code_challenge=code_challenge,
            code_challenge_method="S256" if code_challenge else None,
            nonce=nonce,
            auth_time=auth_time,
            expires_at=now + timedelta(seconds=get_auth_code_ttl()),
        )
    )
    await session.commit()
    audit.info(
        "authorize: code issued client=%s sub=%s scope=%s", client.client_id, user.sub, scope
    )
    return raw


# ---------------------------------------------------------------------------
# Подпись токенов
# ---------------------------------------------------------------------------


def _sign(payload: Dict[str, Any]) -> str:
    header = {"alg": "RS256", "kid": get_kid()}
    return jwt.encode(header, payload, get_signing_key()).decode()


def _id_token_claims(
    user: RadarUser,
    client_id: str,
    scope: str,
    *,
    nonce: Optional[str],
    auth_time: Optional[datetime],
) -> Dict[str, Any]:
    """Claims ID-токена. ``auth_time`` заявляется, только если он известен.

    OIDC Core §2 делает `auth_time` обязательным лишь когда клиент попросил
    (`max_age` / `auth_time` в essential claims) — а вот НЕВЕРНЫЙ `auth_time`
    не разрешён никогда: на нём клиент строит решение «пора ли переспросить
    пароль». Поэтому неизвестное время входа (сессия, выданная до появления
    ``iat``) даёт отсутствующий claim, а не подставленное «сейчас».

    ⚠️ Значение — POSIX-секунды в UTC (промт КАРМАНА #526). ``auth_time``
    хранится наивным UTC (``clock.utcnow`` — наивный UTC), а
    ``datetime.timestamp()`` для наивного datetime ТРАКТУЕТ его как МЕСТНОЕ
    время: на боксе в часовом поясе UTC+3 (Москва) claim уезжал на три часа
    назад — клиент, сверяющий ``now - auth_time``, считал бы свежий вход
    трёхчасовым. Перевод делается явно через ``timegm`` (наивный UTC → POSIX).
    """
    now = int(time.time())
    claims: Dict[str, Any] = {
        "iss": get_issuer(),
        "sub": user.sub,
        "aud": client_id,
        "iat": now,
        "exp": now + get_access_token_ttl(),
    }
    if auth_time is not None:
        claims["auth_time"] = calendar.timegm(auth_time.timetuple())
    if nonce:
        claims["nonce"] = nonce
    scopes = scope.split()
    # Claims-минимизация (152-ФЗ): только то, что покрыто granted-scope.
    if "email" in scopes and user.email:
        claims["email"] = user.email
        claims["email_verified"] = bool(user.email_verified)
    if "profile" in scopes:
        claims["name"] = user.display_name or user.login or ""
    return claims


def _access_token_claims(user: RadarUser, client_id: str, scope: str) -> Dict[str, Any]:
    now = int(time.time())
    return {
        "iss": get_issuer(),
        "sub": user.sub,
        "aud": get_issuer(),  # access предъявляется нашему же /userinfo
        "client_id": client_id,
        "scope": scope,
        "iat": now,
        "exp": now + get_access_token_ttl(),
        "jti": secrets.token_urlsafe(8),
    }


async def _new_refresh_token(
    session,
    *,
    user_id: int,
    client_id: str,
    scope: str,
    family_id: Optional[str] = None,
    rotated_from: Optional[int] = None,
    auth_time: Optional[datetime] = None,
) -> str:
    """Новый refresh-токен. ``auth_time`` едет по цепочке ротаций неизменным.

    Обновление токена — не аутентификация: человек в этот момент ничего не
    доказывает, работает машина клиента. Поэтому время входа **переносится**
    из погашенного токена, а не берётся от «сейчас», иначе через сутки
    обновлений `auth_time` будет утверждать, что вход только что состоялся.
    """
    raw = secrets.token_urlsafe(48)
    session.add(
        OAuthRefreshToken(
            token_hash=_sha256(raw),
            family_id=family_id or str(uuid.uuid4()),
            user_id=user_id,
            client_id=client_id,
            scope=scope,
            rotated_from=rotated_from,
            auth_time=auth_time,
            expires_at=_utcnow() + timedelta(days=get_refresh_ttl_days()),
        )
    )
    return raw


# ---------------------------------------------------------------------------
# Grants
# ---------------------------------------------------------------------------


async def _revoke_family(session, family_id: str) -> None:
    """Погасить все живые токены family (reuse-detection).

    Одно место: и предъявление уже погашенного токена, и параллельный обмен
    должны гасить family одинаково.
    """
    await session.execute(
        update(OAuthRefreshToken)
        .where(
            OAuthRefreshToken.family_id == family_id,
            OAuthRefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=_utcnow())
    )
    await session.commit()


async def claim_auth_code(session, code_id: int) -> bool:
    """Забрать одноразовый authorization code. True — код наш, False — уже забрали.

    Атомарно: это ОДИН условный UPDATE (``used_at IS NULL``), а не «прочитал
    used_at → записал used_at». Между чтением и записью два параллельных обмена
    успевали пройти проверку, и код «одноразовый» выдавал токены дважды.
    """
    result = await session.execute(
        update(OAuthAuthCode)
        .where(OAuthAuthCode.id == code_id, OAuthAuthCode.used_at.is_(None))
        .values(used_at=_utcnow())
        .execution_options(synchronize_session=False)
    )
    return result.rowcount == 1


async def claim_refresh_token(session, token_id: int) -> bool:
    """Погасить refresh-токен (ротация). True — погасили, False — уже погашен.

    Атомарно, по той же причине, что и ``claim_auth_code``: без условного
    UPDATE два параллельных обновления оставляли в одной family два
    действующих токена — то есть ротация и reuse-detection теряли смысл.
    """
    result = await session.execute(
        update(OAuthRefreshToken)
        .where(OAuthRefreshToken.id == token_id, OAuthRefreshToken.revoked_at.is_(None))
        .values(revoked_at=_utcnow())
        .execution_options(synchronize_session=False)
    )
    return result.rowcount == 1


async def exchange_code(
    session,
    *,
    client: OAuthClient,
    raw_code: str,
    redirect_uri: str,
    code_verifier: Optional[str],
) -> TokenBundle:
    """Grant ``authorization_code``: код → id_token + access + refresh."""
    row: Optional[OAuthAuthCode] = (
        await session.execute(
            select(OAuthAuthCode).where(OAuthAuthCode.code_hash == _sha256(raw_code or ""))
        )
    ).scalar_one_or_none()
    if row is None or row.client_id != client.client_id:
        raise OidcError("invalid_grant", "unknown authorization code")
    if row.used_at is not None:
        # Повторный обмен кода — признак перехвата; код уже отработал.
        audit.warning(
            "token: code REUSE detected client=%s user_id=%s", client.client_id, row.user_id
        )
        raise OidcError("invalid_grant", "authorization code already used")
    if row.expires_at <= _utcnow():
        raise OidcError("invalid_grant", "authorization code expired")
    if row.redirect_uri != (redirect_uri or ""):
        raise OidcError("invalid_grant", "redirect_uri mismatch")

    if row.code_challenge:
        # Граница значения извне: не-ASCII verifier ронял эндпоинт в 500
        # (промт КАРМАНА #928) — проверяем ДО вычисления S256-хэша.
        verifier = check_code_verifier(code_verifier)
        if create_s256_code_challenge(verifier) != row.code_challenge:
            raise OidcError("invalid_grant", "PKCE verification failed")
    elif not client.is_confidential:
        raise OidcError("invalid_grant", "PKCE required for public client")

    user = await session.get(RadarUser, row.user_id)
    if user is None or not user.is_active:
        raise OidcError("invalid_grant", "user is not active")

    # Одноразовость кода — АТОМАРНО (см. claim_auth_code): «прочитал used_at →
    # записал used_at» между двумя параллельными обменами успевало пройти
    # оба, то есть код «одноразовый» был одноразовым только без гонки.
    if not await claim_auth_code(session, row.id):
        audit.warning(
            "token: code REUSE detected (concurrent exchange) client=%s user_id=%s",
            client.client_id,
            row.user_id,
        )
        raise OidcError("invalid_grant", "authorization code already used")

    refresh_raw = await _new_refresh_token(
        session,
        user_id=user.id,
        client_id=client.client_id,
        scope=row.scope,
        auth_time=row.auth_time,
    )
    await session.commit()

    audit.info(
        "token: code exchanged client=%s sub=%s scope=%s", client.client_id, user.sub, row.scope
    )
    return TokenBundle(
        access_token=_sign(_access_token_claims(user, client.client_id, row.scope)),
        id_token=_sign(
            _id_token_claims(
                user, client.client_id, row.scope, nonce=row.nonce, auth_time=row.auth_time
            )
        ),
        refresh_token=refresh_raw,
        expires_in=get_access_token_ttl(),
        scope=row.scope,
    )


async def refresh_grant(session, *, client: OAuthClient, raw_refresh: str) -> TokenBundle:
    """Grant ``refresh_token``: ротация + family reuse-detection (MUST §5.2)."""
    row: Optional[OAuthRefreshToken] = (
        await session.execute(
            select(OAuthRefreshToken).where(
                OAuthRefreshToken.token_hash == _sha256(raw_refresh or "")
            )
        )
    ).scalar_one_or_none()
    if row is None or row.client_id != client.client_id:
        raise OidcError("invalid_grant", "unknown refresh token")

    if row.revoked_at is not None:
        # Reuse погашенного токена → компрометация: гасим ВСЮ family.
        await _revoke_family(session, row.family_id)
        audit.warning(
            "token: refresh REUSE — family %s revoked (client=%s user_id=%s)",
            row.family_id,
            client.client_id,
            row.user_id,
        )
        raise OidcError("invalid_grant", "refresh token reuse detected; session revoked")

    if row.expires_at <= _utcnow():
        raise OidcError("invalid_grant", "refresh token expired")

    user = await session.get(RadarUser, row.user_id)
    if user is None or not user.is_active:
        raise OidcError("invalid_grant", "user is not active")

    # Ротация — АТОМАРНО (см. claim_refresh_token): «прочитал revoked_at →
    # записал revoked_at» между двумя параллельными обновлениями успевало
    # пройти оба, и в итоге в одной family жили два действующих refresh-токена
    # — ровно то, от чего ротация и reuse-detection защищают. Второй
    # параллельный запрос не гасит токен (условие ``revoked_at IS NULL``), а
    # получает тот же отказ, что и предъявление погашенного токена: family
    # гасится.
    if not await claim_refresh_token(session, row.id):
        await _revoke_family(session, row.family_id)
        audit.warning(
            "token: refresh REUSE (concurrent rotation) — family %s revoked (client=%s user_id=%s)",
            row.family_id,
            client.client_id,
            row.user_id,
        )
        raise OidcError("invalid_grant", "refresh token reuse detected; session revoked")

    new_raw = await _new_refresh_token(
        session,
        user_id=user.id,
        client_id=client.client_id,
        scope=row.scope,
        family_id=row.family_id,
        rotated_from=row.id,
        auth_time=row.auth_time,
    )
    await session.commit()

    audit.info("token: refresh rotated client=%s sub=%s", client.client_id, user.sub)
    return TokenBundle(
        access_token=_sign(_access_token_claims(user, client.client_id, row.scope)),
        id_token=_sign(
            _id_token_claims(user, client.client_id, row.scope, nonce=None, auth_time=row.auth_time)
        ),
        refresh_token=new_raw,
        expires_in=get_access_token_ttl(),
        scope=row.scope,
    )


# ---------------------------------------------------------------------------
# Userinfo
# ---------------------------------------------------------------------------


async def userinfo(session, bearer_token: str) -> Dict[str, Any]:
    """Claims по access-токену (RS256 JWT, aud=issuer)."""
    try:
        claims = jwt.decode(bearer_token, get_public_jwks())
        claims.validate(now=int(time.time()))
    except Exception as e:
        raise OidcError("invalid_token", f"access token invalid: {e}") from e
    if claims.get("iss") != get_issuer() or claims.get("aud") != get_issuer():
        raise OidcError("invalid_token", "wrong issuer/audience")

    user: Optional[RadarUser] = (
        await session.execute(select(RadarUser).where(RadarUser.sub == claims.get("sub")))
    ).scalar_one_or_none()
    if user is None or not user.is_active:
        raise OidcError("invalid_token", "user is not active")

    scopes: List[str] = str(claims.get("scope") or "").split()
    out: Dict[str, Any] = {"sub": user.sub}
    if "email" in scopes and user.email:
        out["email"] = user.email
        out["email_verified"] = bool(user.email_verified)
    if "profile" in scopes:
        out["name"] = user.display_name or user.login or ""
    return out


# ---------------------------------------------------------------------------
# RP-initiated logout (OIDC RP-Initiated Logout 1.0, минимальный профиль)
# ---------------------------------------------------------------------------
#
# Зачем. Сессия ЕСА живёт кукой домена ``.вмалмыже.рф``; «Выйти» на сайте-клиенте
# гасит только его сессию, и следующий ``authorize`` молча авторизует снова.
# ``end_session_endpoint`` даёт клиенту одну строку в его logout: редирект сюда
# после локального выхода.
#
# Куда возвращать. Отдельного реестра ``post_logout_redirect_uris`` у клиентов
# нет: возврат разрешён на ORIGIN любого зарегистрированного ``redirect_uri``
# клиента — та же зона доверия, что и для кода. Не совпало / клиент не назван —
# уводим на свою страницу входа, ошибкой в чужой адрес не отвечаем
# (open-redirect через logout — классика).


def _origin(url: str) -> str:
    """``scheme://host[:port]`` в нижнем регистре; битый URL → пусто.

    ⚠️ Порт читаем ВНУТРИ try (промт КАРМАНА #446): ``urlsplit(...).port``
    бросает ``ValueError`` на порте вне диапазона или не-цифровом («:99999»,
    «:abc»), а адрес ``post_logout_redirect_uri`` приходит извне. Необработанное
    исключение уводило публичный ``/oidc/logout`` в 500 вместо штатного
    «адрес вне зоны клиента → страница входа».

    ⚠️ Хост приводится к ASCII-форме по ПРАВИЛУ СЕРВИСА
    (``app/hostnames.py::ascii_host``, промт КАРМАНА #911). Раньше здесь был
    свой ``host.lower()`` — вторая копия правила, и она работала иначе:
    ``urlsplit`` отдаёт кириллический хост КАК ЕСТЬ (в punycode он не
    превращается), тогда как любой клиент на WHATWG-URL (портал, браузер)
    канонизирует IDN-хост в punycode ДО отправки. То есть кириллический
    ``redirect_uri`` клиента («https://вмалмыже.рф/…») и присланный при выходе
    punycode-адрес («https://xn--80adkdyec4j.xn--p1ai/») — один и тот же хост,
    а сравнение считало их разными: возврат после выхода отклонялся, и человек
    вместо своего сайта попадал на страницу входа ЕСА.

    ⚠️ Значение с управляющим символом или обратным слэшем — не адрес
    (промт КАРМАНА #1149). Браузер (WHATWG) считает обратный слэш разделителем
    хоста наравне с прямым, а ``urlsplit`` — нет: у
    «https://evil.example\\@our.host/» Python берёт хост по последнему «@»
    («our.host»), а браузер — «evil.example». То есть origin, посчитанный
    Python'ом, мог совпасть с origin'ом клиента — и возврат после выхода
    уводил человека на чужой дом. Правило «значение непригодно» — одно место
    на сервис (``app/return_target.py::is_unsafe_value``), как и на портале
    (``web/src/lib/redirectTarget.ts``).

    Хост, который привести нельзя (IPv6, непригодная метка), берём как есть —
    иначе origin стал бы пустым и право возврата сузилось бы.

    ⚠️ Порт по умолчанию — тот же origin, что и без порта (промт КАРМАНА
    #1160). Браузер (WHATWG) убирает 443 у ``https`` и 80 у ``http``:
    origin ``https://portal.example:443`` — это ``https://portal.example``.
    Наш гард оставлял «:443», и адрес с явным портом по умолчанию не совпадал
    с зарегистрированным ``redirect_uri`` — то есть возврат после выхода
    отклонялся, и человек нажимал «Выйти» и попадал на страницу входа ЕСА
    вместо своего сайта. Ровно тот класс, что закрывался для кириллического
    хоста (промт КАРМАНА #911): значение прочитано не так, как его читает
    браузер.
    """
    from urllib.parse import urlsplit

    if is_unsafe_value(url or ""):
        return ""
    try:
        parts = urlsplit((url or "").strip())
        scheme = parts.scheme
        host = parts.hostname
        port = parts.port
    except ValueError:
        return ""
    if scheme not in ("https", "http") or not host:
        return ""
    host = ascii_host(host) or host.lower()
    # Порт по умолчанию — как у браузера: origin без него (см. докстринг).
    if port is None or (scheme == "https" and port == 443) or (scheme == "http" and port == 80):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


def post_logout_redirect_allowed(client: Optional[OAuthClient], uri: str) -> bool:
    """Разрешён ли возврат на ``uri`` после выхода: origin ∈ origins(redirect_uris)."""
    if client is None or not uri:
        return False
    target = _origin(uri)
    if not target:
        return False
    return any(_origin(str(u)) == target for u in (client.redirect_uris or []))


def client_id_from_id_token_hint(id_token_hint: Optional[str]) -> Optional[str]:
    """``aud`` из ``id_token_hint`` — подпись проверяем, срок НЕ проверяем.

    Протухший id_token — штатный случай для logout (человек ушёл через час), а
    подпись обязана сойтись: иначе любой мог бы назвать чужой ``client_id``.
    Не разобралось — ``None``, и logout идёт без возврата к клиенту.
    """
    if not id_token_hint:
        return None
    try:
        claims = jwt.decode(id_token_hint, get_public_jwks())
    except Exception:  # noqa: BLE001 — любая порча токена = «подсказки нет»
        return None
    if claims.get("iss") != get_issuer():
        return None
    aud = claims.get("aud")
    if isinstance(aud, list):
        aud = aud[0] if aud else None
    return str(aud) if aud else None


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------


def discovery_document() -> Dict[str, Any]:
    issuer = get_issuer()
    return {
        "issuer": issuer,
        "authorization_endpoint": f"{issuer}/oidc/authorize",
        "token_endpoint": f"{issuer}/oidc/token",
        "userinfo_endpoint": f"{issuer}/oidc/userinfo",
        "end_session_endpoint": f"{issuer}/oidc/logout",
        "jwks_uri": f"{issuer}/.well-known/jwks.json",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "scopes_supported": list(SUPPORTED_SCOPES),
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["RS256"],
        "code_challenge_methods_supported": ["S256"],
        # Объявляем ровно то, что исполняем. `consent`/`select_account` сюда не
        # попадают: экранов нет, и запрос с ними получает честный отказ, а не
        # тихо проигнорированный параметр (см. PROMPT_SUPPORTED).
        "prompt_values_supported": sorted(PROMPT_SUPPORTED),
        "token_endpoint_auth_methods_supported": [
            "client_secret_post",
            "client_secret_basic",
            "none",
        ],
        "claims_supported": ["sub", "email", "email_verified", "name"],
    }
