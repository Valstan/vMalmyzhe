"""Брендинг страницы единого входа (вход.вмалмыже.рф).

Страница входа понимает, ОТКУДА пришёл посетитель, и показывает
«Войти в <Сервис>» со значком и акцентным цветом сервиса:

- OIDC-редирект (``next=/oidc/authorize?...client_id=X``) → брендинг
  клиента из БД (``oauth_clients.branding``; NULL → name);
- заход с сервисного поддомена самой СЕТКИ (радар.вмалмыже.рф) → Радар;
- иначе — нейтральный «Сервисы Малмыжа».

Брендинг — чисто косметика: никакие права/скоупы от него не зависят,
поэтому обработка максимально fail-open (не распознали → дефолт).
"""

from __future__ import annotations

import logging
from typing import Optional
from urllib.parse import parse_qs, urlsplit

from ..hostnames import ascii_host

logger = logging.getLogger(__name__)

# Дефолт: нейтральный вход экосистемы.
DEFAULT_BRAND = {
    "title": "Сервисы Малмыжа",
    "icon": "🌿",
    "accent": "#0d6efd",
    "sub": "Один аккаунт — все сервисы района",
}

# Заход напрямую с сервисных поддоменов СЕТКИ (punycode host → брендинг).
HOST_BRANDS = {
    # радар.вмалмыже.рф
    "xn--80aal0cd.xn--80adkdyec4j.xn--p1ai": {
        "title": "Радар",
        "icon": "📡",
        "accent": "#0d6efd",
        "sub": "Ваша лента событий района",
    },
}


def _client_id_from_next(next_url: Optional[str]) -> Optional[str]:
    """Достать client_id из next=/oidc/authorize?...client_id=X (иначе None)."""
    if not next_url:
        return None
    try:
        parts = urlsplit(next_url)
        # Только свой относительный OIDC-путь — чужие/абсолютные url не разбираем.
        if parts.scheme or parts.netloc or parts.path != "/oidc/authorize":
            return None
        values = parse_qs(parts.query).get("client_id") or []
        return values[0] if values else None
    except (ValueError, TypeError):
        return None


async def resolve_brand(next_url: Optional[str], host: Optional[str]) -> dict:
    """Брендинг страницы входа: OIDC-клиент → поддомен → дефолт."""
    client_id = _client_id_from_next(next_url)
    if client_id:
        try:
            from sqlalchemy import select

            from ..db import session_scope
            from ..models import OAuthClient

            async with session_scope() as session:
                client = (
                    await session.execute(
                        select(OAuthClient).where(
                            OAuthClient.client_id == client_id,
                            OAuthClient.is_active.is_(True),
                        )
                    )
                ).scalar_one_or_none()
            if client is not None:
                brand = dict(DEFAULT_BRAND)
                brand["title"] = client.name
                brand.update(client.branding or {})
                return brand
        except Exception as e:  # noqa: BLE001 - косметика, не роняем логин
            logger.warning("login branding lookup failed for %r: %s", client_id, e)

    # Единый вход: пришли на центральную страницу входа с абсолютным next
    # (next=https://радар.вмалмыже.рф/...) — брендинг по хосту РОДНОГО
    # сервиса, а не по хосту страницы входа.
    #
    # Хост приводится к ASCII (punycode) — карта брендов записана в punycode,
    # а кириллический URL даёт hostname с кириллицей (промт КАРМАНА #422).
    if next_url and next_url.startswith(("http://", "https://")):
        try:
            next_host = ascii_host(urlsplit(next_url).hostname or "")
            next_brand = HOST_BRANDS.get(next_host)
            if next_brand:
                return {**DEFAULT_BRAND, **next_brand}
        except (ValueError, TypeError):
            pass

    host_brand = HOST_BRANDS.get(ascii_host(host or ""))
    if host_brand:
        return {**DEFAULT_BRAND, **host_brand}
    return dict(DEFAULT_BRAND)
