"""Команда создания схемы ЕСА: один event loop на всю команду (промт КАРМАНА #467).

Причина. ``app/init_db.py`` звал ``asyncio.run()`` **дважды**: сначала для
создания схемы, потом (отдельным event loop!) для освобождения соединений.
Движок и его пул соединений создавались в первом loop, а закрывались во
втором — и asyncpg при закрытии соединения из чужого loop ронял команду.

На Postgres это выглядело так: схема создана, таблицы напечатаны, а процесс
падает с ``AttributeError: 'NoneType' object has no attribute 'send'`` и
**ненулевым кодом возврата** (проверено вручную: 4294967295). В CI или в
скрипте это читается как «создание схемы не удалось», хотя схема создана.

Правильный порядок: один event loop на всю команду — создать схему и
освободить соединения в нём же.

Проверка инварианта «движок и его освобождение — в одном loop» сделана через
сам факт, а не через драйвер: она работает и на SQLite, и на Postgres.
"""

from __future__ import annotations

import asyncio
import sqlite3

from app import init_db


def test_engine_and_dispose_share_one_event_loop(tmp_path, monkeypatch):
    """Движок создаётся и закрывается в одном event loop.

    Прежде это были два разных loop: соединения создавались в одном, а
    закрывались в другом — и драйвер (asyncpg) падал на закрытии.
    """
    db_path = tmp_path / "esa_init.db"
    monkeypatch.setenv("ESA_DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")

    loops: dict[str, object] = {}

    real_configure = init_db.configure
    real_dispose = init_db.dispose

    def configure_spy(*args, **kwargs):
        loops["configure"] = asyncio.get_event_loop()
        return real_configure(*args, **kwargs)

    async def dispose_spy():
        loops["dispose"] = asyncio.get_event_loop()
        await real_dispose()

    monkeypatch.setattr(init_db, "configure", configure_spy)
    monkeypatch.setattr(init_db, "dispose", dispose_spy)

    assert init_db.main([]) == 0

    assert "configure" in loops, "движок не создавался — тест ничего не проверил"
    assert "dispose" in loops, "соединения не освобождались — тест ничего не проверил"
    assert loops["configure"] is loops["dispose"], (
        "движок и его освобождение — в разных event loop: соединение закрывается "
        "не в том loop, где создано (asyncpg на этом падает)"
    )


def test_init_db_returns_success_code(tmp_path, monkeypatch):
    """Команда возвращает 0 — успех, даже если схема уже была."""
    db_path = tmp_path / "esa_init.db"
    monkeypatch.setenv("ESA_DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")

    assert init_db.main([]) == 0


def test_init_db_creates_schema(tmp_path, monkeypatch):
    """Схема действительно создана (успех не должен быть пустым)."""
    db_path = tmp_path / "esa_init.db"
    monkeypatch.setenv("ESA_DATABASE_URL", f"sqlite+aiosqlite:///{db_path.as_posix()}")

    assert init_db.main([]) == 0

    with sqlite3.connect(db_path) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert "radar_users" in tables
    assert "oauth_clients" in tables
