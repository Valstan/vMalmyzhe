"""Брендинг страницы единого входа и правило приведения хоста к ASCII.

Причина (промт КАРМАНА #422). Карта брендов по хостам записана в punycode
(``xn--80aal0cd...``), а сопоставление шло по СЫРОМУ хосту. Кириллический URL
(``https://радар.вмалмыже.рф/``) даёт hostname с кириллицей — брендинг «Радар»
не срабатывал, и страница входа показывала нейтральные «Сервисы Малмыжа»
человку, который пришёл с Радара.

То же правило (кириллический хост и его punycode — одно и то же) в
``app/oidc/vk_upstream.py`` уже было — значит, правило было написано дважды, и
в одном месте про него забыли. Теперь оно одно: ``app/hostnames.py``.
"""

from __future__ import annotations

from app.hostnames import ascii_host
from app.oidc.branding import resolve_brand

RADAR_PUNYCODE = "xn--80aal0cd.xn--80adkdyec4j.xn--p1ai"


# ---------------------------------------------------------------------------
# Правило приведения хоста к ASCII (одно на весь сервис)
# ---------------------------------------------------------------------------


def test_ascii_host_encodes_cyrillic():
    """Кириллический хост приводится к punycode."""
    assert ascii_host("радар.вмалмыже.рф") == RADAR_PUNYCODE


def test_ascii_host_keeps_punycode_as_is():
    """Готовый punycode не меняется."""
    assert ascii_host(RADAR_PUNYCODE) == RADAR_PUNYCODE


def test_ascii_host_strips_port_and_trailing_dot():
    """Порт и хвостовая точка — не часть имени хоста."""
    assert ascii_host("радар.вмалмыже.рф:443") == RADAR_PUNYCODE
    assert ascii_host("радар.вмалмыже.рф.") == RADAR_PUNYCODE
    assert ascii_host("Example.COM") == "example.com"


def test_ascii_host_of_garbage_is_empty():
    """Мусор и пустота — пустой хост (дальше — «хост не опознан»)."""
    assert ascii_host("") == ""
    assert ascii_host(None) == ""
    assert ascii_host("   ") == ""


# ---------------------------------------------------------------------------
# Брендинг по хосту
# ---------------------------------------------------------------------------


async def test_brand_for_punycode_next_url():
    """Punycode-хост в next → брендинг «Радар» (как и было)."""
    brand = await resolve_brand(f"https://{RADAR_PUNYCODE}/feed", None)
    assert brand["title"] == "Радар"


async def test_brand_for_cyrillic_next_url():
    """Кириллический хост в next → тот же брендинг «Радар»."""
    brand = await resolve_brand("https://радар.вмалмыже.рф/feed", None)
    assert brand["title"] == "Радар"


async def test_brand_for_cyrillic_host_header():
    """Кириллический Host-заголовок → брендинг «Радар»."""
    brand = await resolve_brand(None, "радар.вмалмыже.рф")
    assert brand["title"] == "Радар"


async def test_brand_for_host_header_with_port():
    """Host с портом — тот же брендинг (порт не часть имени)."""
    brand = await resolve_brand(None, "радар.вмалмыже.рф:8443")
    assert brand["title"] == "Радар"


async def test_unknown_host_keeps_default_brand():
    """Чужой хост — нейтральный дефолт (брендинг косметический, fail-open)."""
    brand = await resolve_brand("https://xn--80aal0cd.xn--80adkdyec4j.xn--p1ai.evil.example/", None)
    assert brand["title"] == "Сервисы Малмыжа"
