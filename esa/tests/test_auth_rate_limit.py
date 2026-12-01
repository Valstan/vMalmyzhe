"""Лимит запросов на публичных маршрутах входа ЕСА.

Причина (промт КАРМАНА #509). Лимит по IP стоял на всех публичных маршрутах
ЕСА (authorize, token, logout, vk-login, vk-callback) — и НЕ стоял на двух
публичных маршрутах, где проверяют пароль:

* ``POST /api/auth/login``    — живая публичная страница входа ЕСА;
* ``POST /api/auth/register`` — тот же инвайт-код перебирали так же.

nginx отдаёт наружу весь vhost ЕСА, кроме ``/internal/``
(``deploy/nginx/esa-tls.conf``), то есть эти маршруты доступны из интернета.
Без лимита пароль (и инвайт-код) перебирались без ограничения частоты: каждая
проверка — scrypt, то есть медленно, но безлимитно.

Проверяем РЕЗУЛЬТАТ, а не устройство лимитера (счётчик разобран в
``test_rate_limit.py``): публичный маршрут входа отдаёт 429, когда лимит
исчерпан.
"""

from __future__ import annotations

import pytest

from app import rate_limit


@pytest.fixture
def small_limiter(monkeypatch):
    """Лимит с маленьким окном — чтобы проверить отказ, не делая 30 попыток."""
    limiter = rate_limit.FixedWindowLimiter(per_minute=2, per_day=100)
    monkeypatch.setattr(rate_limit, "_limiter", limiter)
    return limiter


async def test_login_endpoint_is_rate_limited(client, small_limiter):
    """Вход с исчерпанным лимитом → 429, а не «ещё одна попытка пароля»."""
    for _ in range(2):
        resp = await client.post(
            "/api/auth/login",
            json={"login": "нет-такого", "password": "secret-pass"},
        )
        assert resp.status_code == 401  # лимит ещё есть — обычный отказ

    resp = await client.post(
        "/api/auth/login",
        json={"login": "нет-такого", "password": "secret-pass"},
    )
    assert resp.status_code == 429
    assert resp.headers.get("Retry-After")


async def test_register_endpoint_is_rate_limited(client, small_limiter):
    """Регистрация делит тот же лимит с входом — инвайт-код перебирают так же."""
    # Ответы первых попыток не важны: аккаунт может создаться (200), логин
    # может быть занят (409), инвайт может не совпасть (403). Важно, что лимит
    # их ПРОПУСКАЕТ, а не отсекает.
    for _ in range(2):
        resp = await client.post(
            "/api/auth/register",
            json={"login": "novichok", "password": "длинный-пароль"},
        )
        assert resp.status_code in (200, 403, 409)

    resp = await client.post(
        "/api/auth/register",
        json={"login": "novichok", "password": "длинный-пароль"},
    )
    assert resp.status_code == 429


async def test_rate_limit_does_not_block_normal_login(client, small_limiter, make_user):
    """Обычный вход под лимитом проходит — лимит не мешает живому человеку."""
    await make_user()
    resp = await client.post(
        "/api/auth/login",
        json={"login": "user1", "password": "secret-pass"},
    )
    assert resp.status_code == 200
    assert resp.json()["ok"] is True


async def test_internal_api_is_not_rate_limited(client, small_limiter):
    """Внутренний API (loopback + общий токен) лимитом НЕ ограничен.

    Его зовёт портал: ограничивать его — значит ограничить сам портал, у
    которого один IP на весь исходящий трафик.
    """
    for _ in range(5):
        resp = await client.post(
            "/internal/auth/login",
            json={"login": "нет-такого", "password": "secret-pass"},
            headers={"X-ESA-Internal-Token": "test-internal-token"},
        )
        assert resp.status_code == 401  # не 429: лимита тут нет
