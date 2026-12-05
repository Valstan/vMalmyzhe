"""Разбор сессионной куки ЕСА: мусорное поле не должно ронять сервис.

Промт КАРМАНА #725. Находка: ``app/session.py`` читал ``iat`` как
``int(iat)`` БЕЗ защиты, тогда как ``uid`` рядом был защищён. ``iat`` — поле
payload'а сессионного токена, а не число, вычисленное нами: формат поля
менялся (старые cookie без ``iat`` — штатная история), и нечисловой ``iat``
ронял ``ValueError`` ВНУТРИ миддлвара — то есть 500 на КАЖДЫЙ запрос
человека, включая страницу входа. То есть человек не мог войти вообще.

Правило разбора одно: «не число → не знаем» (как у ``uid``), а не «упали».
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from pathlib import Path

from app.auth import _secret, session_cookie_name, session_fragment
from app.b64 import b64e


def _signed_token(payload: dict) -> str:
    """Собрать сессионный токен с произвольным payload'ом (подпись та же)."""
    body = b64e(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(_secret(), body.encode(), hashlib.sha256).digest()
    return f"{body}.{b64e(sig)}"


async def test_garbage_iat_does_not_break_the_service(client, make_user):
    """Нечисловой ``iat`` — сессия просто без времени входа, а не 500.

    Прежде ``int("не-число")`` бросал ValueError прямо в миддлваре, и любой
    запрос этого человека (включая страницу входа) отвечал 500.
    """
    user = await make_user()
    token = _signed_token(
        {
            "uid": user.id,
            "role": user.role,
            "pf": session_fragment(user),
            "iat": "не-число",
            "exp": int(time.time()) + 3600,
        }
    )

    resp = await client.get("/", cookies={session_cookie_name(): token})

    assert resp.status_code == 200


async def test_session_with_garbage_iat_still_recognises_the_user(client, make_user):
    """Мусор в ``iat`` не обнуляет саму сессию — человек остаётся узнанным.

    Время входа при этом просто НЕ заявляется (``auth_time`` в id_token не
    едет) — ровно как у старой cookie без ``iat``.
    """
    user = await make_user()
    token = _signed_token(
        {
            "uid": user.id,
            "role": user.role,
            "pf": session_fragment(user),
            "iat": "не-число",
            "exp": int(time.time()) + 3600,
        }
    )

    resp = await client.get("/", cookies={session_cookie_name(): token})

    assert resp.status_code == 200
    assert "Вы уже вошли как" in resp.text


async def test_session_without_iat_still_works(client, make_user):
    """Старая cookie без ``iat`` — тоже штатный случай, а не ошибка."""
    user = await make_user()
    token = _signed_token(
        {
            "uid": user.id,
            "role": user.role,
            "pf": session_fragment(user),
            "exp": int(time.time()) + 3600,
        }
    )

    resp = await client.get("/", cookies={session_cookie_name(): token})

    assert resp.status_code == 200
    assert "Вы уже вошли как" in resp.text


# ---------------------------------------------------------------------------
# Правило «токен → кто вошёл» — одно место на сервис
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #1160). Правило было написано ДВАЖДЫ: в
# ``app/session.py`` (миддлваре страниц) и копией в
# ``app/routes/internal.py`` (``/internal/auth/me``) — копия копия. Разойтись
# они могли только в одну сторону: одна из копий забыла бы про сверку
# фрагмента хэша пароля (``pf``), и смена пароля гасила бы старую сессию не
# везде — то есть на странице входа ЕСА человек остался бы «узнанным» со
# старой сессией. Ровно тот класс, что проект закрывал уже много раз.
#
# Теперь правило живёт в ``app/session.py::resolve_session``, а оба
# потребителя берут его оттуда.
#
# Признак копии — чтение поля ``pf`` из payload'а сессионного токена.
PF_MARKER = 'get("pf")'


def test_session_user_rule_is_written_once():
    """Сверка фрагмента хэша пароля живёт в одном месте, а не в двух."""
    app_dir = Path(__file__).resolve().parent.parent / "app"
    offenders = [
        str(path.relative_to(app_dir.parent)).replace("\\", "/")
        for path in sorted(app_dir.rglob("*.py"))
        if PF_MARKER in path.read_text(encoding="utf-8")
    ]
    assert offenders == ["app/session.py"]


# ---------------------------------------------------------------------------
# Правило «гасить сессионную куку» — одно место на сервис
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #1198). Правило было написано ДВАЖДЫ: в
# ``app/routes/auth.py`` (``delete_session_cookie``) и копией прямо в
# ``app/routes/oidc.py`` (``_end_session`` — гашение куки при выходе). Копия
# копия: правка в одной не доезжала в другую, а правило одно, и оно про
# ДОМЕН куки (``.вмалмыже.рф`` в punycode). Разойтись оно могло только так:
# одна из копий забыла бы про домен — и кука гасилась бы не на том домене,
# то есть сессия ЕСА жила бы после «Выйти».
#
# ⚠️ Признак копии менялся дважды, и это — его история.
#
# 1. Прежде сканер искал «гашение куки по имени сессии» — то есть прямую копию
#    правила (промт КАРМАНА #1198).
# 2. Потом гашение брало атрибуты из общего описания cookie
#    (``app/auth.py::session_cookie_attrs``), и копия выглядела бы иначе:
#    гашение сессионной cookie собранное руками (промт КАРМАНА #1218).
# 3. Теперь САМ вызов ``delete_cookie(…)`` — в одном месте на сервис
#    (``app/auth.py::delete_esa_cookie``), а сборочная часть правила «гасить
#    сессионную куку» осталась в ``app/routes/auth.py::delete_session_cookie``
#    (промт КАРМАНА #1361). То есть сканер смотрит на другое: на правило
#    «гашение сессионной cookie собирается здесь, а не в другом маршруте».
#
# Набор атрибутов любой cookie и САМ вызов ``delete_cookie(…)`` — отдельные
# сканеры в ``tests/test_cookie_attrs.py``.
# Признак копии — вызов общего гашения С атрибутами СЕССИОННОЙ cookie. Регулярка,
# а не подстрока: иначе подошло бы и объявление самого помощника
# (``app/auth.py``), где «delete_esa_cookie(» встречается в сигнатуре.
SESSION_DELETE_CALL = re.compile(r"delete_esa_cookie\([^)]*session_cookie_attrs\(\)")


def test_session_cookie_delete_rule_is_written_once():
    """Гашение сессионной куки описано в одном месте, а не в двух."""
    app_dir = Path(__file__).resolve().parent.parent / "app"
    offenders = [
        str(path.relative_to(app_dir.parent)).replace("\\", "/")
        for path in sorted(app_dir.rglob("*.py"))
        if SESSION_DELETE_CALL.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == ["app/routes/auth.py"]
