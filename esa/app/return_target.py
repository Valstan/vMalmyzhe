"""Правило «куда ведёт возврат» — ОДНО место на сервис ЕСА.

Зачем отдельный модуль (промт КАРМАНА #554). Правило жило в
``app/oidc/vk_upstream.py`` — рядом с логикой ВК, хотя к ВК оно отношения не
имеет: им пользуются и публичная страница входа (``app/routes/pages.py``), и
возврат из ВК-входа (``app/routes/oidc.py``).

Главное — что правило отстало от портала. На портале тот же закон живёт в
``web/src/lib/redirectTarget.ts`` и с 02.09 (промт КАРМАНА #509) отбрасывает
УПРАВЛЯЮЩИЕ СИМВОЛЫ. Здесь их пропускали: гард ловил обратный слэш, но не
табуляцию и перевод строки.

Почему это не «мелочь». Разбор URL (WHATWG — в браузере, ``urlsplit`` — в
Python) ВЫБРАСЫВАЕТ ASCII-табуляцию и перевод строки ДО разбора. Значит:

    urlsplit("/\\n//evil.example")  →  netloc "evil.example"

Наш гард проверял строку ``"/\\n//evil.example"`` — «свой путь, всё в порядке»,
а браузер (и любой разбор адреса) видели ``"//evil.example"`` — протокол-
относительный адрес ЧУЖОГО дома. Ровно тот же приём, что закрыт на портале.

Плюс сам управляющий символ доезжал до заголовка ``Location`` ответа, а такой
ответ ASGI-сервер не отдаёт вовсе: публичный маршрут возврата из ВК-входа
отвечал «сломанным» ответом вместо редиректа.

Правило (одно на сервис):

- значение с управляющим символом — не адрес возврата: в дефолт;
- относительный путь — только ``/…`` и не ``//…`` (протокол-относительный);
- обратный слэш — мимо (браузер считает его разделителем наравне с прямым);
- абсолютный адрес — только на хост, который делит с нами сессионную куку.
"""

from __future__ import annotations

import re
from typing import Optional
from urllib.parse import urlsplit

from .config import get_default_landing, get_session_cookie_domain
from .hostnames import ascii_host

# Управляющие символы: их выбрасывает разбор URL (ASCII tab/LF/CR и прочие C0).
# Тот же набор, что и на портале (``web/src/lib/redirectTarget.ts``).
CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def has_control_chars(value: str) -> bool:
    """Есть ли в значении управляющий символ (его выбросит разбор адреса)."""
    return bool(CONTROL_CHARS.search(value))


def _cookie_domain_suffix() -> Optional[str]:
    """Суффикс, на который выдаётся сессионная кука (``.вмалмыже.рф`` в punycode).

    ``None`` — кука host-only (локальная разработка), межхостовых возвратов нет.
    """
    raw = (get_session_cookie_domain() or "").strip().lower()
    return raw or None


def _host_shares_session(host: str) -> bool:
    """True, если на этот хост уже распространяется наша сессионная кука.

    Граница доверия для возврата = граница действия сессии. Шире пускать нельзя
    (open-redirect), уже — бессмысленно: если кука там не действует, пользователь
    всё равно приедет неавторизованным.
    """
    suffix = _cookie_domain_suffix()
    if not suffix:
        return False
    # Кириллический хост и его punycode — одно и то же; сравниваем в ASCII.
    # Правило одно на сервис — app/hostnames.py (промт КАРМАНА #422).
    host = ascii_host(host)
    if not host:
        return False
    bare = ascii_host(suffix.lstrip("."))
    if not bare:
        return False
    return host == bare or host.endswith("." + bare)


def safe_next(next_url: Optional[str]) -> str:
    """Куда вернуть пользователя после ВК-входа.

    Пускаем два вида значений:

    1. **Относительный путь** (``/services``) — как было.
    2. **Абсолютный URL на хосте, который уже делит с нами сессионную куку**
       (``https://радар.вмалмыже.рф/``).

    Зачем второе: ВК-callback по устройству единого входа всегда приземляется
    на issuer-хост ``вход.вмалмыже.рф``, и относительный ``next`` разворачивается
    уже относительно него — пользователь, начавший на ``радар.вмалмыже.рф``,
    оставался на чужом адресе. Абсолютный возврат отправляет его ровно туда,
    откуда он пришёл; сессия при этом не теряется, потому что кука выдана на
    весь ``.вмалмыже.рф``.

    Анти-open-redirect. Список разрешённых хостов не задаётся отдельно, а
    выводится из домена сессионной куки: возврат разрешён ровно туда, где
    наша сессия и так действует. Любой чужой хост, схема кроме http/https,
    протокол-относительный ``//evil`` — отбрасываются в дефолт.

    Обратный слэш (``/\\evil``) — для браузера то же самое, что ``//evil``:
    он считает обратный слэш разделителем, и ``Location: /\\evil.example``
    уводит человека на чужой дом. Поэтому путь с обратным слэшем отбрасывается
    наравне с протокол-относительным.

    Управляющий символ — тоже (промт КАРМАНА #554): разбор адреса выбрасывает
    его ДО разбора, поэтому ``"/\\n//evil.example"`` после разбора — это
    ``"//evil.example"``, адрес чужого дома. На портале то же самое закрыто
    с 02.09 (``web/src/lib/redirectTarget.ts``, промт КАРМАНА #509); здесь
    правило отстало от портала.

    Битый адрес (``https://[bad``) — тоже дефолт, а не падение (промт КАРМАНА
    #467). ``urlsplit`` бросает ``ValueError`` на непригодном IPv6-адресе, а
    ``next`` приходит ИЗВНЕ: из query публичной страницы входа (``/?next=…``)
    и публичного входа ВК (``/auth/vk/login?next=…``). Необработанное
    исключение уводило обе публичные страницы в 500. Тот же класс, что закрыт
    в #446 для портала в адресе возврата (``service._origin``): адрес извне
    разбирается внутри ``try``.
    """
    fallback = get_default_landing()
    if not next_url:
        return fallback
    # Управляющий символ — значение непригодно ЦЕЛИКОМ: разбор адреса его
    # выбросит, а по остатку получится адрес чужого дома.
    if has_control_chars(next_url):
        return fallback
    if next_url.startswith("/") and not next_url.startswith("//") and "\\" not in next_url:
        return next_url
    if next_url.startswith("http://") or next_url.startswith("https://"):
        try:
            parts = urlsplit(next_url)
        except ValueError:
            # Адрес непригоден («Invalid IPv6 URL» и подобное) — это «не наш
            # адрес возврата», а не ошибка сервиса.
            return fallback
        if parts.scheme in ("http", "https") and _host_shares_session(parts.hostname or ""):
            return next_url
    return fallback


def absolutize_next(next_url: Optional[str], origin_host: Optional[str]) -> str:
    """Привязать относительный ``next`` к хосту, с которого начали вход.

    Вызывается на ``/auth/vk/login``: там ``Host`` — это ещё родной хост сервиса
    (радар / портал), а на callback'е его уже не узнать (он всегда issuer).

    Схему берём **https**, а не из запроса: nginx слушает 80, TLS терминируется
    на edge провайдера, поэтому ``X-Forwarded-Proto`` приезжает ``http`` и
    вернул бы пользователя на небезопасный адрес.

    Хост не из нашей куки-зоны → оставляем путь относительным: деградация к
    прежнему поведению, а не открытый редирект.

    Обратный слэш в пути (``/\\evil``) — браузер считает его разделителем,
    как прямой: такой путь уводит на чужой дом, поэтому он отбрасывается
    наравне с протокол-относительным. Управляющий символ — по той же причине
    (промт КАРМАНА #554): разбор адреса выбросит его, а остаток станет
    адресом чужого дома.
    """
    fallback = get_default_landing()
    if next_url and (next_url.startswith("http://") or next_url.startswith("https://")):
        return safe_next(next_url)
    path = next_url if (next_url and next_url.startswith("/")) else fallback
    if has_control_chars(path) or path.startswith("//") or "\\" in path:
        path = fallback
    if origin_host and _host_shares_session(origin_host):
        return f"https://{origin_host.strip().rstrip('.')}{path}"
    return path


__all__ = [
    "CONTROL_CHARS",
    "absolutize_next",
    "has_control_chars",
    "safe_next",
]
