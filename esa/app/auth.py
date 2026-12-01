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
import json
import logging
import secrets
import time
from typing import Any, Dict, Optional

from .b64 import b64d, b64e
from .config import get_session_cookie_name, get_web_secret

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
_TIMING_HASH: Optional[str] = None


def _timing_hash() -> str:
    """Хэш-заглушка той же стойкости, что и настоящий."""
    global _TIMING_HASH
    if _TIMING_HASH is None:
        _TIMING_HASH = hash_password("timing-equalizer-not-a-secret")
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
    """
    stored = getattr(user, "password_hash", None) if user is not None else None
    if not stored:
        return verify_password(password, _timing_hash())
    return verify_password(password, stored)


def password_fragment(password_hash: str) -> str:
    """Короткий fingerprint хэша пароля для инвалидации сессий при его смене."""
    return hashlib.sha256(password_hash.encode()).hexdigest()[:12]


def session_cookie_name() -> str:
    """Имя сессионной куки ЕСА (из конфига; по умолчанию — как в Сарафане)."""
    return get_session_cookie_name()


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
        "exp": int(now + ttl_seconds),
    }
    payload_b64 = b64e(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(_secret(), payload_b64.encode(), hashlib.sha256).digest()
    return f"{payload_b64}.{b64e(sig)}"


def verify_session_token(token: str, _now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """Payload токена, если подпись валидна и не истёк; иначе None.

    Срок сравнивается «включительно»: ``exp`` — это момент, в который токен
    УЖЕ мёртв. Прежнее ``exp < now`` оставляло токен живым ещё на секунду
    после срока (и расходилось с порталом, где та же проверка — ``exp <= now``).
    """
    try:
        payload_b64, sig_b64 = token.split(".")
        expected = hmac.new(_secret(), payload_b64.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64d(sig_b64)):
            return None
        payload = json.loads(b64d(payload_b64))
        now = time.time() if _now is None else _now
        if int(payload.get("exp", 0)) <= now:
            return None
        return payload
    except (ValueError, TypeError, json.JSONDecodeError, AttributeError):
        return None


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
