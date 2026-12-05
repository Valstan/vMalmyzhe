"""Брендинг страницы входа из БД не должен ронять публичную страницу
(промт КАРМАНА #1282).

Причина находки. Брендинг клиента лежит в JSON-колонке ``oauth_clients.branding``
и приходит в программу как есть (``app/oidc/branding.py::resolve_brand``). Шаблон
``app/templates/login.html`` различает два вида значка:

    {%- if brand.icon and brand.icon.startswith('http') -%}

То есть зовёт метод строки. Значение из БД — не строка (число, список, объект) —
даёт исключение Jinja, а оно не ловится нигде: страница входа ПУБЛИЧНАЯ, её
видит весь район, и «брендинг сломался» означало 500 на странице входа, а не
«картинка не показалась». Второе следствие того же: ``"icon": null`` печатал в
значке слово «None».

Правило: значения брендинга приводятся к строкам в ОДНОМ месте — там, где данные
из БД входят в программу (``resolve_brand``). Шаблон получает только строки и
больше не может сломаться о значение из базы. Поведение для корректных данных —
прежнее (вид страницы тот же).

Проверки по соседству: ``test_branding.py`` — брендинг по ХОСТУ (punycode,
кириллица, порт). Здесь — брендинг по КЛИЕНТУ (значения из JSON-колонки).
"""

from __future__ import annotations

from app.models import OAuthClient


async def _client_with_branding(session, client_id: str, branding: dict) -> None:
    """Клиент с заданным брендингом (значения — как в БД, без приведения)."""
    session.add(
        OAuthClient(
            client_id=client_id,
            name="Клиент с брендингом",
            redirect_uris=["https://client.example/cb"],
            allowed_scopes="openid",
            is_confidential=False,
            branding=branding,
        )
    )
    await session.commit()


async def test_non_string_branding_does_not_break_the_login_page(session, client):
    """Не-строка в брендинге — страница входа жива (а не 500 на публичной странице)."""
    await _client_with_branding(session, "bad-brand", {"icon": 42, "title": None})

    resp = await client.get("/", params={"next": "/oidc/authorize?client_id=bad-brand"})

    assert resp.status_code == 200
    # Имя клиента — в заголовке, и «None» в значке не печатается.
    assert "Клиент с брендингом" in resp.text
    assert ">None<" not in resp.text


async def test_branding_values_are_strings(session):
    """Значения брендинга из БД приводятся к строкам — в одном месте."""
    from app.oidc.branding import resolve_brand

    await _client_with_branding(session, "bad-brand-2", {"icon": 42, "sub": ["a", "b"]})

    brand = await resolve_brand("/oidc/authorize?client_id=bad-brand-2", None)

    assert isinstance(brand["icon"], str)
    assert isinstance(brand["sub"], str)
    assert isinstance(brand["title"], str)
    assert isinstance(brand["accent"], str)


async def test_correct_branding_keeps_the_page_the_same(client):
    """Без брендинга — страница входа жива и прежняя (дефолтный вид)."""
    resp = await client.get("/")

    assert resp.status_code == 200
    assert "Войти в" in resp.text
