"""Привязка ВК-идентичности к аккаунту ЕСА: чужая привязка не переписывается.

Причина (промт КАРМАНА #1031). ``find_or_create_user`` искал аккаунт по адресу
и, если адрес был подтверждён и активен, **переписывал** его ``vk_user_id`` на
идентификатор, пришедший от ВК. Проверки «а не привязан ли этот аккаунт уже к
другому ВК-идентификатору» не было.

Что это значило на живом входе. Аккаунт, заведённый и привязанный к ВК-идентификатору
111, можно было перепривязать к идентификатору 222 — просто войдя через ВК с тем
же адресом. Аккаунт (с его ролью, сессиями и привязанными каналами) уходил
человеку, который владел ВК-аккаунтом с этим адресом, а прежний владелец ВК
терял свой аккаунт: при следующем входе он получал уже другой ряд. То есть
вход по ВК с занятым адресом ПЕРЕПИСЫВАЛ чужую привязку — и переписывал её
туда-сюда: «кто последним вошёл, тот и хозяин».

Правило (ADR-0002 §2, анти-захват). Привязать соц-личность к существующему
аккаунту можно только через подтверждённый адрес — и только если этот аккаунт
ещё ни к какой ВК-идентичности не привязан. Аккаунт, уже привязанный к ДРУГОЙ
ВК-идентичности, не перепривязывается: вход проходит (как и в соседней ветке
«адрес занят рядом» — новый аккаунт без адреса), а след — в журнал.
"""

from __future__ import annotations

from app.oidc.vk_upstream import find_or_create_user


async def test_vk_login_does_not_rebind_account_of_another_vk_identity(session, make_user):
    """Аккаунт, привязанный к одному ВК, не перепривязывается к другому.

    Вход по ВК с адресом, который уже занят чужим аккаунтом, не должен
    отдавать этот аккаунт другому ВК-идентификатору: прежний владелец терял
    и аккаунт, и его роль (то есть мог получить чужой аккаунт целиком).
    """
    owner = await make_user(login="pervyy", email="obshiy@example.com", email_verified=True)
    owner.vk_user_id = 111
    await session.commit()

    user = await find_or_create_user(session, {"user_id": 222, "email": "obshiy@example.com"})

    # Привязка прежнего владельца на месте.
    assert owner.vk_user_id == 111
    # Новый ВК-идентификатор получил свой ряд, а не чужой аккаунт.
    assert user.id != owner.id
    assert user.vk_user_id == 222
    # Адрес остался у прежнего ряда (он уникален по lower(email)).
    assert user.email is None


async def test_vk_login_does_not_steal_the_role_of_another_account(session, make_user):
    """Перепривязка не отдавала бы и роль: аккаунт остаётся у прежнего хозяина."""
    owner = await make_user(
        login="owner",
        email="vladelets@example.com",
        email_verified=True,
        role="owner",
    )
    owner.vk_user_id = 333
    await session.commit()

    user = await find_or_create_user(session, {"user_id": 444, "email": "vladelets@example.com"})

    assert owner.vk_user_id == 333
    assert owner.role == "owner"
    assert user.role != "owner"


async def test_vk_login_links_account_that_has_no_vk_identity(session, make_user):
    """Свободный аккаунт по-прежнему привязывается (функция не убыла)."""
    existing = await make_user(login="pervyy", email="svyazat@example.com", email_verified=True)

    user = await find_or_create_user(
        session, {"user_id": 555, "email": "svyazat@example.com", "first_name": "Иван"}
    )

    assert user.id == existing.id
    assert user.vk_user_id == 555
    assert user.email == "svyazat@example.com"


async def test_vk_login_keeps_own_account_after_another_identity_came(session, make_user):
    """Прежний владелец после чужой попытки входит в СВОЙ аккаунт.

    Регресс на «переписали привязку туда-сюда»: даже если рядом был вход с
    тем же адресом, аккаунт прежнего ВК-идентификатора остаётся его.
    """
    owner = await make_user(login="pervyy", email="obshiy@example.com", email_verified=True)
    owner.vk_user_id = 111
    await session.commit()

    await find_or_create_user(session, {"user_id": 222, "email": "obshiy@example.com"})

    again = await find_or_create_user(session, {"user_id": 111, "email": "obshiy@example.com"})

    assert again.id == owner.id
    assert again.vk_user_id == 111
