"""Сканер копий: правило «куда возвращать после входа» — ОДНО место (промт КАРМАНА #1338).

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

Теперь правило живёт в ``app/return_target.py::login_return_target``, а обе
половины страницы подчиняются ему.

Проверка живёт отдельным модулем, а не в тесте самого правила: так она падает
ПОНЯТНЫМ сообщением даже когда функции ``login_return_target`` ещё нет (то есть
на прежнем коде) — а не ошибкой импорта при сборе тестов.
"""

from __future__ import annotations

from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
TEMPLATE = APP_DIR / "app" / "templates" / "login.html"

# Признаки копии правила в клиентском JS страницы входа.
CLIENT_COPY_MARKERS = ("startsWith('/oidc/')", "crossHost")


def test_login_template_has_no_client_side_copy_of_the_rule():
    """В клиентском JS страницы входа нет копии правила возврата."""
    template = TEMPLATE.read_text(encoding="utf-8")
    found = [marker for marker in CLIENT_COPY_MARKERS if marker in template]
    assert found == [], (
        "правило «куда возвращать после входа» продублировано в клиентском JS "
        f"страницы входа: {found}"
    )


def test_return_rule_is_applied_on_the_server():
    """Правило применяется на сервере — в маршруте страницы входа."""
    pages = (APP_DIR / "app" / "routes" / "pages.py").read_text(encoding="utf-8")
    assert "login_return_target(" in pages
