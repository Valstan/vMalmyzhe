"""Уникальность адреса — ОДНО правило на все пути записи (промт КАРМАНА #446).

Причина. Адрес уникален в БД по ``lower(email)`` (``uq_radar_users_email_lower``
в ``app/models.py``), и это правило было написано в трёх местах — а применено
в одном:

* дозаполнение адреса при ВК-входе (``_backfill_email``) — проверяло занятость
  перед записью;
* регистрация (``register_user``) — не проверяло;
* создание аккаунта при ВК-входе (``find_or_create_user``) — не проверяло.

Оба пропущенных пути упирались в уникальный индекс, то есть отдавали **500**
(IntegrityError) вместо внятного отказа: регистрация падала, и ВК-вход падал.

Теперь проверка живёт в одном месте (``app/accounts.py``,
``find_user_by_email``), и её зовут все, кто пишет адрес в ``radar_users``.
"""

from __future__ import annotations

import pytest

from app.oidc.vk_upstream import find_or_create_user

INTERNAL_HEADERS = {"X-ESA-Internal-Token": "test-internal-token"}


# ---------------------------------------------------------------------------
# Регистрация: занятый адрес — внятный отказ, а не 500
# ---------------------------------------------------------------------------


async def test_internal_register_duplicate_email_is_409(client, make_user):
    """Занятый адрес — 409 с кодом причины (внутренний путь регистрации)."""
    await make_user(login="pervyy", email="zanyat@example.com")

    resp = await client.post(
        "/internal/auth/register",
        json={
            "login": "vtoroy",
            "password": "длинный-пароль",
            "email": "zanyat@example.com",
        },
        headers=INTERNAL_HEADERS,
    )

    assert resp.status_code == 409
    body = resp.json()
    assert body["code"] == "email_taken"
    assert body["detail"] == "Электронная почта уже занята"


async def test_public_register_duplicate_email_is_409(client, make_user):
    """Тот же отказ на публичном пути (правило — одно на оба пути)."""
    await make_user(login="pervyy", email="zanyat@example.com")

    resp = await client.post(
        "/api/auth/register",
        json={
            "login": "vtoroy",
            "password": "длинный-пароль",
            "email": "zanyat@example.com",
        },
    )

    assert resp.status_code == 409
    assert resp.json()["code"] == "email_taken"


async def test_duplicate_email_is_case_insensitive(client, make_user):
    """Регистр адреса не важен: уникальный индекс — по lower(email)."""
    await make_user(login="pervyy", email="zanyat@example.com")

    resp = await client.post(
        "/internal/auth/register",
        json={
            "login": "vtoroy",
            "password": "длинный-пароль",
            "email": "ZANYAT@Example.com",
        },
        headers=INTERNAL_HEADERS,
    )

    assert resp.status_code == 409
    assert resp.json()["code"] == "email_taken"


async def test_register_with_free_email_still_works(client):
    """Свободный адрес по-прежнему принимается (фикс не сужает регистрацию)."""
    resp = await client.post(
        "/internal/auth/register",
        json={
            "login": "novichok",
            "password": "длинный-пароль",
            "email": "svobodny@example.com",
        },
        headers=INTERNAL_HEADERS,
    )

    assert resp.status_code == 200
    assert resp.json()["user"]["email"] == "svobodny@example.com"


# ---------------------------------------------------------------------------
# ВК-вход: аккаунт заводим, чужой адрес не занимаем
# ---------------------------------------------------------------------------


async def test_vk_login_creates_account_without_taken_email(session, make_user):
    """Адрес занят рядом, который связать нельзя → аккаунт без адреса.

    Раньше такая запись падала на уникальном индексе — то есть **500 на
    входе**. Теперь вход проходит, адрес не занимается, след — в журнале.
    """
    await make_user(login="pervyy", email="zanyat@example.com", email_verified=False)

    user = await find_or_create_user(
        session,
        {"user_id": 777, "email": "zanyat@example.com", "first_name": "Иван"},
    )

    assert user.id is not None
    assert user.vk_user_id == 777
    assert user.email is None


async def test_vk_login_links_verified_email(session, make_user):
    """Подтверждённый и активный ряд по адресу — по-прежнему связывается."""
    existing = await make_user(
        login="pervyy", email="svyazat@example.com", email_verified=True
    )

    user = await find_or_create_user(
        session,
        {"user_id": 778, "email": "svyazat@example.com", "first_name": "Иван"},
    )

    assert user.id == existing.id
    assert user.vk_user_id == 778
    assert user.email == "svyazat@example.com"


async def test_vk_login_creates_account_with_free_email(session):
    """Свободный адрес — новый аккаунт заводится с ним (путь не сломан)."""
    user = await find_or_create_user(
        session, {"user_id": 779, "email": "novyy@example.com", "first_name": "Иван"}
    )

    assert user.vk_user_id == 779
    assert user.email == "novyy@example.com"
    assert user.email_verified is True


async def test_vk_login_backfills_email_into_free_account(session, make_user):
    """Дозаполнение адреса у аккаунта без адреса — работает как прежде.

    Аккаунт сначала заведён ВК-входом (без адреса), потом ВК прислал адрес —
    и он дозаполнился. Проверяем, что правка адреса не сломала этот путь.
    """
    row = await make_user(login="pervyy", email=None, email_verified=False)
    row.vk_user_id = 780
    await session.commit()

    user = await find_or_create_user(
        session, {"user_id": 780, "email": "dopolneniye@example.com"}
    )

    # Тот же аккаунт (найден по vk_user_id) — адрес дозаполнен.
    assert user.id == row.id
    assert user.email == "dopolneniye@example.com"
    assert user.email_verified is True


async def test_vk_login_does_not_take_email_of_another_account(session, make_user):
    """Дозаполнение не занимает адрес чужого ряда (правило — одно место).

    Аккаунт найден по vk_user_id, а адрес уже занят другим рядом: адрес
    дозаполняться не должен, а вход — проходить.
    """
    row = await make_user(login="pervyy", email=None, email_verified=False)
    row.vk_user_id = 782
    await session.commit()
    await make_user(login="drugoy", email="zanyat@example.com", email_verified=True)

    user = await find_or_create_user(session, {"user_id": 782, "email": "zanyat@example.com"})

    assert user.id == row.id
    assert user.email is None


@pytest.mark.parametrize("email", [None, "", "   "])
async def test_vk_login_without_email_works(session, email):
    """ВК не прислал адрес — аккаунт всё равно заводится (как прежде)."""
    user = await find_or_create_user(session, {"user_id": 781, "email": email})

    assert user.vk_user_id == 781
    assert user.email is None
