"""Auth-ядро ЕСА: пароли (stdlib scrypt) + stateless signed-cookie сессии.

Перенесено из ``modules/radar/auth.py`` Сарафана **без изменения формата**:
от него зависят уже выданные клиентам секреты и живые сессии. Формат хэша
пароля и формат токена сессии — те же самые:

- пароль: ``scrypt$<n>$<r>$<p>$<salt_b64>$<hash_b64>`` (параметры в строке —
  их можно поднять позже без миграции);
- сессия: ``b64url(json payload).b64url(hmac_sha256(secret, payload))``,
  payload: ``uid``, ``role``, ``pf`` (фрагмент хэша пароля), ``iat``, ``exp``.

Секрет подписи — ``ESA_WEB_SECRET`` (фолбэк ``SETKA_WEB_SECRET``): чтобы
живые сессии пережили переезд сервиса на другой бокс, значение секрета должно
остаться прежним. Если секрет не задан — ephemeral на процесс + громкий
WARNING: это деградация для dev, на проде секрет обязателен.

Правило «base64url без padding» живёт в одном месте — ``app/b64.py``
(промт КАРМАНА #467): раньше эти же две функции были написаны копией ещё и в
``app/oidc/vk_upstream.py``. Форматы выше не изменились.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
from typing import Any, Dict, Optional

from starlette.responses import Response

from .b64 import b64d, b64e
from .config import (
    get_session_cookie_domain,
    get_session_cookie_name,
    get_session_cookie_secure,
    get_web_secret,
)
from .signed import open_signed_fresh, seal_signed_with_expiry

logger = logging.getLogger(__name__)

SESSION_TTL_SECONDS = 30 * 24 * 3600  # 30 дней

# ⚠️ Константа ``SESSION_COOKIE`` была тут же вторым экземпляром правила «как
# зовут сессионную куку» — и мёртвым: имя куки живёт в ``app/config.py``
# (``DEFAULT_SESSION_COOKIE`` + ``get_session_cookie_name()``), а этот
# литерал никто не читал (промт КАРМАНА #446). Убран: правило — одно место.

# scrypt-параметры по умолчанию (новые хэши): n=2^14, r=8, p=1 ≈ 16 MB памяти
# на проверку — заметная цена брутфорсу, незаметная единственному оператору.
_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32

_ephemeral_secret: Optional[bytes] = None


def _secret() -> bytes:
    """Ключ подписи сессий: env ESA_WEB_SECRET/SETKA_WEB_SECRET либо ephemeral."""
    env = get_web_secret()
    if env:
        return env.encode()
    global _ephemeral_secret
    if _ephemeral_secret is None:
        _ephemeral_secret = secrets.token_bytes(32)
        logger.warning(
            "ESA_WEB_SECRET is not set — using an ephemeral session secret; "
            "all sessions will be invalidated on restart. Set it in the prod-env."
        )
    return _ephemeral_secret


# ---------------------------------------------------------------------------
# Пароли
# ---------------------------------------------------------------------------


def hash_password(password: str) -> str:
    """scrypt-хэш пароля в self-describing формате (параметры в строке)."""
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode(),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${b64e(salt)}${b64e(digest)}"


def verify_password(password: str, stored: str) -> bool:
    """Проверка пароля против хранимого хэша; любой мусор в stored → False."""
    try:
        algo, n, r, p, salt_b64, hash_b64 = stored.split("$")
        if algo != "scrypt":
            return False
        expected = b64d(hash_b64)
        actual = hashlib.scrypt(
            password.encode(),
            salt=b64d(salt_b64),
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


# Фиктивный хэш для выравнивания стоимости ответа (создаётся один раз на
# процесс). Это НЕ пароль и НЕ секрет — значение нужно только затем, чтобы
# scrypt отработал столько же, сколько на настоящей проверке.
#
# ⚠️ Считается ОТ СЛУЧАЙНОГО значения, а не от строки-константы (промт
# КАРМАНА #526). Прежде здесь была строка «timing-equalizer-not-a-secret» —
# хэш от ИЗВЕСТНОЙ строки. Такой хэш — это готовый пароль: стоило
# вызывающему коду отдать результат сравнения с фиктивным хэшем как «пароль
# совпал», и вход проходил — в том числе в аккаунт, у которого пароля нет
# (соц-аккаунт), а при несуществующем логине маршрут падал в 500. Случайное
# значение такого свойства не имеет: его невозможно угадать и невозможно
# случайно выдать за настоящий пароль.
_TIMING_HASH: Optional[str] = None


def _timing_hash() -> str:
    """Хэш-заглушка той же стойкости, что и настоящий."""
    global _TIMING_HASH
    if _TIMING_HASH is None:
        _TIMING_HASH = hash_password(secrets.token_urlsafe(32))
    return _TIMING_HASH


def verify_login_password(password: str, user: Any) -> bool:
    """Проверка пароля входа с ВЫРАВНИВАНИЕМ стоимости ответа.

    Причина (промт КАРМАНА #422): вход был написан как
    ``bool(user) and verify_password(...)`` — короткое замыкание. При
    несуществующем логине (и у соц-only аккаунта без пароля) scrypt НЕ
    считался вовсе: ответ приходил за ~0.002 мс против ~50 мс на настоящей
    проверке, то есть по времени ответа логины перебирались. Комментарий в
    коде прямо обещал обратное («ровняем стоимость ответа, не выдавая
    enumeration по таймингу scrypt»), но правило обещания не выполняло.

    Теперь проверка выполняется ВСЕГДА: для несуществующего аккаунта и для
    аккаунта без пароля считается фиктивный хэш — ответ стоит столько же, а
    результат всё равно False. Публичный ответ (401) не меняется.

    ⚠️ Именно «результат всё равно False» (промт КАРМАНА #526). Прежде
    возвращался результат СРАВНЕНИЯ с фиктивным хэшем — а это настоящая
    проверка пароля, только по чужому хэшу. Пока фиктивный хэш считался от
    строки-константы из исходников, её знание давало готовый пароль: вход
    проходил в соц-аккаунт (у которого пароля нет вообще), а при
    несуществующем логине маршрут падал в 500 вместо 401. Теперь сравнение с
    фиктивным хэшем — это ТОЛЬКО выравнивание стоимости, его результат не
    влияет на ответ ни при каких обстоятельствах.
    """
    stored = getattr(user, "password_hash", None) if user is not None else None
    if not stored:
        # Равняем стоимость ответа (scrypt считается по-настоящему) — и ВСЕГДА
        # отвечаем False: пароля нет, значит и совпадения быть не может.
        verify_password(password, _timing_hash())
        return False
    return verify_password(password, stored)


def password_fragment(password_hash: str) -> str:
    """Короткий fingerprint хэша пароля для инвалидации сессий при его смене."""
    return hashlib.sha256(password_hash.encode()).hexdigest()[:12]


def session_fragment(user: Any) -> str:
    """Фрагмент хэша пароля АККАУНТА — по нему гасятся старые сессии.

    Одно место на сервис: фрагмент считается одинаково при выдаче сессионного
    токена (issue_session_token) и при его проверке (session.py,
    routes/internal.py). Прежде выражение ``password_fragment(user.password_hash
    or "")`` было написано в четырёх местах — правило могло разойтись, и тогда
    смена пароля не гасила бы старые сессии (промт КАРМАНА #526).
    """
    return password_fragment(user.password_hash or "")


def esa_cookie_attrs() -> Dict[str, Any]:
    """Набор атрибутов cookie ЕСА — ОДНО место (зона, путь, флаги).

    Почему отдельный общий кусок, а не только два описания целиком. Cookie в
    сервисе ЕСА две: сессионная (``app/auth.py``) и cookie состояния ВК-входа
    (``app/oidc/vk_upstream.py``). Имя и срок у них свои — а вот «в какой зоне
    живёт cookie и какими флагами» одно и то же: тот же домен, тот же путь, тот
    же ``Secure``, тот же ``HttpOnly``, тот же ``SameSite``.

    Причина (промт КАРМАНА #1361). Эти пять признаков были написаны руками в
    двух местах — здесь и в ``oauth_state_cookie_attrs``. То есть смена зоны или
    флага в одной половине не доезжала до другой: cookie сессии и cookie
    состояния ВК-входа могли оказаться в РАЗНЫХ зонах, а правило «гашение
    cookie — тем же набором атрибутов, что и установка» (промты КАРМАНА #1218 и
    #1240) держалось на глазок у каждой из двух копий.

    Теперь общий кусок — здесь, а каждая cookie добавляет своё имя и (если
    надо) свой срок.
    """
    return {
        "domain": get_session_cookie_domain(),
        "path": "/",
        "secure": get_session_cookie_secure(),
        "http_only": True,
        "same_site": "lax",
    }


def delete_esa_cookie(response: Response, attrs: Dict[str, Any]) -> None:
    """Гашение cookie ЕСА — тем же набором атрибутов, что и при установке.

    Почему отдельным помощником, а не вызовом в каждом маршруте. Правило
    «гашение cookie ЕСА» было написано ДВАЖДЫ: для сессионной cookie
    (``app/routes/auth.py``) и для cookie состояния ВК-входа
    (``app/routes/oidc.py``) — копия копии, а правило одно. Сканер прошлого
    захода смотрел только на признак «атрибуты берутся из места» и обе копии
    его проходили: в каждом файле слово ``cookie_attrs()`` было — а САМ вызов
    ``delete_cookie(…)`` писался руками в двух местах.

    Что из этого было: третью cookie ЕСА (или гашение в новом маршруте) легко
    было написать без флага ``Secure`` — и браузер отверг бы удаление (RFC
    6265bis §5.6), то есть «Выйти» оставил бы живую сессию. Ровно тот класс,
    что проект закрывал дважды (#1218 — для сессии, #1240 — для состояния
    ВК-входа).

    Теперь вызов ``delete_cookie(…)`` в сервисе ровно один — здесь, и сканер
    (``tests/test_cookie_attrs.py``) это видит.
    """
    response.delete_cookie(
        attrs["name"],
        path=attrs["path"],
        domain=attrs["domain"],
        secure=attrs["secure"],
        httponly=attrs["http_only"],
        samesite=attrs["same_site"],
    )


def session_cookie_attrs() -> Dict[str, Any]:
    """Атрибуты сессионной куки ЕСА — ОДНО место (установка И гашение).

    Почему атрибуты описаны отдельно от значения. Правило «как выглядит кука
    сессии ЕСА» живёт на границе двух сервисов: внутренний API ЕСА отдаёт порталу
    описание куки (``routes/internal.py``), и портал ставит её ровно так, как
    описал сервис. Значит, набор атрибутов обязано быть описан в одном месте —
    и тем же набором кука должна ГАСИТЬСЯ.

    ⚠️ Гашение — теми же атрибутами, что и установка (промт КАРМАНА #1218,
    второй проход). Прежде установка шла через это описание, а гашение
    собирало ``Set-Cookie`` своими словами и БЕЗ флага ``Secure``
    (``Response.delete_cookie`` по умолчанию его не ставит). А кука ЕСА
    ставится с ``Secure`` (``get_session_cookie_secure()`` — по умолчанию «да»).

    Что из этого следует (RFC 6265bis §5.6, модель хранения — то же правило
    «Leave Secure Cookies Alone», что и на портале в промте КАРМАНА #1134):
    браузер ИГНОРИРУЕТ cookie без ``Secure``, если в хранилище уже есть
    secure-cookie с тем же именем, доменом и путём. То есть удаление не
    удаляло: «Выйти» отвечал 302 и оставлял живую сессию — а кука зонная
    (``.вмалмыже.рф``), то есть выход не работал по всей зоне.

    Формат ОТВЕТА внутреннего API — публичный контракт границы портал↔ЕСА,
    поэтому добавленные поля только дописываются, а не переименовываются.
    """
    return {"name": session_cookie_name(), **esa_cookie_attrs()}


def session_cookie(user: Any) -> Dict[str, Any]:
    """Описание сессионной куки ЕСА — ОДНО место на сервис.

    Что это за описание и кто его читает. Внутренний API ЕСА отдаёт порталу
    описание куки (``routes/internal.py``), и портал ставит её ровно так, как
    описал сервис. Значит, правило «как выглядит кука сессии ЕСА» живёт на
    границе двух сервисов и обязано быть описано в одном месте.

    Прежде атрибуты куки были написаны дважды: в самом ЕСА (здесь, при выдаче
    своей куки) и в портале (``web/src/app/api/auth/password/route.ts`` —
    ``httpOnly``/``sameSite`` там были зашиты). Правило могло разойтись: портал
    поставил бы куку с одними атрибутами, а ЕСА ждал бы другие (промт КАРМАНА
    #526).

    Набор атрибутов — из ``session_cookie_attrs()``: то же самое место, из
    которого берётся и гашение куки (см. там — почему это важно).
    """
    return {
        **session_cookie_attrs(),
        "value": issue_session_token_for(user),
        "max_age": SESSION_TTL_SECONDS,
    }


def session_cookie_name() -> str:
    """Имя сессионной куки ЕСА (из конфига; по умолчанию — как в Сарафане)."""
    return get_session_cookie_name()


def issue_session_token_for(user: Any) -> str:
    """Сессионный токен АККАУНТА — одно место на сервис.

    Правило «токен = uid + роль + фрагмент хэша пароля» было написано в трёх
    местах (routes/auth.py, routes/internal.py, tests/conftest.py), и в двух
    других — проверка того же фрагмента (session.py, routes/internal.py).
    Пока это копии, правило могло разойтись: выдал токен с одним фрагментом —
    проверил с другим, и смена пароля перестала гасить старые сессии
    (промт КАРМАНА #526).
    """
    return issue_session_token(user.id, user.role, session_fragment(user))


# ---------------------------------------------------------------------------
# Сессионные токены
# ---------------------------------------------------------------------------


def issue_session_token(
    user_id: int,
    role: str,
    pwd_fragment: str,
    ttl_seconds: int = SESSION_TTL_SECONDS,
    _now: Optional[float] = None,
) -> str:
    """Подписанный токен сессии: payload.signature (оба — b64url).

    ``iat`` — момент, когда человек РЕАЛЬНО аутентифицировался; из него ЕСА
    берёт `auth_time` в ID-токене. Старая cookie без ``iat`` остаётся валидной:
    `auth_time` тогда просто **не заявляется** (молчать честнее, чем угадывать).
    """
    now = time.time() if _now is None else _now
    payload = {
        "uid": user_id,
        "role": role,
        "pf": pwd_fragment,
        "iat": int(now),
    }
    # Подпись блоба — правило ОДНО на сервис (app/signed.py): тот же формат
    # «b64url(json).b64url(hmac)», что и у state-blob ВК-входа, значит и
    # реализация одна (промт КАРМАНА #1260). Срок блоба пишет тоже он —
    # ``seal_signed_with_expiry`` (промт КАРМАНА #1404): прежде запись срока
    # была написана здесь копией, а в state-blob ВК-входа — второй.
    return seal_signed_with_expiry(payload, _secret(), ttl_seconds, now=now)


def verify_session_token(token: str, _now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """Payload токена, если подпись валидна и не истёк; иначе None.

    Срок сравнивается «включительно»: ``exp`` — это момент, в который токен
    УЖЕ мёртв. Прежнее ``exp < now`` оставляло токен живым ещё на секунду
    после срока (и расходилось с порталом, где та же проверка — ``exp <= now``).

    Разбор подписи и проверка срока — по общему правилу (app/signed.py):
    мусорный блоб — это «не наш», а не исключение (промт КАРМАНА #1404:
    прежде проверка срока была написана здесь копией, а в state-blob ВК-входа —
    второй, и правка в одной не доезжала до другой).
    """
    return open_signed_fresh(token, _secret(), now=_now)




# ---------------------------------------------------------------------------
# Метка «этот запрос уже отправлял переспросить вход» (OIDC prompt=login)
# ---------------------------------------------------------------------------
#
# Зачем она вообще. `prompt=login` означает «пусть человек войдёт ЗАНОВО,
# в рамках этого запроса». Живая сессия требование не выполняет, поэтому
# authorize уводит на страницу входа — и на возврате должен отличить «вошёл
# только что» от «пришёл с той же старой сессией». Без точки отсчёта получается
# петля: старая сессия снова не годится, снова редирект, и так навсегда.
#
# Точка отсчёта едет в самом URL, поэтому она ПОДПИСАНА: без подписи любой
# желающий поставил бы `_reauth=0` и обошёл требование клиента, ничего не
# вводя. Секрет — тот же, что у сессионной куки; метка коротко живёт и ничего
# не значит сама по себе (в ней только момент времени).

REAUTH_MARKER_TTL_SECONDS = 15 * 60


def issue_reauth_marker(_now: Optional[float] = None) -> str:
    """Подписанная метка «переспрашиваем вход, отсчёт отсюда»."""
    now = int(time.time() if _now is None else _now)
    sig = hmac.new(_secret(), str(now).encode(), hashlib.sha256).digest()
    return f"{now}.{b64e(sig)}"


def read_reauth_marker(raw: Optional[str], _now: Optional[float] = None) -> Optional[float]:
    """Момент из метки, если подпись валидна и метка не протухла; иначе None.

    ``None`` читается вызывающим как «метки нет» — то есть требование
    `prompt=login` ещё не выполнено. Протухшую метку (человек ушёл пить чай)
    отбрасываем так же: лучше переспросить второй раз, чем засчитать вход,
    случившийся неизвестно когда.
    """
    if not raw:
        return None
    try:
        ts_raw, sig_b64 = raw.split(".")
        expected = hmac.new(_secret(), ts_raw.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64d(sig_b64)):
            return None
        ts = float(int(ts_raw))
    except (ValueError, TypeError):
        return None
    now = time.time() if _now is None else _now
    if ts > now + 60 or ts < now - REAUTH_MARKER_TTL_SECONDS:
        return None
    return ts
