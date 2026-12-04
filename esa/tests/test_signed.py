"""Подписанный блоб «payload.signature» — ОДНО место на сервис ЕСА.

Причина (промт КАРМАНА #1260). Правило «подпись верна — берём payload, иначе
``None``» было написано ДВАЖДЫ, копией друг друга:

- ``app/auth.py::verify_session_token`` — сессионный токен;
- ``app/oidc/vk_upstream.py::verify_oauth_state`` — state-blob ВК-входа.

Формат у них ОДИН И ТОТ ЖЕ (``b64url(json payload).b64url(HMAC-SHA256)``), а
правило — разное: сессионный токен ловил ``AttributeError`` (payload не объект),
state-blob — нет. То есть на ПУБЛИЧНОМ входе по ВК не-объектный payload дал бы
500 вместо отказа по существу — ровно тот класс, что закрыт в промте КАРМАНА
#1031 для не-объектного ответа ВК.

Копия копии — это и есть расхождение: правка в одной копии не трогает другую,
и правило разъезжается (как и вышло с base64url — app/b64.py, промт КАРМАНА
#467).

Формат — публичный контракт сервиса (по нему выданы живые сессии), и он НЕ
меняется: ``b64url(json).b64url(hmac)``, две части через точку.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
from pathlib import Path

from app.auth import _secret, verify_session_token
from app.b64 import b64e
from app.oidc.vk_upstream import verify_oauth_state

APP_DIR = Path(__file__).resolve().parent.parent / "app"
RULE_MODULE = APP_DIR / "signed.py"


def _sign(payload: object) -> str:
    """Подписать блоб тем же рецептом, что и сервис (для проверки границы)."""
    body_b64 = b64e(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(_secret(), body_b64.encode(), hashlib.sha256).digest()
    return f"{body_b64}.{b64e(sig)}"


def test_non_object_payload_is_refused_not_raised():
    """Подписанный, но НЕ-объектный payload — отказ, а не исключение.

    Причина (промт КАРМАНА #1260): сессионный токен ловил ``AttributeError``
    (payload не объект) и отдавал ``None``, а state-blob ВК-входа — нет: тот же
    самый формат, другое правило. То есть на ПУБЛИЧНОМ входе по ВК такой blob
    уводил маршрут в 500 вместо отказа по существу.
    """
    blob = _sign([1, 2, 3])
    assert verify_session_token(blob) is None
    assert verify_oauth_state(blob) is None


def test_the_rule_lives_in_one_module():
    """Правило «подписанный блоб» — одно место на сервис.

    Копия правила — это и есть расхождение: правка в одной копии не трогает
    другую, и правило разъезжается (как и вышло с base64url — app/b64.py).
    """
    assert RULE_MODULE.exists(), "правило должно жить в app/signed.py"

    offenders: list[str] = []
    for path in APP_DIR.rglob("*.py"):
        if path == RULE_MODULE:
            continue
        text = path.read_text(encoding="utf-8")
        # Признак копии: разбор подписанного блоба «вручную» — своя разборка
        # на «base64url-payload + подпись» через точку. (Метка переспроса входа
        # — другой формат: там полезная нагрузка не base64-json, и её разбор
        # здесь не ловится — правило другое.)
        if re.search(r"^\s*\w+_b64, sig_b64 = ", text, re.M):
            offenders.append(str(path.relative_to(APP_DIR)))
        # …и второе: свои функции правила с другими именами.
        if re.search(r"^def (seal_signed|open_signed)\b", text, re.M):
            offenders.append(str(path.relative_to(APP_DIR)))
    assert offenders == [], f"правило продублировано: {sorted(set(offenders))}"


def test_seal_and_open_round_trip():
    """Подписанный блоб разбирается обратно тем же кодом."""
    from app.signed import open_signed, seal_signed

    secret = _secret()
    blob = seal_signed({"st": "state-1", "cv": "verifier"}, secret)
    body, sig = blob.split(".")
    assert body and sig
    assert open_signed(blob, secret) == {"st": "state-1", "cv": "verifier"}


def test_open_signed_refuses_a_tampered_blob():
    """Подмена payload, подмена подписи, чужой секрет и мусор — всё «не наш»."""
    from app.signed import open_signed, seal_signed

    secret = _secret()
    blob = seal_signed({"st": "state-1"}, secret)
    body, sig = blob.split(".")

    forged_body = body[:-2] + ("AB" if not body.endswith("AB") else "CD")
    assert open_signed(f"{forged_body}.{sig}", secret) is None
    assert open_signed(f"{body}.{'A' * len(sig)}", secret) is None
    assert open_signed(blob, b"other-secret") is None
    assert open_signed("мусор", secret) is None
    assert open_signed("", secret) is None


def test_open_signed_refuses_a_non_object_payload():
    """Подписанный, но не-объектный payload — «не наш», а не исключение."""
    from app.signed import open_signed

    assert open_signed(_sign([1, 2, 3]), _secret()) is None


def test_session_token_format_is_unchanged():
    """Формат сессионного токена прежний: b64url(payload).b64url(hmac).

    По нему выданы живые сессии ЕСА — менять его нельзя.
    """
    from app.auth import issue_session_token

    token = issue_session_token(42, "radar", "frag123")
    body, sig = token.split(".")
    assert body and sig
    assert verify_session_token(token) is not None

