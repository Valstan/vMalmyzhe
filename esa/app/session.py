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

Правило «токен → пользователь» — ОДНО место на сервис
(:func:`resolve_session`): им пользуются и миддлваре, и внутренний API
``/internal/auth/me`` (``app/routes/internal.py``).
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Optional

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from .auth import session_cookie_name, session_fragment, verify_session_token

if TYPE_CHECKING:  # pragma: no cover - только для подсказок типов
    from .models import RadarUser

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


async def _load_user(uid: int) -> Optional[RadarUser]:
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


async def resolve_session(token: Optional[str]) -> tuple[Optional[RadarUser], Optional[int]]:
    """Сессионный токен → (пользователь, время входа).

    ОДНО правило на сервис (промт КАРМАНА #1160). Правило «токен → кто вошёл»
    было написано ДВАЖДЫ: здесь (миддлваре) и в ``app/routes/internal.py``
    (``/internal/auth/me``) — копия копия. Разойтись они могли только в одну
    сторону: одна из копий забыла бы про сверку фрагмента хэша пароля — и
    смена пароля перестала бы гасить старые сессии (а на странице входа ЕСА
    человек остался бы «узнанным»). То же, что уже сделано с правилом
    «фрагмент считается одинаково» (промт КАРМАНА #526).

    Правило одно:

    * подпись и срок токена — ``verify_session_token``;
    * ``uid`` — «не число → не знаем» (не падение);
    * аккаунт есть и активен;
    * фрагмент хэша пароля совпал (``pf``) — смена пароля гасит сессии.

    ``(None, None)`` — «сессии нет»: хоть одно условие не выполнено. Второй
    элемент — время входа (``iat``): мусор в нём — «не знаем», а не «упали»
    (промт КАРМАНА #725).

    ⚠️ Сбой БД здесь НЕ глотается: он пробрасывается вызывающему. Миддлваре
    ловит его сам и считает человека неузнанным (как раньше), а внутренний
    API отвечает 500 — «сервис сломался», а не «сессии нет».
    """
    if not token:
        return None, None
    payload = verify_session_token(token)
    if not payload:
        return None, None
    uid = _int_or_none(payload.get("uid", 0)) or 0
    if not uid:
        return None, None
    user = await _load_user(uid)
    if not user or not user.is_active:
        return None, None
    # Смена пароля инвалидирует старые сессии: fragment в токене ≠ актуальному.
    # password_hash nullable (соц-аккаунты без пароля) — fragment считаем от
    # пустой строки.
    if payload.get("pf") != session_fragment(user):
        return None, None
    return user, _int_or_none(payload.get("iat"))


class SessionMiddleware(BaseHTTPMiddleware):
    """Кладёт в ``request.state`` пользователя сессии (или ``None``)."""

    async def dispatch(self, request: Request, call_next):
        request.state.user = None
        request.state.session_iat = None

        token = request.cookies.get(session_cookie_name())
        if token:
            try:
                user, iat = await resolve_session(token)
            except Exception:  # noqa: BLE001 - БД недоступна → не аутентифицирован
                logger.warning("session: user lookup failed", exc_info=True)
                user, iat = None, None
            if user is not None:
                request.state.user = user
                # Время входа — из токена; мусор в поле = «не знаем»
                # (время входа не заявляется), а не падение.
                request.state.session_iat = iat

        return await call_next(request)
