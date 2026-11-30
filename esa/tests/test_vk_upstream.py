"""Гард возврата после ВК-входа и срок жизни подписанного state-blob.

`safe_next` решает, куда возвращать человека после ВК-входа. Это единственный
поток, где ответ уходит в браузер как `Location` — поэтому ошибка в правиле
сразу становится open-redirect'ом.
"""

from __future__ import annotations

from app.config import get_default_landing
from app.oidc.vk_upstream import (
    OAUTH_STATE_TTL,
    absolutize_next,
    safe_next,
    sign_oauth_state,
    verify_oauth_state,
)


# ---------------------------------------------------------------------------
# safe_next: куда возвращать
# ---------------------------------------------------------------------------


def test_relative_path_is_kept():
    """Свой относительный путь возвращается как есть."""
    assert safe_next("/services") == "/services"


def test_foreign_host_is_rejected():
    """Чужой хост — в дефолт (open-redirect не проходит)."""
    assert safe_next("https://evil.example/steal") == get_default_landing()


def test_protocol_relative_path_is_rejected():
    """``//evil`` — протокол-относительный URL, в дефолт."""
    assert safe_next("//evil.example") == get_default_landing()


def test_backslash_path_is_rejected():
    """Путь с обратным слэшем — для браузера то же, что ``//evil``.

    Браузер считает обратный слэш разделителем так же, как прямой: ответ
    ``Location: /\\evil.example`` уводит человека на чужой дом. Значит, и
    отбрасывать его надо так же, как протокол-относительный путь.
    """
    assert safe_next("/\\evil.example") == get_default_landing()
    assert safe_next("/a\\b") == get_default_landing()


def test_backslash_path_is_rejected_in_absolutize():
    """Тот же гард на входе ВК-входа (там next приходит прямо из query)."""
    assert absolutize_next("/\\evil.example", None) == get_default_landing()


def test_absolutize_keeps_own_relative_path():
    """Свой путь без привязки к хосту остаётся относительным."""
    assert absolutize_next("/services", "example.invalid") == "/services"


# ---------------------------------------------------------------------------
# state-blob: подпись и срок
# ---------------------------------------------------------------------------


def test_state_blob_round_trip():
    """Подписанный blob разбирается обратно."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    payload = verify_oauth_state(blob, _now=1_000.0)
    assert payload is not None
    assert payload["st"] == "state"


def test_state_blob_expires_exactly_at_exp():
    """Blob мёртв ровно в момент ``exp``, а не на секунду позже."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    exp = 1_000 + OAUTH_STATE_TTL
    assert verify_oauth_state(blob, _now=exp - 0.1) is not None
    assert verify_oauth_state(blob, _now=exp) is None


def test_forged_state_blob_is_rejected():
    """Подделка подписи не проходит."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    body, sig = blob.split(".")
    assert verify_oauth_state(f"{body}.{'A' * len(sig)}", _now=1_000.0) is None
