"""Сессия ЕСА: разбор куки → пользователь в ``request.state``.

В Сарафане эту работу делал ``AuthGateMiddleware`` (он же решал, что пускать
без входа, а что нет). В ЕСА гейт нужен только один — «кто вошёл»: сам
сервис и есть точка входа, а доступ к OIDC-эндпоинтам и страницам решает его
собственная логика (см. ``app/routes/oidc.py``).

Правила разбора — те же, что в Сарафане:
- токен проверяется по подписи и сроку;
- ``pf`` (фрагмент хэша пароля) сверяется с актуальным: смена пароля гасит
  все выданные сессии;
- ``iat`` кладётся в ``request.state.session_iat`` — из него берётся
  ``auth_time`` для ID-токена. Cookie без ``iat`` → ``None``, и ``auth_time``
  не заявляется вовсе.
"""

from __future__ import annotations

import logging
from typing import Optional

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from .auth import session_cookie_name, session_fragment, verify_session_token

logger = logging.getLogger(__name__)


def _int_or_none(raw) -> Optional[int]:
    """Целое из значения или ``None`` — «не число» значит «не знаем».

    Причина (промт КАРМАНА #725). Правило разбора одно на оба поля токена:
    ``uid`` читался с защитой (``try/except``), а ``iat`` — нет, и нечисловой
    ``iat`` бросал ``ValueError`` ПРЯМО В МИДДЛВАРЕ. То есть 500 на КАЖДЫЙ
    запрос этого человека — включая страницу входа, — то есть он не мог войти
    вообще. ``iat`` — поле payload'а сессионного токена, а не число, которое
    мы вычислили: формат поля менялся (старые cookie без ``iat`` — штатная
    история), и «не знаем» должно означать «время входа не заявляем», а не
    «сервис упал».
    """
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


async def _load_user(uid: int):
    """Пользователь по id (None — если нет или отключён).

    Возвращается сам ORM-объект: он уже загружен и «отсоединён» (сессия с
    ``expire_on_commit=False`` не выбрасывает значения), поэтому маршруты
    могут читать ``user.id``/``user.sub``/``user.role`` как в Сарафане.
    """
    from sqlalchemy import select

    from .db import session_scope
    from .models import RadarUser

    async with session_scope() as session:
        return (
            await session.execute(select(RadarUser).where(RadarUser.id == uid))
        ).scalar_one_or_none()


class SessionMiddleware(BaseHTTPMiddleware):
    """Кладёт в ``request.state`` пользователя сессии (или ``None``)."""

    async def dispatch(self, request: Request, call_next):
        request.state.user = None
        request.state.session_iat = None

        token = request.cookies.get(session_cookie_name())
        if token:
            payload = verify_session_token(token)
            if payload:
                uid = _int_or_none(payload.get("uid", 0)) or 0
                if uid:
                    try:
                        user = await _load_user(uid)
                    except Exception:  # noqa: BLE001 - БД недоступна → не аутентифицирован
                        logger.warning("session: user lookup failed", exc_info=True)
                        user = None
                    if user and user.is_active:
                        # Смена пароля инвалидирует старые сессии: fragment в
                        # токене ≠ актуальному. password_hash nullable (соц-аккаунты
                        # без пароля) — fragment считаем от пустой строки.
                        if payload.get("pf") == session_fragment(user):
                            request.state.user = user
                            # Время входа — из токена; мусор в поле = «не знаем»
                            # (время входа не заявляется), а не падение.
                            request.state.session_iat = _int_or_none(payload.get("iat"))

        return await call_next(request)
