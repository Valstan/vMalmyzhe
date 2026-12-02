"""Гонка регистрации: уникальный индекс не должен отдавать 500 (промт КАРМАНА #554).

Причина. ``register_user`` проверяет занятость логина и адреса ДО записи, а
запись идёт на уникальный индекс (``uq_radar_users_login_lower`` /
``uq_radar_users_email_lower``). Проверка и запись — две разные операции, и
между ними есть окно: два одновременных запроса регистрации с одним логином
оба проходят проверку «свободно», и второй падает на индексе.

Исключение ``IntegrityError`` никто не ловил: ``register_user`` поднимал его
наружу, а маршрут ловит только ``AccountError``. То есть гонка давала **500**
(«сервер сломался») вместо внятного **409 «логин занят»** — и портал, читающий
машинный код причины, показывал человеку «система недоступна» вместо «такой
логин уже занят».

Как воспроизвести гонку детерминированно. Окно между проверкой и записью
создаётся подменой проверки занятости: первый вызов «видит» логин свободным
(как в гонке), а настоящий ряд в базе уже есть. Второй вызов — настоящий, он
и должен увидеть, что логин занят.
"""

from __future__ import annotations

import pytest

from app import accounts
from app.accounts import EmailTaken, LoginTaken, register_user


async def test_race_on_login_gives_login_taken_not_500(session, make_user, monkeypatch):
    """Параллельная регистрация того же логина — отказ «логин занят», не 500."""
    await make_user(login="ivan")

    original = accounts.find_user_by_login
    calls = {"n": 0}

    async def _racy_lookup(s, login):
        # Первый вызов — «окно гонки»: проверка занятости прошла, а ряд уже
        # занят параллельным запросом. Второй — настоящий, по нему и решаем.
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await original(s, login)

    monkeypatch.setattr(accounts, "find_user_by_login", _racy_lookup)

    with pytest.raises(LoginTaken):
        await register_user(session, login="ivan", password="secret-pass")


async def test_race_on_email_gives_email_taken_not_500(session, make_user, monkeypatch):
    """То же для адреса: занятый адрес — 409 «адрес занят», не 500."""
    await make_user(login="petr", email="petr@example.com")

    original = accounts.find_user_by_email
    calls = {"n": 0}

    async def _racy_lookup(s, email, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await original(s, email, **kwargs)

    monkeypatch.setattr(accounts, "find_user_by_email", _racy_lookup)

    with pytest.raises(EmailTaken):
        await register_user(
            session, login="petr2", password="secret-pass", email="petr@example.com"
        )


async def test_ordinary_taken_login_still_gives_login_taken(session, make_user):
    """Обычная проверка занятости не изменилась: тот же отказ, тот же код."""
    await make_user(login="ivan")
    with pytest.raises(LoginTaken):
        await register_user(session, login="ivan", password="secret-pass")


async def test_route_answers_409_on_taken_login(client, make_user):
    """Публичный маршрут регистрации отдаёт 409 с машинным кодом причины."""
    await make_user(login="ivan")
    resp = await client.post(
        "/api/auth/register",
        json={"login": "ivan", "password": "secret-pass"},
    )
    assert resp.status_code == 409
    assert resp.json()["code"] == "login_taken"
