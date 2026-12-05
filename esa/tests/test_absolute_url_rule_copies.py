"""Сканер копий: правило «значение — абсолютный http(s)-адрес» — ОДНО место.

Причина (промт КАРМАНА #1389). Правило «это абсолютный http(s)-адрес» было
написано ЧЕТЫРЕ раза, символ в символ одно и то же:

- ``app/return_target.py::safe_next`` — какие значения допустимы адресом
  возврата;
- ``app/return_target.py::login_return_target`` — тот же вопрос для правила
  «куда ведёт возврат после входа»;
- ``app/return_target.py::absolutize_next`` — тот же вопрос для привязки
  относительного пути к хосту;
- ``app/oidc/branding.py::resolve_brand`` — тот же вопрос для выбора брендинга
  по хосту абсолютного адреса.

Копия копия: правка в одной копии не доезжала до другой — ровно тот дефект
(«правка в одной копии — не правка, а расхождение»), который проект закрывает
для правил cookie (#1218, #1240, #1361), для значений извне (#1338) и для адреса
возврата (#554, #1149, #1338).

Теперь правило живёт в ``app/return_target.py::is_absolute_http_url``, а все
четыре потребителя берут его оттуда.

Проверка живёт отдельным модулем, а не в тесте самого правила: так она падает
ПОНЯТНЫМ сообщением даже когда функции ``is_absolute_http_url`` ещё нет (то есть
на прежнем коде) — а не ошибкой импорта при сборе тестов.
"""

from __future__ import annotations

from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent

# Признак копии — сам литерал схемы в выражении правила. Берём литерал, а не
# форму вызова: копии писались и как `startswith("http://")`, и как
# `startswith(("http://", "https://"))` — признак должен ловить ОБЕ формы.
RULE_EXPRESSION = '"http://"'


def test_absolute_http_url_rule_lives_in_one_place_only():
    """Правило «значение — абсолютный http(s)-адрес» написано ровно один раз."""
    holders = {
        path.relative_to(APP_DIR).as_posix()
        for path in (APP_DIR / "app").rglob("*.py")
        if RULE_EXPRESSION in path.read_text(encoding="utf-8")
    }

    assert holders == {"app/return_target.py"}, (
        "правило «значение — абсолютный http(s)-адрес» продублировано: выражение "
        f"живёт вне app/return_target.py — {sorted(holders)}"
    )


def test_all_consumers_take_the_rule_from_return_target():
    """Все потребители берут правило из ``app/return_target.py``."""
    return_target = (APP_DIR / "app" / "return_target.py").read_text(encoding="utf-8")
    branding = (APP_DIR / "app" / "oidc" / "branding.py").read_text(encoding="utf-8")

    assert "def is_absolute_http_url(" in return_target, (
        "правило должно жить в app/return_target.py::is_absolute_http_url"
    )
    assert "from ..return_target import" in branding, (
        "брендинг должен брать правило из app/return_target.py, а не писать своё"
    )
    assert "is_absolute_http_url" in branding


def test_the_helper_answers_the_same_way_as_the_old_expressions():
    """Поведение помощника — прежнее: те же значения считаются абсолютными."""
    from app.return_target import is_absolute_http_url

    for value in ("http://portal.example/x", "https://portal.example/x"):
        assert is_absolute_http_url(value) is True, value
    for value in (None, "", "/relative", "//protocol-relative", "HTTP://portal.example", "ftp://x"):
        assert is_absolute_http_url(value) is False, value
