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

Подпись сравнивается ``hmac.compare_digest`` (по БАЙТАМ) и в постоянном времени.
"""

from __future__ import annotations

import hashlib
import hmac
import json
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


__all__ = ["open_signed", "seal_signed"]
