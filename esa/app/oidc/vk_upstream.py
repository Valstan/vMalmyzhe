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
email ТОЛЬКО если у нашего аккаунта email_verified (анти-захват) И этот
аккаунт ещё не привязан к другой ВК-идентичности (промт КАРМАНА #1031:
перепривязка переписывала чужую привязку); иначе — новый пользователь
(role=radar, sub авто). Email от VK считаем verified (VK подтверждает его на
своей стороне).

Перенесено из ``modules/radar_id/vk_upstream.py`` Сарафана без ВК-логики
изменений; хелперы про канонические хосты Радара/кабинета/витрины убраны —
это чужая зона.
"""

from __future__ import annotations

import logging
import secrets
import time
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlencode

import httpx
from authlib.oauth2.rfc7636 import create_s256_code_challenge
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ..accounts import find_user_by_email
from ..auth import _secret  # секрет подписи — тот же, что у сессии
from ..auth import esa_cookie_attrs
from ..config import get_vk_app_id, get_vk_redirect_uri
from ..config import get_session_cookie_domain, get_session_cookie_secure
from ..external import external_text
from ..models import RadarUser

# Подпись блоба — правило ОДНО на сервис (app/signed.py): формат и разбор
# общие с сессионным токеном (промт КАРМАНА #1260). Срок блоба — тоже оттуда
# (``seal_signed_with_expiry`` / ``open_signed_fresh``, промт КАРМАНА #1404):
# прежде запись срока и его проверка были написаны здесь копией, а в
# ``app/auth.py`` — второй копией, и правка в одной не доезжала до другой.
from ..signed import open_signed_fresh, seal_signed_with_expiry

# Правило «куда ведёт возврат» живёт в одном месте на сервис —
# app/return_target.py (промт КАРМАНА #554). Раньше оно было написано здесь,
# рядом с логикой ВК, и отстало от портала: управляющие символы (TAB/LF/CR)
# проходили гард, а разбор адреса их выбрасывает — то есть '/\n//evil.example'
# становился адресом чужого дома. Здесь — только ре-экспорт, чтобы старые
# импорты (app.oidc.vk_upstream.safe_next) продолжали работать.
from ..return_target import absolutize_next, safe_next

logger = logging.getLogger(__name__)
audit = logging.getLogger("esa.audit")

VK_AUTHORIZE_URL = "https://id.vk.ru/authorize"
VK_TOKEN_URL = "https://id.vk.ru/oauth2/auth"
VK_USERINFO_URL = "https://id.vk.ru/oauth2/user_info"

OAUTH_STATE_COOKIE = "radar_vk_oauth"
OAUTH_STATE_TTL = 600  # 10 минут на прохождение VK-диалога


def oauth_state_cookie_attrs() -> Dict[str, Any]:
    """Атрибуты cookie состояния ВК-входа — ОДНО место (установка И гашение).

    Причина (промт КАРМАНА #1218, второй проход). Cookie ставилась с флагом
    ``Secure`` (``get_session_cookie_secure()`` — по умолчанию «да»), а
    гашение собирало ``Set-Cookie`` своими словами и БЕЗ него
    (``Response.delete_cookie`` по умолчанию ``secure=False``). По RFC 6265bis
    §5.6 («Leave Secure Cookies Alone») браузер игнорирует cookie без
    ``Secure``, если в хранилище уже есть secure-cookie с тем же именем,
    доменом и путём: то есть удаление не удаляло, и подписанный blob состояния
    (он живёт 10 минут) оставался в браузере после callback'а.

    Ровно тот же класс, что и с сессионной cookie (``app/auth.py``::
    ``session_cookie_attrs``) и тот же, что портал закрыл в промте КАРМАНА
    #1134 для транзакционной cookie.

    ⚠️ Набор признаков (домен, путь, флаги) — общий кусок
    (``app/auth.py::esa_cookie_attrs``), то есть правило «в какой зоне живёт
    cookie ЕСА» одно на весь сервис: раньше эти пять признаков были написаны
    руками здесь и в сессионной cookie, и смена зоны в одной половине не
    доезжала до другой (промт КАРМАНА #1361).

    Домен — тот же, что у сессионной куки: cookie обязана пережить переезд
    между поддоменами (вход можно начать с сервисного поддомена — кнопка
    «Войти через ВК» относительная, — а callback по устройству единого входа
    ВСЕГДА приземляется на issuer). Расширение домена ничего не ослабляет:
    blob подписан HMAC и живёт 10 минут.
    """
    return {
        "name": OAUTH_STATE_COOKIE,
        **esa_cookie_attrs(),
        "max_age": OAUTH_STATE_TTL,
    }


class VkUpstreamError(RuntimeError):
    """Ошибка ВК-обмена (человекочитаемая — уходит на страницу входа)."""


class VkAccountDisabled(VkUpstreamError):
    """Аккаунт ЕСА отключён — это решение оператора, а не сбой ВК.

    Отдельный тип нужен, чтобы отказ различался: человек должен прочитать
    «аккаунт отключён», а не «не удалось войти через ВКонтакте» (коды —
    ``app/login_errors.py``). Ловить его надо ПЕРЕД общим ``VkUpstreamError``.
    """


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
    # Подпись блоба — правило ОДНО на сервис (app/signed.py): тот же формат
    # «b64url(json).b64url(hmac)», что и у сессионного токена, значит и
    # реализация одна (промт КАРМАНА #1260). Срок (10 минут) пишет тоже он —
    # ``seal_signed_with_expiry`` (промт КАРМАНА #1404): прежде запись срока
    # была написана здесь копией, а в ``app/auth.py`` — второй.
    return seal_signed_with_expiry(payload, _secret(), OAUTH_STATE_TTL, now=now)


def verify_oauth_state(blob: str, *, _now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """Разобрать state-blob: подпись валидна и не протухла → payload, иначе None.

    Срок — «включительно»: ``exp`` это момент, в который blob УЖЕ мёртв
    (та же граница, что у сессионного токена в ``app/auth.py``).

    Разбор подписи и проверка срока — по общему правилу (app/signed.py):
    мусорный блоб — это «не наш», а не исключение. Прежде здесь правило было
    написано копией правила сессионного токена, и копия ловила меньше
    исключений: не-объектный payload ронял маршрут в 500 вместо отказа по
    существу (промт КАРМАНА #1260); проверка срока была второй копией того же
    правила (промт КАРМАНА #1404).
    """
    return open_signed_fresh(blob, _secret(), now=_now)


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


# ---------------------------------------------------------------------------
# Приведение профиля ВК к виду, с которым работает сервис — ОДНО место
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #1218). Ответ ВК — ИЗВНЕ: значения приходят такими,
# какими их прислал сервис, и разбор профиля брал их как есть:
#
#   * ``email.strip()`` — на НЕ-строке (число, объект) → ``AttributeError``;
#   * ``" ".join(...)`` по имени — на не-строке → ``TypeError``;
#   * ``int(user_id)`` — на мусоре → ``ValueError``.
#
# Ни одно из исключений не ловилось: маршрут ``/auth/vk/callback`` ловит только
# ``VkUpstreamError``/``VkAccountDisabled`` — то есть человек, который только
# что правильно нажал «Войти через ВК», получал «сервер сломался» вместо входа.
# Тот же класс, что закрыт в промте КАРМАНА #1031 (не-объектный ответ ВК) и
# в промте КАРМАНА #412 на портале (нестроковое значение от источника роняло
# доставку целиком).
#
# Правило одно на сервис: значение извне приводится к ожидаемому виду в одном
# месте, а мусорное поле — это «поля нет», а не падение. Отказ по существу —
# только ``user_id``: без него аккаунт не опознать.
#
# ⚠️ Само правило — в ``app/external.py::external_text`` (промт КАРМАНА #1338).
# Раньше оно было написано здесь копией, а в ``app/oidc/branding.py`` — второй
# копией, символ в символ одно и то же, — и правка в одной не доезжала до
# другой.


def _external_int(value: Any) -> Optional[int]:
    """Целое из внешнего значения: число или числовая строка; иначе — ``None``.

    ``bool`` — не число (в Python ``True`` это ``1``): идентификатор аккаунта
    из булева значения не бывает, а молча принять его — значит опознать не
    того человека.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        raw = value.strip()
        if raw.lstrip("-").isdigit():
            return int(raw)
    return None


def _vk_profile(user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Профиль ВК, приведённый к виду, с которым работает сервис.

    ``None`` — опознать аккаунт не по чему (``user_id`` не число). Иначе профиль
    с теми же полями, что и у ВК, но заведомо строковыми (кроме ``user_id``).
    Повторный вызов на уже приведённом профиле ничего не меняет.
    """
    vk_id = _external_int(user.get("user_id"))
    if vk_id is None:
        return None
    return {
        "user_id": vk_id,
        "email": external_text(user.get("email")) or None,
        "first_name": external_text(user.get("first_name")),
        "last_name": external_text(user.get("last_name")),
    }


async def _post_vk_json(
    client: httpx.AsyncClient,
    url: str,
    *,
    data: Dict[str, Any],
    what: str,
) -> Tuple[int, Dict[str, Any]]:
    """POST к ВК и разбор ответа: ``(HTTP-статус, JSON-объект)``.

    Каждый отказ называет СВОЙ факт — иначе разбор вклада в журнал ведёт не туда:

    * транспорт не прошёл → «недоступен» (сервис не ответил);
    * ответ пришёл, но это не JSON → «не-JSON ответ (HTTP …)» (сервис ответил,
      разобрать нечего);
    * ответ — JSON, но не объект → «не-объектный ответ (HTTP …)».

    Раньше разбора объекта не было вовсе: ``body.get(...)`` на не-объекте
    (список, строка) давал ``AttributeError``, который никто не ловил, — то
    есть 500 на ПУБЛИЧНОМ входе (промт КАРМАНА #1031). Тот же класс, что
    гонка входа из промта КАРМАНА #911: маршрут ``/auth/vk/callback`` ловит
    только ``VkUpstreamError``.
    """
    try:
        resp = await client.post(url, data=data)
    except Exception as e:
        raise VkUpstreamError(f"{what} недоступен: {e}") from e
    try:
        body = resp.json()
    except Exception:
        raise VkUpstreamError(
            f"{what} вернул не-JSON ответ (HTTP {resp.status_code})"
        ) from None
    if not isinstance(body, dict):
        raise VkUpstreamError(
            f"{what} вернул не-объектный ответ (HTTP {resp.status_code})"
        )
    return resp.status_code, body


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
        status, body = await _post_vk_json(
            client, VK_TOKEN_URL, data=data, what="VK token endpoint"
        )
    finally:
        if own:
            await client.aclose()
    if status != 200 or "access_token" not in body:
        err = body.get("error_description") or body.get("error") or f"HTTP {status}"
        raise VkUpstreamError(f"VK не принял обмен кода: {err}")
    return body


async def fetch_vk_user(
    access_token: str, *, client: Optional[httpx.AsyncClient] = None
) -> Dict[str, Any]:
    """Профиль по access_token: ``{user_id, first_name, last_name, email?}``.

    Значения приведены к ожидаемому виду (см. ``_vk_profile``): мусорное поле —
    это «поля нет», а не падение на публичном входе.
    """
    own = client is None
    client = client or httpx.AsyncClient(timeout=15)
    try:
        status, body = await _post_vk_json(
            client,
            VK_USERINFO_URL,
            data={"access_token": access_token, "client_id": get_vk_app_id()},
            what="VK user_info",
        )
    finally:
        if own:
            await client.aclose()
    user = body.get("user")
    if not isinstance(user, dict):
        user = {}
    profile = _vk_profile(user)
    if status != 200 or profile is None:
        # Отказ называет свой факт — как на обмене кода (правило #1031):
        # сначала то, что ответил ВК (``error_description``/``error``), а если
        # ВК ничего не сказал — HTTP-статус; при ответе 200 без профиля — и это.
        #
        # Причина (промт КАРМАНА #1079). Раньше отказ на этой ветке звучал
        # всегда одинаково — «VK не вернул профиль пользователя», — и ни что
        # ответил ВК, ни HTTP-статуса в тексте не было. Человек на странице
        # входа читал отказ, который ничего не говорил о причине, а разбор
        # вклада в журнал вёл не туда.
        reason = body.get("error_description") or body.get("error")
        if not reason:
            if status != 200:
                reason = f"HTTP {status}"
            elif user.get("user_id"):
                # Идентификатор есть, но опознать его нечем — мусорное значение.
                reason = "user_id не число"
            else:
                reason = "в ответе нет профиля"
        raise VkUpstreamError(f"VK не вернул профиль пользователя: {reason}")
    return profile


# ---------------------------------------------------------------------------
# Связывание с аккаунтом ЕСА
# ---------------------------------------------------------------------------


async def _backfill_email(session, row: RadarUser, email: Optional[str]) -> RadarUser:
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

    ⚠️ Гонка (промт КАРМАНА #1274). Проверка занятости и запись адреса — две
    разные операции, и между ними есть окно: параллельный вход другого
    человека занимает адрес именно в этом окне, и запись падает на
    ``uq_radar_users_email_lower``. ``IntegrityError`` здесь никто не ловил, а
    маршрут ``/auth/vk/callback`` ловит только ``VkUpstreamError``/
    ``VkAccountDisabled`` — то есть гонка давала **500 на ПУБЛИЧНОМ входе**:
    человек, который только что правильно вошёл через ВК, получал «сервер
    сломался» вместо сессии.

    Ровно тот же класс, что закрыт в промте КАРМАНА #911 для ветки «создать
    аккаунт» и в промте КАРМАНА #554 для регистрации: уникальный индекс не
    должен отдавать 500. Вход важнее claim'а — адрес не дозаполняем, след — в
    журнале.

    Возвращает аккаунт, которым можно пользоваться дальше: после отката
    ORM-объект протухает, поэтому ряд перечитывается из базы.
    """
    if not email or row.email:
        return row

    taken = await find_user_by_email(session, email, exclude_id=row.id)
    if taken is not None:
        # Тот же адрес у другого ряда — запись упала бы на уникальном индексе.
        # Вход важнее claim'а: пускаем, но оставляем след для разбора.
        audit.warning(
            "vk-login: email backfill skipped for sub=%s — address already held by id=%s",
            row.sub,
            taken.id,
        )
        return row

    # Идентификаторы — ДО записи: после отката (см. ниже) атрибуты ORM-объекта
    # протухают, и читать их уже нельзя.
    row_id = row.id
    row_sub = row.sub
    row.email = email
    row.email_verified = True  # адрес пришёл от ВК — ВК его подтверждал
    try:
        await session.commit()
    except IntegrityError:
        # Гонка (см. докстринг): адрес заняли параллельно. Откат и след в
        # журнале; вход продолжается — вход важнее claim'а.
        await session.rollback()
        audit.warning(
            "vk-login: email backfill skipped for sub=%s — address taken concurrently",
            row_sub,
        )
        refreshed = await session.get(RadarUser, row_id)
        if refreshed is None:
            # Ряд исчез между проверкой и записью — такого быть не может (мы
            # только что обновляли его), и маскировать чужое состояние нечем:
            # отдаём исключение как есть.
            raise
        return refreshed
    audit.info("vk-login: email backfilled for sub=%s vk_id=%s", row_sub, row.vk_user_id)
    return row


async def _find_by_vk_user_id(session, vk_id: int) -> Optional[RadarUser]:
    """Аккаунт по VK-идентификатору (None — такого нет).

    Одно место на сервис: поиск нужен и на входе, и при разборе гонки входа
    (промт КАРМАНА #911) — правило «аккаунт по ``vk_user_id``» не должно
    расходиться между двумя половинами одного сценария.
    """
    row: Optional[RadarUser] = (
        await session.execute(select(RadarUser).where(RadarUser.vk_user_id == vk_id))
    ).scalar_one_or_none()
    return row


async def find_or_create_user(session, vk_user: Dict[str, Any]) -> RadarUser:
    """vk_user_id → существующий (+ дозаполнение email); по verified-email →
    привязка; иначе новый.

    Профиль приводится к ожидаемому виду тем же правилом, что и на границе
    (``_vk_profile``): значения извне не могут уронить маршрут.
    """
    profile = _vk_profile(vk_user)
    if profile is None:
        raise VkUpstreamError("VK не вернул профиль пользователя: user_id не число")
    vk_id = profile["user_id"]
    email = profile["email"]
    name = (
        " ".join(p for p in (profile["first_name"], profile["last_name"]) if p).strip()
        or None
    )

    row = await _find_by_vk_user_id(session, vk_id)
    if row is not None:
        if not row.is_active:
            raise VkAccountDisabled("Аккаунт деактивирован")
        return await _backfill_email(session, row, email)

    if email:
        by_email = await find_user_by_email(session, email)
        # Привязка соц-личности к существующему аккаунту — только через
        # verified email (ADR-0002 §2: иначе захват аккаунта по чужому email).
        #
        # И только если этот аккаунт ещё НИ К КАКОЙ ВК-идентичности не
        # привязан (промт КАРМАНА #1031). Условие было неполным: ряд, уже
        # привязанный к одному ВК-идентификатору, можно было перепривязать к
        # другому — просто войдя через ВК с тем же адресом. Аккаунт (с его
        # ролью, сессиями и привязанными каналами) уходил тому, кто владел
        # ВК-аккаунтом с этим адресом, а прежний владелец ВК терял свой
        # аккаунт: при следующем входе он получал уже другой ряд. То есть
        # вход по ВК с занятым адресом ПЕРЕПИСЫВАЛ чужую привязку — и
        # переписывал её туда-сюда: «кто последним вошёл, тот и хозяин».
        if (
            by_email is not None
            and by_email.email_verified
            and by_email.is_active
            and by_email.vk_user_id is None
        ):
            try:
                by_email.vk_user_id = vk_id
                if name and not by_email.display_name:
                    by_email.display_name = name
                await session.commit()
            except IntegrityError:
                # Гонка (промт КАРМАНА #1274). Проверка «у этого аккаунта ещё
                # нет vk_user_id» и запись — две разные операции, и между ними
                # есть окно: параллельный вход ТОГО ЖЕ человека (двойной клик
                # по кнопке, две вкладки) занимает ``vk_user_id`` именно в этом
                # окне, и запись падает на ``uq_radar_users_vk_user_id``.
                #
                # ``IntegrityError`` и здесь никто не ловил — маршрут ловит
                # только ``VkUpstreamError``/``VkAccountDisabled``, то есть
                # гонка давала 500 на ПУБЛИЧНОМ входе. Ветка «создать аккаунт»
                # тот же класс закрывает (промт КАРМАНА #911) — то есть правило
                # было применено к половине сценария.
                #
                # Разбор — как в ветке «создать аккаунт»: спрашиваем у базы,
                # кто теперь владеет этим ``vk_user_id``, и отдаём ЕГО аккаунт —
                # это тот же человек, вход продолжается. Никого не нашли —
                # отказ не наш, отдаём исключение как есть (чужую ошибку не
                # маскируем).
                await session.rollback()
                winner = await _find_by_vk_user_id(session, vk_id)
                if winner is None:
                    raise
                audit.info(
                    "vk-login: гонка привязки разрешена — вернули аккаунт, "
                    "привязанный параллельно (vk_id=%s sub=%s)",
                    vk_id,
                    winner.sub,
                )
                return await _backfill_email(session, winner, email)
            audit.info("vk-login: linked vk_id=%s to sub=%s via email", vk_id, by_email.sub)
            return by_email
        if by_email is not None:
            # Адрес занят рядом, который связать нельзя (не подтверждён или
            # отключён) — заводить второй ряд с тем же адресом нельзя: упало бы
            # на уникальном индексе, то есть 500 на входе (промт КАРМАНА #446).
            # Вход важнее claim'а: аккаунт создаём без адреса, след — в журнал.
            #
            # Тот же исход, если ряд уже привязан к ДРУГОМУ ВК-идентификатору:
            # перепривязка забрала бы чужой аккаунт (условие выше), а адрес
            # освободить нельзя — он уникален по lower(email).
            if by_email.vk_user_id is not None:
                audit.warning(
                    "vk-login: адрес занят аккаунтом, уже привязанным к другому ВК "
                    "(id=%s vk_id=%s) — новый аккаунт создан без адреса",
                    by_email.id,
                    by_email.vk_user_id,
                )
            else:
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
    try:
        await session.commit()
    except IntegrityError:
        # Гонка входа (промт КАРМАНА #911). Поиск аккаунта по ``vk_user_id`` и
        # запись нового ряда — две разные операции, и между ними есть окно: два
        # входа по ВК одного человека (двойной клик по кнопке «Войти через ВК
        # ID», две вкладки) оба проходят проверку «такого аккаунта нет», и
        # второй падает на уникальном индексе ``uq_radar_users_vk_user_id``.
        #
        # Исключение никто не ловил, а маршрут ``/auth/vk/callback`` ловит
        # только ``VkUpstreamError`` — то есть гонка давала 500 на ПУБЛИЧНОМ
        # входе: человек, который только что правильно вошёл через ВК, получал
        # «сервер сломался» вместо сессии. Тот же класс, что закрыт в промте
        # КАРМАНА #554 для регистрации (см. ``accounts.register_user``).
        #
        # Разбор: спрашиваем у базы, кто теперь владеет этим ``vk_user_id``, и
        # отдаём ЕГО аккаунт — это тот же человек, вход продолжается. Никого не
        # нашли — отказ не наш (значит, упало другое ограничение), отдаём
        # исключение как есть: чужую ошибку не маскируем.
        await session.rollback()
        winner = await _find_by_vk_user_id(session, vk_id)
        if winner is not None:
            audit.info(
                "vk-login: гонка входа разрешена — вернули аккаунт, созданный параллельно "
                "(vk_id=%s sub=%s)",
                vk_id,
                winner.sub,
            )
            return await _backfill_email(session, winner, email)
        # Адрес мог занять параллельный вход ДРУГОГО человека: адрес уникален
        # по ``lower(email)`` (``uq_radar_users_email_lower``). Вход важнее
        # claim'а — аккаунт создаём без адреса, след в журнале (та же логика,
        # что в ветке «адрес занят рядом, который связать нельзя»).
        if email:
            taken = await find_user_by_email(session, email)
            if taken is not None:
                audit.warning(
                    "vk-login: адрес занят параллельным входом (id=%s) — аккаунт без адреса",
                    taken.id,
                )
                user.email = None
                user.email_verified = False
                session.add(user)
                await session.commit()
                return user
        raise
    audit.info("vk-login: created account sub=%s for vk_id=%s", user.sub, vk_id)
    return user


# Страница входа и issuer — единая строка, чтобы не разходились.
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
    "get_redirect_uri",
    "oauth_state_cookie_attrs",
    "safe_next",
    "sign_oauth_state",
    "verify_oauth_state",
    "vk_login_available",
]
