"""Имена хостов: одно правило приведения к ASCII (IDNA) на весь сервис.

Причина (промт КАРМАНА #422). Правило «кириллический хост и его punycode —
одно и то же» было написано в ``app/oidc/vk_upstream.py``, а в
``app/oidc/branding.py`` про него забыли: карта брендов записана в punycode
(``xn--80aal0cd...``), а сопоставление шло по СЫРОМУ хосту. Кириллический
next-URL (``https://радар.вмалмыже.рф/``) даёт hostname с кириллицей — и
брендинг «Радар» не срабатывал: страница входа показывала нейтральные
«Сервисы Малмыжа» тому, кто пришёл с Радара.

Теперь правило одно — здесь.
"""

from __future__ import annotations

from typing import Optional


def ascii_host(host: Optional[str]) -> str:
    """Хост в ASCII-форме (punycode). Пустая строка — хост непригоден.

    Порт и хвостовая точка — не часть имени хоста.
    """
    if not host:
        return ""
    raw = host.strip().lower()
    if not raw:
        return ""
    # Порт («host:8000») — не часть имени. IPv6 в скобках порта не имеет.
    head, _, tail = raw.rpartition(":")
    if head and tail.isdigit():
        raw = head
    raw = raw.rstrip(".")
    if not raw:
        return ""
    try:
        return raw.encode("idna").decode("ascii")
    except (UnicodeError, UnicodeDecodeError):
        return ""
