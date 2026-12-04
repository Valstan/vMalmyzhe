"""Отказ входа по ВК доходит до человека (промт КАРМАНА #1198).

Причина находки. Отказ входа по ВК старательно собирался: модуль ВК называл
свой факт («что ответил ВК и какой HTTP-статус», промт #1079), маршрут писал
подробность в журнал. Но по дороге к человеку отказ ТЕРЯЛСЯ:

* маршрут клал в адрес ТЕКСТ отказа (``/?error=…``);
* страница входа этот параметр НЕ читала — она вообще не знала про ``error``;
* блок ошибки в шаблоне был пустым и скрытым (``d-none``), и наполнялся он
  только из JS — то есть отказ формы, а не отказа сервера.

Итог: человек, у которого вход по ВК не удался (истёкшая сессия, отказ ВК,
недоступный обмен), возвращался на страницу входа и видел ПРОСТО форму — без
единого слова о том, что произошло. Причина отказа была видна только в
журнале.

Как теперь. В адрес едет КОД причины, а текст даёт страница — ровно как на
портале (``web/src/lib/auth/errors.ts``). Текст в адресе подделывается ссылкой
(``/?error=Позвоните по номеру…``) — это фишинг на странице входа, поэтому
показывается только наш собственный текст по известному коду.
"""

from __future__ import annotations


async def test_vk_refusal_reaches_the_person(client):
    """Отказ входа по ВК виден на странице входа — а не только в журнале."""
    resp = await client.get("/", params={"error": "vk_state"})
    assert resp.status_code == 200
    assert "Сессия входа через ВКонтакте истекла" in resp.text


async def test_foreign_error_text_is_not_shown(client):
    """Чужой текст в адресе на странице входа не показывается.

    Ссылка ``/?error=…`` может прийти откуда угодно — показывать её текст на
    странице входа значит отдать злоумышленнику место для рыбалки.
    """
    resp = await client.get("/", params={"error": "Позвоните по номеру +7-900-000-00-00"})
    assert resp.status_code == 200
    assert "Позвоните по номеру" not in resp.text


async def test_unknown_error_code_shows_nothing(client):
    """Неизвестный код — «ничего не показываем», а не пустой блок ошибки."""
    resp = await client.get("/", params={"error": "что-то-чужое"})
    assert resp.status_code == 200
    assert "что-то-чужое" not in resp.text


async def test_login_page_without_error_has_no_error_block(client):
    """Обычная страница входа — без блока отказа (поведение прежнее)."""
    resp = await client.get("/")
    assert resp.status_code == 200
    assert "Сессия входа через ВКонтакте" not in resp.text


async def test_vk_callback_without_state_returns_error_code(client):
    """Отказ ВК-контура едет КОДОМ, а не текстом.

    Проверяем адрес редиректа: в нём должен быть код причины из карты
    (``app/login_errors.py``), а не произвольный текст.
    """
    resp = await client.get("/auth/vk/callback", params={"code": "x", "device_id": "y"})
    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_state"


async def test_vk_callback_without_code_returns_error_code(client):
    """ВК не вернул code/device_id — свой код отказа, а не общий.

    До этой ветки дело доходит только с ПОДПИСАННОЙ сессией ВК-входа: сначала
    сверяется state, потом проверяется, что прислал ВК.
    """
    from app.oidc import vk_upstream

    blob = vk_upstream.sign_oauth_state({"st": "state-1", "cv": "verifier", "next": "/"})
    client.cookies.set(vk_upstream.OAUTH_STATE_COOKIE, blob)

    resp = await client.get("/auth/vk/callback", params={"state": "state-1"})
    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_code"


async def test_vk_callback_with_vk_error_returns_error_code(client):
    """ВК сам отказал — свой код отказа (текст ВК в адрес не едет)."""
    resp = await client.get(
        "/auth/vk/callback",
        params={"error": "access_denied", "error_description": "Позвоните по номеру +7-900"},
    )
    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_denied"


async def test_vk_login_not_configured_leads_to_the_login_page(client, monkeypatch):
    """Ненастроенный ВК-вход — страница входа с объяснением, а не JSON-503.

    Человек приходит по кнопке «Войти через ВКонтакте» на ЖИВУЮ страницу
    входа: JSON-503 там выглядит как поломка сервиса и ничего не объясняет.
    """
    monkeypatch.delenv("ESA_VK_APP_ID", raising=False)
    monkeypatch.delenv("RADAR_ID_VK_APP_ID", raising=False)

    resp = await client.get("/auth/vk/login")
    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_unavailable"

    page = await client.get(resp.headers["location"])
    assert page.status_code == 200
    assert "Вход через ВКонтакте сейчас недоступен" in page.text
