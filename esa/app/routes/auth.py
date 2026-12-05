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
    login_user,
    register_user,
)
from ..auth import (
    delete_esa_cookie,
    session_cookie,
    session_cookie_attrs,
)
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

    Решение: набор атрибутов cookie описан в ОДНОМ месте (``app/auth.py``::
    ``session_cookie_attrs``), а само гашение — в одном месте
    (``app/auth.py::delete_esa_cookie``). Прежде вызов ``delete_cookie(…)`` был
    написан руками в двух файлах (здесь и в ``routes/oidc.py`` — для cookie
    состояния ВК-входа), и сканер копий этого не видел: он смотрел только на
    признак «атрибуты берутся из места» (промт КАРМАНА #1361).
    """
    delete_esa_cookie(response, session_cookie_attrs())


@router.post("/login")
async def login(request: Request, body: LoginIn, response: Response):
    """Проверить креды и выдать сессионную cookie."""
    # Лимит по IP — как на всех публичных маршрутах ЕСА (routes/_limits.py).
    # Здесь его не было (промт КАРМАНА #509), а это единственный публичный
    # маршрут, где проверяют пароль: без лимита пароль перебирали без
    # ограничения частоты.
    enforce_ip_rate(request, "auth")
    async with session_scope() as session:
        # Правило входа — ОДНО место (app/accounts.py::login_user): найти по
        # логину, проверить пароль (всегда — и на несуществующем логине, и у
        # соц-only аккаунта без пароля: стоимость ответа ровняется, перебор по
        # таймингу невозможен), проверить активность, записать время последнего
        # входа. Прежде тот же ход был написан здесь копией, а в
        # app/routes/internal.py — второй копией (промт КАРМАНА #1295).
        user = await login_user(session, body.login, body.password)
        if user is None:
            raise HTTPException(status_code=401, detail="Неверный логин или пароль")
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
