"""Адрес возврата: управляющие символы не проходят (промт КАРМАНА #554).

Причина. Правило «куда ведёт возврат» на портале (``web/src/lib/redirectTarget.ts``)
с 02.09 отбрасывает управляющие символы (промт КАРМАНА #509). В сервисе ЕСА
правило было написано отдельно (``app/oidc/vk_upstream.py``) и управляющие
символы пропускало: гард ловил обратный слэш, но не табуляцию и перевод строки.

Почему это не «мелочь». Разбор URL (WHATWG — в браузере, ``urlsplit`` — в
Python) ВЫБРАСЫВАЕТ ASCII-табуляцию и перевод строки ДО разбора. То есть наш
гард проверял строку ``"/\\n//evil.example"`` — «свой путь, всё в порядке», — а
браузер по этой строке строил ``"//evil.example"``: протокол-относительный
адрес ЧУЖОГО дома. И сам управляющий символ доезжал до заголовка ``Location``
ответа, а такой ответ ASGI-сервер не отдаёт вовсе: публичный маршрут возврата
ВК-входа отвечал «сломанным» ответом вместо редиректа.

Правило — одно место на сервис: ``app/return_target.py``.
"""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlsplit

from app.config import get_default_landing
from app.oidc.vk_upstream import absolutize_next, safe_next

APP_DIR = Path(__file__).resolve().parent.parent / "app"
RULE_MODULE = APP_DIR / "return_target.py"

# Значения с управляющим символом. Разбор адреса их выбросит — и построит по
# остатку адрес чужого дома (см. тест ниже, где это показано наглядно).
CONTROL_TARGETS = [
    "/\n//evil.example",
    "/\r//evil.example",
    "/\t//evil.example",
    "https://portal.example/\n//evil.example",
    "https://portal.example\n@evil.example/",
]


def test_control_chars_are_not_a_return_target():
    """Управляющий символ — значение непригодно: в дефолт, а не «как есть»."""
    for raw in CONTROL_TARGETS:
        assert safe_next(raw) == get_default_landing(), raw
        assert absolutize_next(raw, None) == get_default_landing(), raw


def test_control_chars_do_not_survive_absolutize():
    """Тот же гард на входе ВК-входа (там ``next`` приходит прямо из query).

    Хост здесь — в зоне сессионной куки, то есть адрес возврата был бы
    absolut'нут и ушёл бы в ``Location`` вместе с управляющим символом.
    """
    zone = ".xn--80adkdyec4j.xn--p1ai"  # .вмалмыже.рф в punycode
    import os

    previous = os.environ.get("ESA_SESSION_COOKIE_DOMAIN")
    os.environ["ESA_SESSION_COOKIE_DOMAIN"] = zone
    try:
        for raw in CONTROL_TARGETS:
            for value in (
                safe_next(raw),
                absolutize_next(raw, "вход.вмалмыже.рф"),
                absolutize_next(raw, None),
            ):
                assert not re.search(r"[\x00-\x1f\x7f]", value), (raw, value)
    finally:
        if previous is None:
            os.environ.pop("ESA_SESSION_COOKIE_DOMAIN", None)
        else:
            os.environ["ESA_SESSION_COOKIE_DOMAIN"] = previous


def test_parser_sees_a_foreign_host_where_our_guard_saw_our_own_path():
    """Наглядно: разбор адреса выбрасывает управляющий символ.

    ``urlsplit`` (как и браузерный WHATWG-разбор) выбрасывает ASCII-табуляцию
    и перевод строки ДО разбора. Поэтому строка, которую наш гард считал
    «своим адресом», после разбора становится адресом ЧУЖОГО дома: символ
    выпал из ХОСТА, и наш хост превратился в userinfo.

    В браузере то же верно и для относительной формы:
    ``new URL('/\\n//evil.example', 'https://portal.example/')`` → хост
    ``evil.example`` (проверено в тестах портала,
    ``web/src/lib/redirectTarget.test.ts``).
    """
    raw = "https://portal.example\n@evil.example/"
    parts = urlsplit(raw)
    assert parts.hostname == "evil.example"
    # А гард обязан такое значение отбросить.
    assert safe_next(raw) == get_default_landing()


def test_ordinary_values_still_pass():
    """Правило не должно сломать обычные адреса возврата."""
    assert safe_next("/services") == "/services"
    assert absolutize_next("/services", "example.invalid") == "/services"
    assert safe_next("//evil.example") == get_default_landing()
    assert safe_next("/\\evil.example") == get_default_landing()
    assert safe_next("https://evil.example/steal") == get_default_landing()


# Обратный слэш в АБСОЛЮТНОМ адресе (промт КАРМАНА #1149).
#
# Почему это не «уже закрыто». Обратный слэш гард ловил — но только в
# ОТНОСИТЕЛЬНОМ пути («/\\evil.example»). В абсолютном адресе он проходил, а
# там он опаснее всего: браузер (WHATWG) считает обратный слэш разделителем
# наравне с прямым, то есть
#
#     new URL('https://evil.example\\@our.host/steal')  →  host = evil.example
#
# а ``urlsplit`` (Python) берёт хост по последнему «@»:
#
#     urlsplit('https://evil.example\\@our.host/steal').hostname → 'our.host'
#
# То есть наш гард считал адрес «своим» (хост в зоне сессионной куки), а
# браузер ушёл бы на чужой дом — мимо зоны куки. На портале тот же приём
# закрыт («web/src/lib/redirectTarget.ts»: управляющие символы И обратный
# слэш).
BACKSLASH_TARGETS = [
    "https://evil.example\\@xn--80adkdyec4j.xn--p1ai/steal",
    "https://evil.example\\@portal.example/",
]


def test_backslash_in_absolute_url_is_not_a_return_target(monkeypatch):
    """Обратный слэш в абсолютном адресе — не адрес возврата (в дефолт)."""
    monkeypatch.setenv("ESA_SESSION_COOKIE_DOMAIN", ".xn--80adkdyec4j.xn--p1ai")
    for raw in BACKSLASH_TARGETS:
        assert safe_next(raw) == get_default_landing(), raw


def test_backslash_does_not_survive_absolutize(monkeypatch):
    """Тот же гард на входе ВК-входа (там ``next`` приходит прямо из query)."""
    monkeypatch.setenv("ESA_SESSION_COOKIE_DOMAIN", ".xn--80adkdyec4j.xn--p1ai")
    for raw in BACKSLASH_TARGETS:
        assert absolutize_next(raw, "вход.вмалмыже.рф") == get_default_landing(), raw
        assert "\\" not in absolutize_next(raw, None), raw


def test_parser_sees_a_foreign_host_where_our_guard_saw_our_own_host(monkeypatch):
    """Наглядно: браузер и urlsplit считают хост по-разному.

    Значение ниже — адрес чужого дома для браузера и адрес нашего хоста для
    Python. Пока гард смотрел на ``urlsplit``, такой адрес проходил как
    «свой».
    """
    raw = "https://evil.example\\@xn--80adkdyec4j.xn--p1ai/steal"
    assert urlsplit(raw).hostname == "xn--80adkdyec4j.xn--p1ai"
    # А гард обязан такое значение отбросить.
    monkeypatch.setenv("ESA_SESSION_COOKIE_DOMAIN", ".xn--80adkdyec4j.xn--p1ai")
    assert safe_next(raw) == get_default_landing()


def test_the_rule_lives_in_one_module():
    """Правило «куда ведёт возврат» — одно место на сервис.

    Копия правила — это и есть расхождение: правка в одной копии не трогает
    другую, и правило разъезжается (как и вышло с управляющими символами —
    портал их отбрасывает, а ЕСА нет).
    """
    assert RULE_MODULE.exists(), "правило должно жить в app/return_target.py"
    offenders: list[str] = []
    for path in APP_DIR.rglob("*.py"):
        if path == RULE_MODULE:
            continue
        text = path.read_text(encoding="utf-8")
        if re.search(r"^def (safe_next|absolutize_next)\b", text, re.M):
            offenders.append(str(path.relative_to(APP_DIR)))
    assert offenders == []
