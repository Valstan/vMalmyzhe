"""Правило уникальности логина — ОДНО на сервис (промт КАРМАНА #467).

Причина. Уникальный индекс логина в БД — ``uq_radar_users_login_lower``, то есть
по ``lower(login)`` (``app/models.py``). А поиск аккаунта сверял логин ТОЧНО:
``where RadarUser.login == normalized`` (``find_user_by_login``), где
``normalized`` — уже приведённый к нижнему регистру.

Два следствия расхождения правил:

1. **Строка, приехавшая из старой базы с не-lowercase логином, не находилась
   вообще.** Данные переезжали из Сарафана дампом (``--data-only``), и логины
   там оставались как есть — регистр не менялся. Такая строка не проходила ни
   вход, ни проверку занятости.

2. **Регистрация логина, отличающегося от существующего только регистром,
   падала на уникальном индексе** — ``IntegrityError`` → 500 вместо внятного
   отказа «логин занят».

Тот же класс, что был закрыт для адреса в промте КАРМАНА #446
(``find_user_by_email`` → ``func.lower(...)``): правило уникальности должно
быть написано и **применено** одно.

Проверяем на настоящей БД (SQLite в тестах, тот же индекс), а не на моках.
"""

from __future__ import annotations

import pytest

from app.accounts import (
    LoginTaken,
    find_user_by_login,
    normalize_login,
    register_user,
)
from app.models import RadarUser


async def test_login_is_found_regardless_of_stored_case(session):
    """Аккаунт с не-lowercase логином (строка из старой бады) находится.

    Раньше поиск сверял ``login == normalized`` (то есть сравнивал уже
    приведённый к нижнему регистру логин с сырым значением в БД) — и такая
    строка не находилась НИКОГДА: ни вход, ни проверка занятости её не видели.
    """
    session.add(
        RadarUser(
            login="Ivan",  # так в старой базе Сарафана
            password_hash=None,
            role="radar",
            is_active=True,
        )
    )
    await session.commit()

    for probe in ("ivan", "Ivan", "IVAN"):
        found = await find_user_by_login(session, probe)
        assert found is not None, f"логин {probe!r} не найден"
        assert found.login == "Ivan"


async def test_registration_of_case_variant_is_a_clean_refusal(session):
    """Логин, отличающийся от существующего только регистром, — отказ, а не 500.

    Проверка занятости обязана видеть ту же строку, что и уникальный индекс,
    иначе запись упирается в индекс БД → ``IntegrityError`` → 500.
    """
    session.add(
        RadarUser(
            login="Ivan",
            password_hash=None,
            role="radar",
            is_active=True,
        )
    )
    await session.commit()

    with pytest.raises(LoginTaken):
        await register_user(session, login="ivan", password="длинный-пароль")


async def test_registration_of_exact_login_is_still_refused(session):
    """Тот же логин в том же регистре — отказ, как и прежде."""
    session.add(
        RadarUser(
            login="ivan",
            password_hash=None,
            role="radar",
            is_active=True,
        )
    )
    await session.commit()

    with pytest.raises(LoginTaken):
        await register_user(session, login="ivan", password="длинный-пароль")


async def test_free_login_is_registered_normally(session):
    """Свободный логин заводится как прежде (фикс не сужает регистрацию)."""
    user = await register_user(session, login="Novichok", password="длинный-пароль")

    assert user.id is not None
    assert user.login == normalize_login("Novichok") == "novichok"

    found = await find_user_by_login(session, "novichok")
    assert found is not None
    assert found.id == user.id
