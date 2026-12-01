"""Лимит запросов по IP — ОДНО правило на все публичные маршруты ЕСА.

Зачем отдельный модуль (промт КАРМАНА #509). Счётчики живут в
``app/rate_limit.py``, а превращение «лимит исчерпан» в HTTP-ответ (429 +
``Retry-After``) — это транспортная часть того же правила. Правило было
написано копией в ``routes/oidc.py`` и применялось ТОЛЬКО к OIDC-маршрутам:
у ``POST /api/auth/login`` и ``POST /api/auth/register`` — единственных
публичных маршрутах, где проверяют пароль, — лимита не было вовсе.

Почему это была дыра, а не «мелочь». Эти два маршрута — живая публичная
страница входа ЕСА (``esa/app/templates/login.html`` шлёт в них форму), а
nginx отдаёт наружу весь vhost, кроме ``/internal/`` (см.
``deploy/nginx/esa-tls.conf``). То есть:

* пароль можно было перебирать без ограничения частоты (каждая проверка —
  scrypt, то есть медленно, но безлимитно);
* инвайт-код регистрации — то же самое: он сравнивается ``compare_digest``,
  и единственной защитой от перебора был лимит, которого тут не было.

Все остальные публичные маршруты (authorize, token, logout, vk-login,
vk-callback) лимит имели — и по той же причине: MUST §5.3 контракта единого
входа. Теперь правило одно и применяется ко всем.

Внутренний API (``/internal/*``) лимитом НЕ ограничен намеренно: он живёт
только между порталом и сервисом на одном боксе, и ограничивать его значило
бы ограничить сам портал.
"""

from __future__ import annotations

from fastapi import HTTPException, Request

from ..rate_limit import get_limiter


def enforce_ip_rate(request: Request, bucket: str) -> None:
    """Fixed-window лимит по IP (в процессе — см. app/rate_limit.py).

    :param request запрос (адрес клиента берётся из ``request.client.host``)
    :param bucket окно счётчика: authorize/token/login/...
    :raises HTTPException: 429 с ``Retry-After``, если лимит исчерпан
    """
    ip = request.client.host if request.client else "unknown"
    allowed, retry_after = get_limiter().check(bucket, ip)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many requests",
            headers={"Retry-After": str(retry_after)},
        )
