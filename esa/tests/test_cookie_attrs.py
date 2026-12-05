"""Атрибуты cookie ЕСА: установка и гашение — ОДНО место.

Причина (промт КАРМАНА #1218, второй проход). Сессионная cookie ЕСА ставится
с флагом ``Secure`` (``ESA_SESSION_COOKIE_SECURE`` — по умолчанию «да»), а
гашение собирало ``Set-Cookie`` своими словами и БЕЗ него: ``Response
.delete_cookie`` по умолчанию ``secure=False``.

Что из этого следует (RFC 6265bis §5.6, модель хранения — правило «Leave
Secure Cookies Alone», то же, что портал закрыл в промте КАРМАНА #1134 для
транзакционной cookie): браузер ИГНОРИРУЕТ cookie без ``Secure``, если в
хранилище уже есть secure-cookie с тем же именем, доменом и путём. То есть
удаление НЕ удаляло: «Выйти» отвечал 302 и оставлял живую сессию — а кука
зонная (``.вмалмыже.рф``), то есть выход не работал по всей зоне.

Тот же класс — у cookie состояния ВК-входа: она ставится с ``Secure``, а
гашение шло без него, то есть подписанный blob оставался в браузере все 10
минут своего срока.

Правило теперь одно на сервис: набор атрибутов cookie описан в одном месте
(``app/auth.py::session_cookie_attrs`` и
``app/oidc/vk_upstream.py::oauth_state_cookie_attrs``), и установка, и
гашение берут его оттуда.
"""

from __future__ import annotations

import ast
from pathlib import Path

from app.auth import session_cookie_name


def _set_cookie_attrs(set_cookie: str) -> dict:
    """Атрибуты из заголовка Set-Cookie — ровно как их видит браузер."""
    head, _, rest = set_cookie.partition(";")
    name, _, value = head.strip().partition("=")
    # Значение пустой cookie браузер получает как `""` — кавычки снимаем.
    attrs = {"name": name.strip(), "value": value.strip().strip('"')}
    for pair in rest.split(";"):
        key, _, value = pair.strip().partition("=")
        attrs[key.strip().lower()] = value.strip()
    return attrs


def _cookie_headers(resp) -> list[str]:
    """Все заголовки Set-Cookie ответа (их может быть несколько)."""
    return list(resp.headers.get_list("set-cookie"))


def _cookie_by_name(resp, name: str) -> dict:
    """Атрибуты cookie с указанным именем из ответа."""
    for header in _cookie_headers(resp):
        attrs = _set_cookie_attrs(header)
        if attrs["name"] == name:
            return attrs
    raise AssertionError(f"в ответе нет cookie {name}: {_cookie_headers(resp)}")


# ---------------------------------------------------------------------------
# Сессионная cookie: установка и гашение — один набор атрибутов
# ---------------------------------------------------------------------------


async def test_logout_clears_session_cookie_with_secure_flag(client, make_user):
    """Гашение сессионной cookie несёт ``Secure`` — иначе браузер его игнорирует.

    Смысл проверки — ровно то, что делает браузер: cookie без ``Secure`` не
    перезаписывает secure-cookie с тем же именем/доменом/путём (RFC 6265bis
    §5.6). Пока флага не было, «Выйти» оставлял живую сессию.
    """
    await make_user()
    login_resp = await client.post(
        "/api/auth/login", json={"login": "user1", "password": "secret-pass"}
    )
    set_attrs = _cookie_by_name(login_resp, session_cookie_name())
    # Кука ставится secure (тесты ходят по https — как в бою).
    assert "secure" in set_attrs, set_attrs

    resp = await client.get("/oidc/logout")

    assert resp.status_code == 302
    del_attrs = _cookie_by_name(resp, session_cookie_name())
    assert "secure" in del_attrs, del_attrs
    # Гашение — это Set-Cookie с пустым значением и нулевым сроком.
    assert del_attrs["value"] == ""
    assert del_attrs.get("max-age") == "0", del_attrs


async def test_logout_cookie_attributes_match_the_login_ones(client, make_user):
    """Набор атрибутов при гашении — тот же, что при установке.

    Имя, путь и домен — по ним браузер сопоставляет cookie; остальные
    (Secure/HttpOnly/SameSite) — по тем же признакам должен прийти и
    браузер, иначе удаление не применится.
    """
    await make_user()
    login_resp = await client.post(
        "/api/auth/login", json={"login": "user1", "password": "secret-pass"}
    )
    set_attrs = _cookie_by_name(login_resp, session_cookie_name())

    resp = await client.get("/oidc/logout")

    del_attrs = _cookie_by_name(resp, session_cookie_name())
    for key in ("path", "domain", "secure", "httponly", "samesite"):
        assert del_attrs.get(key) == set_attrs.get(key), (key, set_attrs, del_attrs)


async def test_public_logout_clears_session_cookie_with_secure_flag(client, make_user):
    """Публичный ``POST /api/auth/logout`` — тот же набор атрибутов."""
    await make_user()
    login_resp = await client.post(
        "/api/auth/login", json={"login": "user1", "password": "secret-pass"}
    )
    set_attrs = _cookie_by_name(login_resp, session_cookie_name())

    resp = await client.post("/api/auth/logout")

    assert resp.status_code == 200
    del_attrs = _cookie_by_name(resp, session_cookie_name())
    assert "secure" in del_attrs, del_attrs
    assert del_attrs.get("path") == set_attrs.get("path")


# ---------------------------------------------------------------------------
# Cookie состояния ВК-входа: тот же класс
# ---------------------------------------------------------------------------


async def test_vk_login_state_cookie_is_secure(client, monkeypatch):
    """Cookie состояния ВК-входа ставится с ``Secure`` (как и сессионная)."""
    monkeypatch.setenv("ESA_VK_APP_ID", "1234567")
    monkeypatch.setenv("ESA_VK_REDIRECT_URI", "https://issuer.example/auth/vk/callback")

    resp = await client.get("/auth/vk/login")

    assert resp.status_code == 302
    attrs = _cookie_by_name(resp, "radar_vk_oauth")
    assert "secure" in attrs, attrs


def test_vk_state_cookie_set_and_clear_carry_same_attributes():
    """Установка и гашение cookie состояния ВК-входа — один набор атрибутов.

    Проверяем правило на самой паре «поставили → погасили»: браузер
    сопоставляет cookie по имени/домену/пути и применяет удаление только если
    оно не слабее установки (по ``Secure`` — RFC 6265bis §5.6).
    """
    from starlette.responses import Response

    from app.routes.oidc import clear_state_cookie, set_state_cookie

    set_resp = Response()
    set_state_cookie(set_resp, "blob")
    set_attrs = _set_cookie_attrs(set_resp.headers["set-cookie"])

    clear_resp = Response()
    clear_state_cookie(clear_resp)
    clear_attrs = _set_cookie_attrs(clear_resp.headers["set-cookie"])

    assert "secure" in set_attrs, set_attrs
    for key in ("path", "domain", "secure", "httponly", "samesite"):
        assert clear_attrs.get(key) == set_attrs.get(key), (key, set_attrs, clear_attrs)
    assert clear_attrs["value"] == ""
    assert clear_attrs.get("max-age") == "0", clear_attrs


# ---------------------------------------------------------------------------
# Cookie состояния ВК-входа гасится и на путях ОТКАЗА
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #1240). Гашение cookie состояния было вызвано только на
# УСПЕШНОМ пути callback'а. На любом отказе (ВК отказал в доступе, state не
# сошёлся, не пришёл code/device_id, ВК недоступен, аккаунт отключён) подписанный
# blob — state + PKCE-verifier + next — оставался в браузере все 10 минут своего
# срока. То есть ТРАНЗАКЦИЯ, которая уже закончилась, продолжала жить в браузере
# и могла быть предъявлена ещё раз.
#
# Тот же класс, что закрыт в промте КАРМАНА #1218 (второй проход) для флага
# ``Secure``: правило «гашение cookie состояния ВК-входа — тем же набором
# атрибутов, что и установка» было подготовлено, но на путях отказа гашение
# просто не запрашивалось. Проверка — по заголовку ``Set-Cookie``, ровно так,
# как его видит браузер.


async def test_failed_vk_callback_clears_state_cookie(client):
    """Отказ на пути ВК-входа гасит cookie состояния — транзакция не живёт дальше."""
    from app.oidc import vk_upstream

    blob = vk_upstream.sign_oauth_state({"st": "state-1", "cv": "verifier", "next": "/"})
    client.cookies.set(vk_upstream.OAUTH_STATE_COOKIE, blob)

    resp = await client.get("/auth/vk/callback", params={"state": "state-1"})

    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_code"
    attrs = _cookie_by_name(resp, vk_upstream.OAUTH_STATE_COOKIE)
    assert attrs["value"] == ""
    assert attrs.get("max-age") == "0", attrs
    assert "secure" in attrs, attrs


async def test_vk_denial_clears_state_cookie(client):
    """ВК отказал в доступе — cookie состояния тоже погашена."""
    from app.oidc import vk_upstream

    blob = vk_upstream.sign_oauth_state({"st": "state-1", "cv": "verifier", "next": "/"})
    client.cookies.set(vk_upstream.OAUTH_STATE_COOKIE, blob)

    resp = await client.get("/auth/vk/callback", params={"error": "access_denied"})

    assert resp.status_code == 302
    assert resp.headers["location"] == "/?error=vk_denied"
    attrs = _cookie_by_name(resp, vk_upstream.OAUTH_STATE_COOKIE)
    assert attrs["value"] == ""
    assert attrs.get("max-age") == "0", attrs


async def test_vk_state_cookie_attrs_on_failure_match_the_installed_ones(client):
    """Набор атрибутов гашения — тот же, что при установке (RFC 6265bis §5.6)."""
    from app.oidc import vk_upstream

    blob = vk_upstream.sign_oauth_state({"st": "state-1", "cv": "verifier", "next": "/"})
    client.cookies.set(vk_upstream.OAUTH_STATE_COOKIE, blob)

    resp = await client.get("/auth/vk/callback", params={"error": "access_denied"})

    del_attrs = _cookie_by_name(resp, vk_upstream.OAUTH_STATE_COOKIE)
    set_attrs = vk_upstream.oauth_state_cookie_attrs()
    assert del_attrs.get("path") == set_attrs["path"]
    assert del_attrs.get("domain", "") == (set_attrs["domain"] or "")
    # HttpOnly и SameSite — признаки без значения: важно, что они ЕСТЬ.
    assert "httponly" in del_attrs, del_attrs
    assert del_attrs.get("samesite") == set_attrs["same_site"], del_attrs


# ---------------------------------------------------------------------------
# Сканер копий: гашение cookie берёт атрибуты из правила
# ---------------------------------------------------------------------------
#
# Признак копии — гашение cookie, собранное своими словами. Правило одно на
# сервис: набор атрибутов описан в ``app/auth.py::session_cookie_attrs`` и
# ``app/oidc/vk_upstream.py::oauth_state_cookie_attrs``, и любое гашение берёт
# его оттуда. Прежде правило «гасить сессионную куку» было написано дважды
# (промт КАРМАНА #1198) — сканер был на само «гашение по имени сессии»; теперь
# он смотрит на другое: атрибуты гашения берутся из места, а не пишутся
# руками.

DELETE_MARKER = "delete_cookie("
ATTRS_MARKER = "cookie_attrs()"


def test_cookie_delete_takes_attributes_from_the_rule():
    """Ни одно гашение cookie в сервисе не собирает атрибуты руками."""
    app_dir = Path(__file__).resolve().parent.parent / "app"
    offenders = []
    for path in sorted(app_dir.rglob("*.py")):
        code = path.read_text(encoding="utf-8")
        if DELETE_MARKER in code and ATTRS_MARKER not in code:
            offenders.append(str(path.relative_to(app_dir.parent)).replace("\\", "/"))
    assert offenders == [], offenders


# ---------------------------------------------------------------------------
# Сканер копий: и НАБОР атрибутов, и САМО ГАШЕНИЕ — по одному месту
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #1361). Прежний сканер смотрел только на признак
# «атрибуты берутся из места» (``cookie_attrs()`` в файле) — и обе копии гашения
# его проходили: и ``app/routes/auth.py`` (гашение сессионной cookie), и
# ``app/routes/oidc.py`` (гашение cookie состояния ВК-входа) содержали вызов
# ``cookie_attrs()`` — то есть атрибуты брались из правила, но САМ вызов
# ``delete_cookie(…)`` был написан руками в двух местах.
#
# То же с набором атрибутов: пять общих признаков (``domain``/``path``/
# ``secure``/``http_only``/``same_site``) были написаны руками и в
# ``app/auth.py::session_cookie_attrs``, и в
# ``app/oidc/vk_upstream.py::oauth_state_cookie_attrs``.
#
# Что из этого было: правило «гашение cookie ЕСА — тем же набором атрибутов, что
# и установка» (промты КАРМАНА #1218 и #1240) применялось в ДВУХ местах, и
# третье (новый cookie ЕСА) появилось бы без него. А правило «набор атрибутов
# cookie» — в двух местах: смена зоны/флага в одном не доезжала до другого.
#
# Теперь и набор, и гашение — по одному месту (``app/auth.py``), а сканеры ниже
# видят именно это.

COOKIE_ATTRS_MARKER = '"same_site": "lax"'
DELETE_CALL_MARKER = ".delete_cookie("


def _app_files() -> list[Path]:
    return sorted((Path(__file__).resolve().parent.parent / "app").rglob("*.py"))


def _rel(path: Path) -> str:
    return str(path.relative_to(Path(__file__).resolve().parent.parent)).replace("\\", "/")


def _calls_delete_cookie(path: Path) -> bool:
    """Есть ли в файле НАСТОЯЩИЙ вызов ``delete_cookie(…)``.

    Разбор по дереву (ast), а не по тексту: упоминание вызова в докстринге —
    это проза, а не код.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr == "delete_cookie":
            return True
    return False


def _describes_cookie_attrs(path: Path) -> bool:
    """Описан ли в файле набор атрибутов cookie (словарь с ``same_site``)."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Dict):
            continue
        for key, value in zip(node.keys, node.values):
            if (
                isinstance(key, ast.Constant)
                and key.value == "same_site"
                and isinstance(value, ast.Constant)
                and value.value == "lax"
            ):
                return True
    return False


def test_cookie_attribute_set_is_written_in_one_place():
    """Набор атрибутов cookie ЕСА описан ровно в одном файле сервиса."""
    offenders = [_rel(path) for path in _app_files() if _describes_cookie_attrs(path)]
    assert offenders == ["app/auth.py"], offenders


def test_cookie_delete_call_is_written_in_one_place():
    """Само гашение cookie ЕСА — ровно в одном файле сервиса."""
    offenders = [_rel(path) for path in _app_files() if _calls_delete_cookie(path)]
    assert offenders == ["app/auth.py"], offenders
