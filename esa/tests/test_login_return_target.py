"""Правило «куда возвращать после входа» — ОДНО место (промт КАРМАНА #1338).

Причина. Правило было написано ДВАЖДЫ: в серверной части страницы входа
(``app/routes/pages.py``) и в клиентском JS той же страницы
(``app/templates/login.html``). Копии разошлись РОВНО на вопросе «а что делать
с относительным путём»:

* клиентский код (вход по паролю) относительный путь игнорировал — человек
  уезжал на каталог сервисов;
* клиентский код (вход по ВК) тот же относительный путь передавал в
  ``/auth/vk/login``, а ``absolutize_next`` превращал его в абсолютный адрес
  САМОГО сервиса — то есть человек после входа уезжал на 404: на сервисе входа
  таких адресов нет (есть ``/`` и ``/services``).

То есть одно и то же значение ``next`` давало РАЗНЫЙ исход в зависимости от
того, какую кнопку нажал человек. И «относительный путь ведёт на 404» — это тот
же класс, что проект закрывает для адресов возврата после входа (#378, #554).

Теперь правило живёт в ``app/return_target.py::login_return_target``, и обе
половины страницы подчиняются ему.
"""

from __future__ import annotations

from pathlib import Path

from app.return_target import login_return_target

APP_DIR = Path(__file__).resolve().parent.parent
TEMPLATE = APP_DIR / "app" / "templates" / "login.html"

# Относительный адрес OIDC-редиректа — round-trip внешнего клиента.
OIDC_NEXT = "/oidc/authorize?client_id=test-client&redirect_uri=https%3A%2F%2Fclient.example%2Fcb"


def test_oidc_round_trip_is_kept():
    """OIDC-редирект клиента возвращаем — это и есть round-trip."""
    assert login_return_target(OIDC_NEXT) == OIDC_NEXT


def test_relative_path_without_oidc_redirect_is_dropped():
    """Относительный путь без OIDC-редиректа — «возврат не задан».

    На сервисе входа таких адресов нет, поэтому возврат по ним — это 404.
    """
    for raw in ["/news", "/", "/services", "/foo/bar"]:
        assert login_return_target(raw) is None, raw


def test_empty_next_is_no_return():
    """Пустого возврата нет."""
    assert login_return_target(None) is None
    assert login_return_target("") is None


def test_foreign_host_is_dropped():
    """Чужой дом — не адрес возврата (анти-open-redirect)."""
    assert login_return_target("https://evil.example/steal") is None
    assert login_return_target("//evil.example/steal") is None
    assert login_return_target("/\\n//evil.example") is None


def test_zone_host_is_kept(monkeypatch):
    """Абсолютный адрес в зоне сессионной куки возвращаем (единый вход)."""
    monkeypatch.setenv("ESA_SESSION_COOKIE_DOMAIN", ".xn--80adkdyec4j.xn--p1ai")
    raw = "https://xn--80aal0cd.xn--80adkdyec4j.xn--p1ai/"
    assert login_return_target(raw) == raw


def test_login_template_has_one_return_rule():
    """В шаблоне страницы входа нет копии правила возврата.

    Признак копии — условие вида ``startsWith('/oidc/')`` / ``crossHost`` в
    клиентском JS: это и есть второе правило «куда возвращать после входа».
    Правило одно, и оно в ``app/return_target.py``.

    (Полная проверка «правило одно» — отдельным модулем
    ``test_login_return_rule_copies.py``: она падает понятным сообщением даже
    когда функции ``login_return_target`` ещё нет.)
    """
    template = TEMPLATE.read_text(encoding="utf-8")
    assert "startsWith('/oidc/')" not in template
    assert "crossHost" not in template


async def test_login_page_drops_relative_next(client):
    """Относительный путь без OIDC-редиректа в страницу входа не попадает."""
    resp = await client.get("/", params={"next": "/news"})
    assert resp.status_code == 200
    assert "const safeNext = null" in resp.text


async def test_login_page_keeps_oidc_round_trip(client):
    """OIDC-редирект клиента в страницу входа попадает — обе половины им пользуются."""
    resp = await client.get("/", params={"next": OIDC_NEXT})
    assert resp.status_code == 200
    assert "const safeNext = null" not in resp.text
    assert "client_id=test-client" in resp.text
