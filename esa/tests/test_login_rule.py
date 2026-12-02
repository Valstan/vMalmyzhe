"""Правило «что считается логином и паролем» — ОДНО место на сервис.

Причина (промт КАРМАНА #544). Модели тела запроса были написаны ДВАЖДЫ: в
``app/routes/auth.py`` (публичные маршруты) и в ``app/routes/internal.py``
(внутренний API) — копия копии, поле в поле. Пока это копии, правка в одной
не доезжает в другую: публичная регистрация и внутренняя могут начать
принимать разные логины и пароли — а это ровно тот расход, ради которого
``app/accounts.py`` и объявляет себя владельцем общих правил входа и
регистрации («правила одинаковы для обоих путей — иначе один и тот же человек
заводил бы себя двумя разными путями с разными правилами»).

Тест держит границу: правило живёт в ``app/accounts.py``, оба пути пользуются
им, и отвечают одинаково.
"""

from __future__ import annotations

from app import accounts
from app.routes import auth as auth_routes
from app.routes import internal as internal_routes

INTERNAL_HEADERS = {"X-ESA-Internal-Token": "test-internal-token"}


def test_public_login_uses_the_shared_rule():
    """Публичный вход берёт модель из общего места."""
    assert auth_routes.LoginIn is accounts.LoginIn


def test_public_registration_uses_the_shared_rule():
    """Публичная регистрация берёт модель из общего места."""
    assert auth_routes.RegisterIn is accounts.RegisterIn


def test_internal_login_inherits_the_shared_rule():
    """Внутренний вход наследует общее правило (поля — от него)."""
    assert issubclass(internal_routes.InternalLoginIn, accounts.LoginIn)
    assert set(internal_routes.InternalLoginIn.model_fields) == set(
        accounts.LoginIn.model_fields
    )


def test_internal_registration_inherits_the_shared_rule():
    """Внутренняя регистрация наследует общее правило (поля — от него)."""
    assert issubclass(internal_routes.InternalRegisterIn, accounts.RegisterIn)
    assert set(internal_routes.InternalRegisterIn.model_fields) == set(
        accounts.RegisterIn.model_fields
    )


async def test_both_paths_reject_the_same_registration_bodies(client):
    """Оба пути отвергают одно и то же — правило одно."""
    bodies = [
        {"login": "ab", "password": "secret-pass"},  # логин короче 3 знаков
        {"login": "user1", "password": "short"},  # пароль короче 8 знаков
        {"login": "user 1", "password": "secret-pass"},  # недопустимый символ
        {"login": "u" * 65, "password": "secret-pass"},  # логин длиннее 64
        {"login": "user1", "password": "p" * 257},  # пароль длиннее 256
    ]
    for body in bodies:
        public = await client.post("/api/auth/register", json=body)
        internal = await client.post(
            "/internal/auth/register", json=body, headers=INTERNAL_HEADERS
        )
        assert public.status_code == 422, (body, public.status_code, public.text)
        assert internal.status_code == 400, (body, internal.status_code, internal.text)


async def test_both_paths_accept_the_same_registration_body(client):
    """И принимают одно и то же (логины разные: логин уникален)."""
    public = await client.post(
        "/api/auth/register", json={"login": "okpublic", "password": "secret-pass"}
    )
    internal = await client.post(
        "/internal/auth/register",
        json={"login": "okinternal", "password": "secret-pass"},
        headers=INTERNAL_HEADERS,
    )
    assert public.status_code == 200, public.text
    assert internal.status_code == 200, internal.text


async def test_login_rule_of_the_service_is_looser_than_registration(client):
    """Правило ВХОДА мягче правила РЕГИСТРАЦИИ — и это осознанно.

    Причина (промт КАРМАНА #544). Копия правила в портале была строже
    сервиса и одинаковой для обоих режимов: логин короче трёх знаков или
    пароль короче восьми (перенесённые со Сарафана аккаунты) проходили вход
    в сервисе, но отказывались на портале. Здесь зафиксировано, что сервис
    эти данные принимает — чтобы копия правила в другом месте не появилась
    снова.
    """
    res = await client.post(
        "/api/auth/login", json={"login": "ab", "password": "short"}
    )
    # Данные приняты проверкой тела (401 — отказ по учётным данным, а не 422).
    assert res.status_code == 401, res.text
    assert res.json()["detail"] == "Неверный логин или пароль"


def test_openapi_keeps_the_published_component_names():
    """Описание API опубликовано: имена компонентов не меняем.

    Правило переехало в одно место, но публичное описание осталось прежним:
    ``InternalLoginIn``/``InternalRegisterIn`` — те же имена и те же поля.
    """
    from app.main import create_app

    schema = create_app().openapi()
    components = schema["components"]["schemas"]
    assert "InternalLoginIn" in components, sorted(components)
    assert "InternalRegisterIn" in components, sorted(components)
    assert set(components["InternalLoginIn"]["properties"]) == {"login", "password"}
    assert set(components["InternalRegisterIn"]["properties"]) == {
        "login",
        "password",
        "email",
        "invite_code",
    }
