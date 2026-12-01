"""ВК-вход ЕСА: VK ID OAuth 2.1 + PKCE (upstream-метод входа, R16).

Протокол id.vk.ru (НЕ старый oauth.vk.com):

- authorize ``https://id.vk.ru/authorize`` (code + PKCE S256 + state);
- token ``https://id.vk.ru/oauth2/auth`` — **client_secret НЕ участвует**
  (PKCE заменяет, даже для типа «Веб»); **``device_id`` из callback-query
  ОБЯЗАТЕЛЕН** в обмене (грабля R16 — нет в типовых гайдах);
- профиль ``https://id.vk.ru/oauth2/user_info``;
- ``redirect_uri`` символ-в-символ как зарегистрирован; ``.рф`` — punycode (G108).

Состояние между /login и /callback (state + code_verifier + next) — в
подписанной HMAC-cookie (тот же паттерн, что сессия ЕСА: stateless,
ESA_WEB_SECRET), TTL 10 минут.

Связывание аккаунтов (ADR-0002 §2): vk_user_id → существующий; иначе по
email ТОЛЬКО если у нашего аккаунта email_verified (анти-захват); иначе —
новый пользователь (role=radar, sub авто). Email от VK считаем verified
(VK подтверждает его на своей стороне).

Перенесено из ``modules/radar_id/vk_upstream.py`` Сарафана без ВК-логики
изменений; хелперы про канонические хосты Радара/кабинета/витрины убраны —
это чужая зона.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import secrets
import time
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlencode, urlsplit

import httpx
from authlib.oauth2.rfc7636 import create_s256_code_challenge
from sqlalchemy import select

from ..accounts import find_user_by_email
from ..auth import _secret  # секрет подписи — тот же, что у сессии
from ..b64 import b64d, b64e
from ..config import get_default_landing, get_issuer, get_vk_app_id, get_vk_redirect_uri
from ..config import get_session_cookie_domain
from ..hostnames import ascii_host
from ..models import RadarUser

logger = logging.getLogger(__name__)
audit = logging.getLogger("esa.audit")

VK_AUTHORIZE_URL = "https://id.vk.ru/authorize"
VK_TOKEN_URL = "https://id.vk.ru/oauth2/auth"
VK_USERINFO_URL = "https://id.vk.ru/oauth2/user_info"

OAUTH_STATE_COOKIE = "radar_vk_oauth"
OAUTH_STATE_TTL = 600  # 10 минут на прохождение VK-диалога


class VkUpstreamError(RuntimeError):
    """Ошибка ВК-обмена (человекочитаемая — уходит на страницу входа)."""


def get_redirect_uri() -> str:
    """redirect_uri ВК-callback — символ-в-символ как в ВК-приложении (punycode)."""
    return get_vk_redirect_uri()


def vk_login_available() -> bool:
    """Настроен ли ВК-вход (есть App ID)."""
    return bool(get_vk_app_id())


# ---------------------------------------------------------------------------
# Подписанный state-blob (cookie между /login и /callback)
# ---------------------------------------------------------------------------


def sign_oauth_state(payload: Dict[str, Any], *, _now: Optional[float] = None) -> str:
    """Подписать state-blob (state + code_verifier + next)."""
    now = time.time() if _now is None else _now
    body = dict(payload)
    body["exp"] = int(now + OAUTH_STATE_TTL)
    body_b64 = b64e(json.dumps(body, separators=(",", ":")).encode())
    sig = hmac.new(_secret(), body_b64.encode(), hashlib.sha256).digest()
    return f"{body_b64}.{b64e(sig)}"


def verify_oauth_state(blob: str, *, _now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """Разобрать state-blob: подпись валидна и не протухла → payload, иначе None.

    Срок — «включительно»: ``exp`` это момент, в который blob УЖЕ мёртв
    (та же граница, что у сессионного токена в ``app/auth.py``).
    """
    try:
        body_b64, sig_b64 = blob.split(".")
        expected = hmac.new(_secret(), body_b64.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64d(sig_b64)):
            return None
        payload = json.loads(b64d(body_b64))
        now = time.time() if _now is None else _now
        if int(payload.get("exp", 0)) <= now:
            return None
        return payload
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


def _cookie_domain_suffix() -> Optional[str]:
    """Суффикс, на который выдаётся сессионная кука (``.вмалмыже.рф`` в punycode).

    ``None`` — кука host-only (локальная разработка), межхостовых возвратов нет.
    """
    raw = (get_session_cookie_domain() or "").strip().lower()
    return raw or None


def _host_shares_session(host: str) -> bool:
    """True, если на этот хост уже распространяется наша сессионная кука.

    Граница доверия для возврата = граница действия сессии. Шире пускать нельзя
    (open-redirect), уже — бессмысленно: если кука там не действует, пользователь
    всё равно приедет неавторизованным.
    """
    suffix = _cookie_domain_suffix()
    if not suffix:
        return False
    # Кириллический хост и его punycode — одно и то же; сравниваем в ASCII.
    # Правило одно на сервис — app/hostnames.py (промт КАРМАНА #422).
    host = ascii_host(host)
    if not host:
        return False
    bare = ascii_host(suffix.lstrip("."))
    if not bare:
        return False
    return host == bare or host.endswith("." + bare)


def safe_next(next_url: Optional[str]) -> str:
    """Куда вернуть пользователя после ВК-входа.

    Пускаем два вида значений:

    1. **Относительный путь** (``/services``) — как было.
    2. **Абсолютный URL на хосте, который уже делит с нами сессионную куку**
       (``https://радар.вмалмыже.рф/``).

    Зачем второе: ВК-callback по устройству единого входа всегда приземляется
    на issuer-хост ``вход.вмалмыже.рф``, и относительный ``next`` разворачивается
    уже относительно него — пользователь, начавший на ``радар.вмалмыже.рф``,
    оставался на чужом адресе. Абсолютный возврат отправляет его ровно туда,
    откуда он пришёл; сессия при этом не теряется, потому что кука выдана на
    весь ``.вмалмыже.рф``.

    Анти-open-redirect. Список разрешённых хостов не задаётся отдельно, а
    выводится из домена сессионной куки: возврат разрешён ровно туда, где
    наша сессия и так действует. Любой чужой хост, схема кроме http/https,
    протокол-относительный ``//evil`` — отбрасываются в дефолт.

    Обратный слэш (``/\\evil``) — для браузера то же самое, что ``//evil``:
    он считает обратный слэш разделителем, и ``Location: /\\evil.example``
    уводит человека на чужой дом. Поэтому путь с обратным слэшем отбрасывается
    наравне с протокол-относительным.

    Битый адрес (``https://[bad``) — тоже дефолт, а не падение (промт КАРМАНА
    #467). ``urlsplit`` бросает ``ValueError`` на непригодном IPv6-адресе, а
    ``next`` приходит ИЗВНЕ: из query публичной страницы входа (``/?next=…``)
    и публичного входа ВК (``/auth/vk/login?next=…``). Необработанное
    исключение уводило обе публичные страницы в 500. Тот же класс, что закрыт
    в #446 для порта в адресе возврата (``service._origin``): адрес извне
    разбирается внутри ``try``.
    """
    fallback = get_default_landing()
    if not next_url:
        return fallback
    if next_url.startswith("/") and not next_url.startswith("//") and "\\" not in next_url:
        return next_url
    if next_url.startswith("http://") or next_url.startswith("https://"):
        try:
            parts = urlsplit(next_url)
        except ValueError:
            # Адрес непригоден («Invalid IPv6 URL» и подобное) — это «не наш
            # адрес возврата», а не ошибка сервиса.
            return fallback
        if parts.scheme in ("http", "https") and _host_shares_session(parts.hostname or ""):
            return next_url
    return fallback


def absolutize_next(next_url: Optional[str], origin_host: Optional[str]) -> str:
    """Привязать относительный ``next`` к хосту, с которого начали вход.

    Вызывается на ``/auth/vk/login``: там ``Host`` — это ещё родной хост сервиса
    (радар / портал), а на callback'е его уже не узнать (он всегда issuer).

    Схему берём **https**, а не из запроса: nginx слушает 80, TLS терминируется
    на edge провайдера, поэтому ``X-Forwarded-Proto`` приезжает ``http`` и
    вернул бы пользователя на небезопасный адрес.

    Хост не из нашей куки-зоны → оставляем путь относительным: деградация к
    прежнему поведению, а не открытый редирект.

    Обратный слэш в пути (``/\\evil``) — браузер считает его разделителем,
    как прямой: такой путь уводит на чужой дом, поэтому он отбрасывается
    наравне с протокол-относительным.
    """
    if next_url and (next_url.startswith("http://") or next_url.startswith("https://")):
        return safe_next(next_url)
    fallback = get_default_landing()
    path = next_url if (next_url and next_url.startswith("/")) else fallback
    if path.startswith("//") or "\\" in path:
        path = fallback
    if origin_host and _host_shares_session(origin_host):
        return f"https://{origin_host.strip().rstrip('.')}{path}"
    return path


# ---------------------------------------------------------------------------
# OAuth-шаги
# ---------------------------------------------------------------------------


def build_vk_authorize(next_url: str) -> Tuple[str, str]:
    """Собрать VK authorize-URL. Возвращает ``(url, signed_state_blob)``."""
    if not vk_login_available():
        raise VkUpstreamError("ВК-вход не настроен (ESA_VK_APP_ID пуст)")
    state = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    params = {
        "response_type": "code",
        "client_id": get_vk_app_id(),
        "redirect_uri": get_redirect_uri(),
        "state": state,
        "code_challenge": create_s256_code_challenge(verifier),
        "code_challenge_method": "S256",
        "scope": "email",
    }
    url = f"{VK_AUTHORIZE_URL}?{urlencode(params)}"
    blob = sign_oauth_state({"st": state, "cv": verifier, "next": safe_next(next_url)})
    return url, blob


async def exchange_vk_code(
    *,
    code: str,
    device_id: str,
    state: str,
    code_verifier: str,
    client: Optional[httpx.AsyncClient] = None,
) -> Dict[str, Any]:
    """Обменять code на access_token VK (device_id обязателен — R16)."""
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "code_verifier": code_verifier,
        "client_id": get_vk_app_id(),
        "device_id": device_id,
        "redirect_uri": get_redirect_uri(),
        "state": state,
    }
    own = client is None
    client = client or httpx.AsyncClient(timeout=15)
    try:
        resp = await client.post(VK_TOKEN_URL, data=data)
        body = resp.json()
    except Exception as e:
        raise VkUpstreamError(f"VK token endpoint недоступен: {e}") from e
    finally:
        if own:
            await client.aclose()
    if resp.status_code != 200 or "access_token" not in body:
        err = body.get("error_description") or body.get("error") or f"HTTP {resp.status_code}"
        raise VkUpstreamError(f"VK не принял обмен кода: {err}")
    return body


async def fetch_vk_user(
    access_token: str, *, client: Optional[httpx.AsyncClient] = None
) -> Dict[str, Any]:
    """Профиль по access_token: ``{user_id, first_name, last_name, email?}``."""
    own = client is None
    client = client or httpx.AsyncClient(timeout=15)
    try:
        resp = await client.post(
            VK_USERINFO_URL,
            data={"access_token": access_token, "client_id": get_vk_app_id()},
        )
        body = resp.json()
    except Exception as e:
        raise VkUpstreamError(f"VK user_info недоступен: {e}") from e
    finally:
        if own:
            await client.aclose()
    user = (body or {}).get("user") or {}
    if resp.status_code != 200 or not user.get("user_id"):
        raise VkUpstreamError("VK не вернул профиль пользователя")
    return user


# ---------------------------------------------------------------------------
# Связывание с аккаунтом ЕСА
# ---------------------------------------------------------------------------


async def _backfill_email(session, row: RadarUser, email: Optional[str]) -> None:
    """Дозаполнить пустой ``email`` у найденного ряда (мандат brain 2026-09-05).

    До этого ``email`` писался **только при создании ряда**: аккаунт, заведённый
    когда ВК адреса не прислал, оставался без него навсегда, и портал получал
    вход без claim'а ``email``, хотя scope его разрешает (G324).

    Дозаполнение безопасно, потому что ряд уже найден **по тому же
    ``vk_user_id``** — это тот же человек, а не привязка чужой личности.
    Привязка к *чужому* ряду по адресу остаётся там, где была: только через
    ``email_verified`` (ADR-0002 §2).

    Три вещи, которых здесь сознательно нет:

    * **не перезаписываем непустой адрес.** Смена почты — заявленное действие
      владельца аккаунта, а не побочный эффект входа;
    * **не занимаем чужой адрес.** ``lower(email)`` уникален в БД, поэтому
      адрес, уже принадлежащий другому ряду, вызвал бы ``IntegrityError`` —
      то есть **500 на входе**, а не «claim не приехал». Проверяем до записи;
    * **не молчим.** Строка журнала обязательна: следующий ответ порталу должен
      быть фактом из лога, а не рассуждением.

    Проверка занятости — ОДНО место на сервис (``app/accounts.py``,
    ``find_user_by_email``): раньше та же проверка была написана здесь копией,
    а в двух других местах (регистрация и создание аккаунта при ВК-входе) её
    не было вовсе — и оба пути падали на уникальном индексе (500).
    """
    if not email or row.email:
        return

    taken = await find_user_by_email(session, email, exclude_id=row.id)
    if taken is not None:
        # Тот же адрес у другого ряда — запись упала бы на уникальном индексе.
        # Вход важнее claim'а: пускаем, но оставляем след для разбора.
        audit.warning(
            "vk-login: email backfill skipped for sub=%s — address already held by id=%s",
            row.sub,
            taken.id,
        )
        return

    row.email = email
    row.email_verified = True  # адрес пришёл от ВК — ВК его подтверждал
    await session.commit()
    audit.info("vk-login: email backfilled for sub=%s vk_id=%s", row.sub, row.vk_user_id)


async def find_or_create_user(session, vk_user: Dict[str, Any]) -> RadarUser:
    """vk_user_id → существующий (+ дозаполнение email); по verified-email →
    привязка; иначе новый."""
    vk_id = int(vk_user["user_id"])
    email = (vk_user.get("email") or "").strip() or None
    name = (
        " ".join(p for p in (vk_user.get("first_name"), vk_user.get("last_name")) if p).strip()
        or None
    )

    row: Optional[RadarUser] = (
        await session.execute(select(RadarUser).where(RadarUser.vk_user_id == vk_id))
    ).scalar_one_or_none()
    if row is not None:
        if not row.is_active:
            raise VkUpstreamError("Аккаунт деактивирован")
        await _backfill_email(session, row, email)
        return row

    if email:
        by_email = await find_user_by_email(session, email)
        # Привязка соц-личности к существующему аккаунту — только через
        # verified email (ADR-0002 §2: иначе захват аккаунта по чужому email).
        if by_email is not None and by_email.email_verified and by_email.is_active:
            by_email.vk_user_id = vk_id
            if name and not by_email.display_name:
                by_email.display_name = name
            await session.commit()
            audit.info("vk-login: linked vk_id=%s to sub=%s via email", vk_id, by_email.sub)
            return by_email
        if by_email is not None:
            # Адрес занят рядом, который связать нельзя (не подтверждён или
            # отключён) — заводить второй ряд с тем же адресом нельзя: упало бы
            # на уникальном индексе, то есть 500 на входе (промт КАРМАНА #446).
            # Вход важнее claim'а: аккаунт создаём без адреса, след — в журнал.
            audit.warning(
                "vk-login: address already held by id=%s — new account created without email",
                by_email.id,
            )
            email = None

    user = RadarUser(
        login=None,
        password_hash=None,
        role="radar",
        vk_user_id=vk_id,
        email=email,
        email_verified=bool(email),  # email пришёл от VK — VK его подтверждал
        display_name=name,
    )
    session.add(user)
    await session.commit()
    audit.info("vk-login: created account sub=%s for vk_id=%s", user.sub, vk_id)
    return user


# Страница входа и issuer — единая строка, чтобы не расходились.
__all__ = [
    "OAUTH_STATE_COOKIE",
    "OAUTH_STATE_TTL",
    "VK_AUTHORIZE_URL",
    "VK_TOKEN_URL",
    "VK_USERINFO_URL",
    "VkUpstreamError",
    "absolutize_next",
    "build_vk_authorize",
    "exchange_vk_code",
    "fetch_vk_user",
    "find_or_create_user",
    "get_issuer",
    "get_redirect_uri",
    "safe_next",
    "sign_oauth_state",
    "verify_oauth_state",
    "vk_login_available",
]
