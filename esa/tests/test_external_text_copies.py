"""Сканер копий: правило «значение извне → строка» — ОДНО место (промт КАРМАНА #1338).

Причина. Правило «значение извне — это строка (по краям обрезанная), а не
строка — это „поля нет“» было написано ДВАЖДЫ, символ в символ одно и то же:

- ``app/oidc/vk_upstream.py::_external_text`` — профиль ВК;
- ``app/oidc/branding.py::_brand_text`` — брендинг клиента из колонки
  ``oauth_clients.branding``.

Копия копии: правка в одной не доезжала до другой — если бы одна из копий
забыла про обрезку по краям (или про «не строка — пусто»), то на ПУБЛИЧНОМ
входе одна половина правила вела бы себя иначе, чем другая.

Теперь правило живёт в ``app/external.py::external_text``, а оба потребителя
берут его оттуда.

Проверка живёт отдельным модулем, а не в тесте самого правила: так она падает
ПОНЯТНЫМ сообщением даже когда функции ``external_text`` ещё нет (то есть на
прежнем коде) — а не ошибкой импорта при сборе тестов.
"""

from __future__ import annotations

from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent

# Признак копии — само выражение правила: строка, обрезанная по краям, а
# не строка — пусто.
RULE_EXPRESSION = 'isinstance(value, str) else ""'


def test_external_text_rule_lives_in_one_place_only():
    """Правило приведения внешнего значения к строке написано ровно один раз."""
    holders = {
        path.relative_to(APP_DIR).as_posix()
        for path in (APP_DIR / "app").rglob("*.py")
        if RULE_EXPRESSION in path.read_text(encoding="utf-8")
    }

    assert holders == {"app/external.py"}, (
        "правило «значение извне → строка» продублировано: выражение живёт вне "
        f"app/external.py — {sorted(holders)}"
    )


def test_external_text_rule_is_used_by_both_consumers():
    """Оба потребителя берут правило из ``app/external.py``."""
    upstream = (APP_DIR / "app" / "oidc" / "vk_upstream.py").read_text(encoding="utf-8")
    branding = (APP_DIR / "app" / "oidc" / "branding.py").read_text(encoding="utf-8")

    assert "from ..external import external_text" in upstream
    assert "from ..external import external_text" in branding
