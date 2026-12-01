"""Адрес возврата извне: битый URL не должен ронять страницу входа (промт КАРМАНА #467).

Причина. ``safe_next`` разбирал адрес через ``urllib.parse.urlsplit`` **без
try/except**. ``urlsplit`` бросает ``ValueError`` на непригодном IPv6-адресе
(``https://[bad`` → «Invalid IPv6 URL»). Значение ``next`` приходит из query
публичной страницы входа ЕСА (``/?next=…``) и из ``/auth/vk/login?next=…`` —
то есть извне. Необработанное исключение уводило **публичную страницу входа**
и публичный вход ВК в 500.

Тот же класс, что закрыт в промте КАРМАНА #446 для порта в адресе возврата
(``service._origin``): адрес извне разбирается внутри ``try``.

Проверяем и правило (safe_next не бросает), и маршрут (страница входа отвечает
200, а не 500).
"""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import get_default_landing
from app.oidc.vk_upstream import absolutize_next, safe_next

# Адреса, на которых urlsplit бросает ValueError («Invalid IPv6 URL»).
BROKEN_URLS = [
    "https://[bad",
    "http://[::1",
]


@pytest.mark.parametrize("raw", BROKEN_URLS)
def test_broken_url_does_not_raise(raw):
    """Битый адрес — дефолт, а не исключение."""
    assert safe_next(raw) == get_default_landing()
    assert absolutize_next(raw, None) == get_default_landing()


@pytest.mark.parametrize("raw", BROKEN_URLS)
async def test_login_page_survives_broken_next(client, raw):
    """Публичная страница входа отвечает 200, а не 500.

    ``next`` приходит из адресной строки — то есть извне. Раньше такой адрес
    ронял страницу входа целиком.
    """
    resp = await client.get("/", params={"next": raw})

    assert resp.status_code == 200


async def test_vk_login_route_survives_broken_next(client):
    """Публичный ``/auth/vk/login`` с битым next — не 500.

    ВК-вход доступен из интернета (через nginx ЕСА), и ``next`` там приходит
    прямо из query.
    """
    resp = await client.get("/auth/vk/login", params={"next": "https://[bad"})

    # 503 — это «ВК-вход не настроен» (нет ESA_VK_APP_ID в тестовом окружении),
    # то есть маршрут дошёл до своей штатной проверки. 500 был бы дефектом.
    assert resp.status_code != 500
