"""Подписанный блоб «payload.signature» — ОДНО место на сервис ЕСА.

Формат (публичный контракт сервиса, НЕ меняется):
    ``b64url(json payload) . b64url(HMAC-SHA256(secret, payload_b64))``

Его используют ДВА независимых носителя:

- сессионный токен ЕСА (``app/auth.py``);
- подписанный state-blob ВК-входа (``app/oidc/vk_upstream.py``).

Причина (промт КАРМАНА #1260). Правило «подпись верна — берём payload, иначе
``None``» было написано ДВАЖДЫ, копией друг друга, — и копии РАЗОШЛИСЬ:
сессионный токен ловил ``AttributeError`` (payload не объект), а state-blob — нет.
То есть на ПУБЛИЧНОМ входе по ВК не-объектный payload дал бы 500 вместо отказа
по существу — ровно тот класс, что закрыт в промте КАРМАНА #1031 для
не-объектного ответа ВК.

Формат у обоих носителей ОДИН И ТОТ ЖЕ, значит и правило одно — здесь.
Правило base64url — тоже одно место (``app/b64.py``, промт КАРМАНА #467).

⚠️ Формат «метка переспроса входа» (``app/auth.py::read_reauth_marker``) — ДРУГОЙ:
там полезная нагрузка — не base64-json, а открытый текст с меткой времени
(``<ts>.<подпись>``). Он сюда НЕ относится и живёт по-своему; смешивать его с
этим форматом нельзя.

Правило «срок подписанного блоба» — тоже здесь (промт КАРМАНА #1404): запись
срока и его проверка были написаны в четырёх местах (два носителя, запись и
проверка), а сканера копий на это правило не было.

Подпись сравнивается ``hmac.compare_digest`` (по БАЙТАМ) и в постоянном времени.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any, Dict, Mapping, Optional

from .b64 import b64d, b64e


def seal_signed(payload: Mapping[str, Any], secret: bytes) -> str:
    """Подписать payload: ``b64url(json).b64url(hmac)``.

    Формат прежний — по нему выданы живые сессии ЕСА, и менять его нельзя.
    """
    body_b64 = b64e(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(secret, body_b64.encode(), hashlib.sha256).digest()
    return f"{body_b64}.{b64e(sig)}"


def open_signed(blob: str, secret: bytes) -> Optional[Dict[str, Any]]:
    """Разобрать подписанный блоб.

    ``None`` — подпись не сошлась, блоб битый или полезная нагрузка — НЕ
    объект. Никаких исключений наружу: мусорный блоб — это «не наш», а не
    «сервис сломался».
    """
    try:
        body_b64, sig_b64 = blob.split(".")
        expected = hmac.new(secret, body_b64.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64d(sig_b64)):
            return None
        payload = json.loads(b64d(body_b64))
    except (ValueError, TypeError, AttributeError, json.JSONDecodeError):
        return None
    # Полезная нагрузка — объект: иначе «payload.get(…)» упал бы на списке.
    # Не-объектный payload подписан быть не может (подписываем только dict),
    # но проверка обязательна: блоб приходит извне.
    if not isinstance(payload, dict):
        return None
    return payload


# ---------------------------------------------------------------------------
# Правило «срок подписанного блоба» — ОДНО место на сервис
# (промт КАРМАНА #1404)
# ---------------------------------------------------------------------------
#
# Причина. Подписанный блоб с полем ``exp`` носят ДВА независимых носителя:
#
# - сессионный токен ЕСА (``app/auth.py``);
# - подписанный state-blob ВК-входа (``app/oidc/vk_upstream.py``).
#
# И запись срока, и его проверка были написаны в каждом носителе СВОИМИ
# словами — четыре места, символ в символ одно и то же:
#
#   * ``app/auth.py::issue_session_token`` — ``"exp": int(now + ttl_seconds)``;
#   * ``app/oidc/vk_upstream.py::sign_oauth_state`` — ``body["exp"] = int(now + OAUTH_STATE_TTL)``;
#   * ``app/auth.py::verify_session_token`` — ``int(payload.get("exp", 0)) <= now``;
#   * ``app/oidc/vk_upstream.py::verify_oauth_state`` — то же выражение.
#
# Копия копия: правка в одной копии не доезжала до другой — ровно тот дефект
# («правка в одной копии — не правка, а расхождение»), который проект закрывает
# для правил cookie (#1218, #1240, #1361), для значений извне (#1338) и для
# адреса возврата (#554, #1149, #1338, #1389). И сканера копий на это правило
# не было: прежние сканеры смотрели на другие признаки.
#
# Теперь правило одно — здесь: запись срока (``seal_signed_with_expiry``) и его
# проверка (``open_signed_fresh``), а потребители берут их отсюда.
#
# ⚠️ Граница прежняя: ``exp`` — момент, в который блоб УЖЕ мёртв (сравнение
# «включительно»), а блоб без ``exp`` или с нечисловым сроком — недействителен.
# Формат подписанного блоба и сами выданные токены не меняются: запись срока
# даёт тот же байт-в-байт результат, что и прежняя (см. тест).


def seal_signed_with_expiry(
    payload: Mapping[str, Any],
    secret: bytes,
    ttl_seconds: int,
    *,
    now: Optional[float] = None,
) -> str:
    """Подписать payload вместе со сроком — срок пишется ОДНО место.

    Срок (``exp``) добавляется последним ключом — ровно как прежде, то есть
    подписанный блоб выходит байт-в-байт тем же, что и до правки.
    """
    moment = time.time() if now is None else now
    body = dict(payload)
    body["exp"] = int(moment + ttl_seconds)
    return seal_signed(body, secret)


def signed_expired(payload: Mapping[str, Any], now: float) -> bool:
    """Истёк ли срок блоба (``exp``)?

    Граница — «включительно»: ``exp`` это момент, в который блоб УЖЕ мёртв.
    Блок без срока или с нечисловым сроком — недействителен (то же, что было
    в прежних копиях: отсутствие или мусор в ``exp`` — «не наш»).
    """
    try:
        return int(payload.get("exp", 0)) <= now
    except (TypeError, ValueError):
        return True


def open_signed_fresh(
    blob: str,
    secret: bytes,
    *,
    now: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Разобрать подписанный блоб И проверить его срок.

    ``None`` — подпись не сошлась, блоб битый, полезная нагрузка — не объект
    или срок истёк.
    """
    payload = open_signed(blob, secret)
    if payload is None:
        return None
    moment = time.time() if now is None else now
    if signed_expired(payload, moment):
        return None
    return payload


__all__ = [
    "open_signed",
    "open_signed_fresh",
    "seal_signed",
    "seal_signed_with_expiry",
    "signed_expired",
]
