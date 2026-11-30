"""Чтение env-настроек сервиса ЕСА.

Дефект (промт КАРМАНА #400): флаг ``Secure`` у сессионной cookie читался как
``== "1"``, поэтому значение «true» — самый естественный выбор человека —
молча означало «без Secure», и сессионная кука поехала бы без Secure по http.
Плюс имя cookie читалось сервисом по одной переменной, а порталом по другой —
две копии одного правила.
"""

from __future__ import annotations

from app.config import (
    esa_disabled,
    get_session_cookie_name,
    get_session_cookie_secure,
)


# ---------------------------------------------------------------------------
# Флаг Secure
# ---------------------------------------------------------------------------


def test_secure_cookie_flag_accepts_common_truthy_values(monkeypatch):
    """«1/true/yes/on» — значит «да» (а не «неизвестно» → «нет»)."""
    for value in ("1", "true", "TRUE", "True", "yes", "on"):
        monkeypatch.setenv("ESA_SESSION_COOKIE_SECURE", value)
        assert get_session_cookie_secure() is True, value


def test_secure_cookie_flag_accepts_falsy_values(monkeypatch):
    """«0/false/no/off» — значит «нет» (явное решение оператора)."""
    for value in ("0", "false", "FALSE", "no", "off"):
        monkeypatch.setenv("ESA_SESSION_COOKIE_SECURE", value)
        assert get_session_cookie_secure() is False, value


def test_secure_cookie_flag_defaults_to_secure(monkeypatch):
    """Переменной нет — cookie Secure (прод — только HTTPS)."""
    monkeypatch.delenv("ESA_SESSION_COOKIE_SECURE", raising=False)
    monkeypatch.delenv("SESSION_COOKIE_SECURE", raising=False)
    assert get_session_cookie_secure() is True


def test_secure_cookie_flag_keeps_default_on_garbage(monkeypatch):
    """Мусор в переменной — дефолт (Secure), а не «выключено»."""
    monkeypatch.setenv("ESA_SESSION_COOKIE_SECURE", "мусор")
    assert get_session_cookie_secure() is True


def test_disabled_switch_uses_the_same_truthy_dictionary(monkeypatch):
    """Kill-switch читается по тому же словарю истины."""
    for value in ("1", "true", "yes", "on"):
        monkeypatch.setenv("ESA_DISABLED", value)
        assert esa_disabled() is True, value
    for value in ("0", "false", "no", "off"):
        monkeypatch.setenv("ESA_DISABLED", value)
        assert esa_disabled() is False, value


# ---------------------------------------------------------------------------
# Имя сессионной cookie — одно правило на обе стороны границы
# ---------------------------------------------------------------------------


def test_session_cookie_name_prefers_canonical_env(monkeypatch):
    """Каноническая переменная — ``ESA_SESSION_COOKIE`` (её читает и портал)."""
    monkeypatch.setenv("ESA_SESSION_COOKIE", "esa_zone")
    monkeypatch.setenv("ESA_SESSION_COOKIE_NAME", "legacy_name")
    assert get_session_cookie_name() == "esa_zone"


def test_session_cookie_name_falls_back_to_legacy_env(monkeypatch):
    """Старое имя переменной осталось запасным."""
    monkeypatch.delenv("ESA_SESSION_COOKIE", raising=False)
    monkeypatch.setenv("ESA_SESSION_COOKIE_NAME", "legacy_name")
    assert get_session_cookie_name() == "legacy_name"


def test_session_cookie_name_default(monkeypatch):
    """Без переменных — документированное имя по умолчанию."""
    monkeypatch.delenv("ESA_SESSION_COOKIE", raising=False)
    monkeypatch.delenv("ESA_SESSION_COOKIE_NAME", raising=False)
    assert get_session_cookie_name() == "setka_session"
