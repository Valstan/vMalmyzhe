"""Ход входа по логину и паролю — ОДНО место на сервис (промт КАРМАНА #1295).

Причина. Правило входа («нашёл по логину → проверил пароль → проверил
активность → записал время последнего входа») было написано ДВАЖДЫ, копией
друг друга: в ``app/routes/auth.py`` (публичный ``/api/auth/login``) и в
``app/routes/internal.py`` (внутренний ``/internal/auth/login``, которым
пользуется портал). Копия копия, поле в поле — а правка в одной не доезжала
до другой.

Промт КАРМАНА #544 свёл в одно место МОДЕЛИ тела запроса (это проверяет
``tests/test_login_rule.py``), но сам ход входа остался продублирован. Теперь
ход живёт в ``app/accounts.py::login_user``, а маршруты решают только
транспорт (как отказать и что положить в ответ).

Проверяем на настоящей БД (SQLite в тестах), а не на моках.
"""

from __future__ import annotations

from app.accounts import login_user
from app.models import RadarUser


async def test_correct_password_returns_the_account(session, make_user):
    """Верный пароль — аккаунт возвращается, время входа записывается."""
    user = await make_user(login="ivan", password="длинный-пароль")

    found = await login_user(session, "ivan", "длинный-пароль")

    assert found is not None
    assert found.id == user.id
    assert found.last_login_at is not None


async def test_login_is_case_insensitive_by_normalised_login(session, make_user):
    """Логин ищется по правилу lower(login) — как уникальный индекс БД."""
    await make_user(login="ivan", password="длинный-пароль")

    found = await login_user(session, "IVAN", "длинный-пароль")

    assert found is not None
    assert found.login == "ivan"


async def test_wrong_password_is_a_clean_refusal(session, make_user):
    """Неверный пароль — «входа нет», а не исключение."""
    await make_user(login="ivan", password="длинный-пароль")

    assert await login_user(session, "ivan", "неверный-пароль") is None


async def test_unknown_login_is_a_clean_refusal(session):
    """Несуществующий логин — «входа нет» (и без 500 на ``None``)."""
    assert await login_user(session, "нет-такого", "любой-пароль") is None


async def test_inactive_account_cannot_log_in(session, make_user):
    """Отключённый аккаунт не входит — это решение оператора."""
    await make_user(login="ivan", password="длинный-пароль", is_active=False)

    assert await login_user(session, "ivan", "длинный-пароль") is None


async def test_social_account_without_password_cannot_log_in(session):
    """Соц-аккаунт (пароля нет) паролем не входит.

    Проверка пароля выполняется ВСЕГДА (фиктивный хэш ровняет стоимость
    ответа), а результат — всегда False: пароля нет, значит и совпадения быть
    не может (промт КАРМАНА #526).
    """
    session.add(
        RadarUser(
            login="vkuser",
            password_hash=None,
            role="radar",
            is_active=True,
        )
    )
    await session.commit()

    assert await login_user(session, "vkuser", "любой-пароль") is None


async def test_failed_attempt_does_not_touch_last_login_at(session, make_user):
    """Неудачная попытка — не вход: время последнего входа не меняется."""
    user = await make_user(login="ivan", password="длинный-пароль")
    assert user.last_login_at is None

    assert await login_user(session, "ivan", "неверный-пароль") is None

    await session.refresh(user)
    assert user.last_login_at is None
