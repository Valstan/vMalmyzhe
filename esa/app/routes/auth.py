"""Публичный auth-API ЕСА: вход, выход, «кто я», регистрация.

Сессия — stateless signed-cookie (``app/auth.py``), разбор куки — middleware
``app/session.py``. Здесь только выдача/гашение cookie и регистрация
аккаунтов.

Отличие от Сарафана: правило инвайта новое (см. ``app/accounts.py``) — если
``ESA_INVITE_CODE`` не задан, регистрация открыта; старый ``RADAR_INVITE_CODE``
больше не используется.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request, Response

from ..accounts import (
    AccountError,
    LoginIn,
    RegisterIn,
    find_user_by_login,
    register_user,
)
from ..auth import (
    session_cookie,
    session_cookie_attrs,
    verify_login_password,
)
from ..clock import utcnow
from ..db import session_scope
from ._errors import account_error_response
from ._limits import enforce_ip_rate

logger = logging.getLogger(__name__)
router = APIRouter()

# Правило «что считается логином и паролем» — в ``app/accounts.py`` (одно
# место на сервис). Здесь оно больше не дублируется: прежние копии моделей
# жили в этом файле и в ``routes/internal.py``, и правка в одной не доезжала
# в другую (промт КАРМАНА #544).


def set_session_cookie(response: Response, user) -> None:
    """Выдать сессионную куку ЕСА.

    Описание куки — одно место (app/auth.py::session_cookie): те же атрибуты
    отдаются порталу во внутреннем API, и портал ставит куку ровно так же
    (промт КАРМАНА #526).
    """
    cookie = session_cookie(user)
    response.set_cookie(
        cookie["name"],
        cookie["value"],
        max_age=cookie["max_age"],
        httponly=cookie["http_only"],
        samesite=cookie["same_site"],
        # На проде cookie ходит только по HTTPS; локальный dev (http) выключает env'ом.
        secure=cookie["secure"],
        domain=cookie["domain"],
        path=cookie["path"],
    )


def delete_session_cookie(response: Response) -> None:
    """Погасить сессионную куку — ТЕМ ЖЕ набором атрибутов, которым ставили.

    Причина (промт КАРМАНА #1218, второй проход). Прежде здесь стояло
    ``response.delete_cookie(session_cookie_name(), domain=cookie_domain())``:
    имя и домен брались по-своему, а остальные атрибуты — дефолты
    ``Response.delete_cookie``, где ``secure=False``. То есть удаление шло
    cookie БЕЗ флага ``Secure``, а сессионная кука ставится С ним
    (``get_session_cookie_secure()`` — по умолчанию «да»).

    Что из этого следует (RFC 6265bis §5.6, модель хранения — правило
    «Leave Secure Cookies Alone», ровно то, что портал закрыл в промте
    КАРМАНА #1134 для транзакционной cookie): браузер ИГНОРИРУЕТ cookie без
    ``Secure``, если в хранилище уже есть secure-cookie с тем же именем,
    доменом и путём. То есть удаление НЕ удаляло: «Выйти» отвечал 302 и
    оставлял живую сессию — а кука зонная (``.вмалмыже.рф``), то есть выход
    не работал по всей зоне.

    Решение: атрибуты куки описаны в ОДНОМ месте (``app/auth.py``::
    ``session_cookie_attrs``) — и установка, и гашение берут их оттуда.
    """
    attrs = session_cookie_attrs()
    response.delete_cookie(
        attrs["name"],
        path=attrs["path"],
        domain=attrs["domain"],
        secure=attrs["secure"],
        httponly=attrs["http_only"],
        samesite=attrs["same_site"],
    )


@router.post("/login")
async def login(request: Request, body: LoginIn, response: Response):
    """Проверить креды и выдать сессионную cookie."""
    # Лимит по IP — как на всех публичных маршрутах ЕСА (routes/_limits.py).
    # Здесь его не было (промт КАРМАНА #509), а это единственный публичный
    # маршрут, где проверяют пароль: без лимита пароль перебирали без
    # ограничения частоты.
    enforce_ip_rate(request, "auth")
    async with session_scope() as session:
        user = await find_user_by_login(session, body.login)
        # Проверка пароля выполняется ВСЕГДА — и на несуществующем юзере, и у
        # соц-only аккаунта без пароля (фиктивный хэш не храним — просто ровняем
        # стоимость ответа, не выдавая enumeration по таймингу scrypt).
        # Раньше здесь было короткое замыкание `bool(user) and verify_password(...)`:
        # ответ на несуществующий логин приходил за ~0.002 мс против ~50 мс, и по
        # времени логини перебирались (промт КАРМАНА #422).
        ok = verify_login_password(body.password, user)
        # ``user is None`` — несуществующий логин. Проверка явная, а не «повезло»,
        # что короткое замыкание `not ok` не дошло до ``user.is_active``: при
        # «успешной» проверке по фиктивному хэшу обращение к None поднимало
        # AttributeError → 500 вместо 401 (промт КАРМАНА #526).
        if not ok or user is None or not user.is_active:
            raise HTTPException(status_code=401, detail="Неверный логин или пароль")
        user.last_login_at = utcnow()
        await session.commit()
        set_session_cookie(response, user)
        return {"ok": True, "role": user.role, "login": user.login}


@router.post("/logout")
async def logout(response: Response):
    """Погасить сессию (удалить cookie; токен stateless — сам истечёт)."""
    delete_session_cookie(response)
    return {"ok": True}


@router.get("/me")
async def me(request: Request):
    """Текущий пользователь (middleware уже положил его в request.state)."""
    user = getattr(request.state, "user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return user.to_dict()


@router.post("/register")
async def register(request: Request, body: RegisterIn, response: Response):
    """Регистрация аккаунта ЕСА (инвайт-код — если задан ``ESA_INVITE_CODE``)."""
    # Тот же лимит, что и на входе: инвайт-код тоже перебирают, и сравнение
    # compare_digest — единственная защита, а не частота (промт КАРМАНА #509).
    enforce_ip_rate(request, "auth")
    try:
        # Проверку инвайт-кода делает register_user (app/accounts.py) — правило
        # одно на оба пути регистрации (публичный и внутренний). Дублировать
        # его здесь было значило проверять код дважды: правило могло бы разойтись
        # (например, публичный путь — счётчик попыток, внутренний — нет).
        async with session_scope() as session:
            user = await register_user(
                session,
                login=body.login,
                password=body.password,
                email=body.email,
                invite_code=body.invite_code,
            )
            set_session_cookie(response, user)
    except AccountError as e:
        # Ответ с машинным кодом причины (тот же формат, что и во внутреннем
        # API — одно место на оба пути регистрации, см. _errors.py).
        return account_error_response(e)
    return {"ok": True, "role": user.role, "login": user.login}


__all__ = [
    "LoginIn",
    "RegisterIn",
    "delete_session_cookie",
    "router",
    "set_session_cookie",
]
