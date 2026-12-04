"""Гард возврата после ВК-входа и срок жизни подписанного state-blob.

`safe_next` решает, куда возвращать человека после ВК-входа. Это единственный
поток, где ответ уходит в браузер как `Location` — поэтому ошибка в правиле
сразу становится open-redirect'ом.
"""

from __future__ import annotations

import pytest

from app.config import get_default_landing
from app.oidc.vk_upstream import (
    OAUTH_STATE_TTL,
    VkUpstreamError,
    absolutize_next,
    exchange_vk_code,
    fetch_vk_user,
    find_or_create_user,
    safe_next,
    sign_oauth_state,
    verify_oauth_state,
)


# ---------------------------------------------------------------------------
# safe_next: куда возвращать
# ---------------------------------------------------------------------------


def test_relative_path_is_kept():
    """Свой относительный путь возвращается как есть."""
    assert safe_next("/services") == "/services"


def test_foreign_host_is_rejected():
    """Чужой хост — в дефолт (open-redirect не проходит)."""
    assert safe_next("https://evil.example/steal") == get_default_landing()


def test_protocol_relative_path_is_rejected():
    """``//evil`` — протокол-относительный URL, в дефолт."""
    assert safe_next("//evil.example") == get_default_landing()


def test_backslash_path_is_rejected():
    """Путь с обратным слэшем — для браузера то же, что ``//evil``.

    Браузер считает обратный слэш разделителем так же, как прямой: ответ
    ``Location: /\\evil.example`` уводит человека на чужой дом. Значит, и
    отбрасывать его надо так же, как протокол-относительный путь.
    """
    assert safe_next("/\\evil.example") == get_default_landing()
    assert safe_next("/a\\b") == get_default_landing()


def test_backslash_path_is_rejected_in_absolutize():
    """Тот же гард на входе ВК-входа (там next приходит прямо из query)."""
    assert absolutize_next("/\\evil.example", None) == get_default_landing()


def test_absolutize_keeps_own_relative_path():
    """Свой путь без привязки к хосту остаётся относительным."""
    assert absolutize_next("/services", "example.invalid") == "/services"


# ---------------------------------------------------------------------------
# state-blob: подпись и срок
# ---------------------------------------------------------------------------


def test_state_blob_round_trip():
    """Подписанный blob разбирается обратно."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    payload = verify_oauth_state(blob, _now=1_000.0)
    assert payload is not None
    assert payload["st"] == "state"


def test_state_blob_expires_exactly_at_exp():
    """Blob мёртв ровно в момент ``exp``, а не на секунду позже."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    exp = 1_000 + OAUTH_STATE_TTL
    assert verify_oauth_state(blob, _now=exp - 0.1) is not None
    assert verify_oauth_state(blob, _now=exp) is None


def test_forged_state_blob_is_rejected():
    """Подделка подписи не проходит."""
    blob = sign_oauth_state({"st": "state", "cv": "verifier"}, _now=1_000.0)
    body, sig = blob.split(".")
    assert verify_oauth_state(f"{body}.{'A' * len(sig)}", _now=1_000.0) is None


# ---------------------------------------------------------------------------
# Ответы ВК: не-объект и не-JSON — читаемая ошибка, а не 500
# ---------------------------------------------------------------------------


class _FakeResponse:
    """Ответ ВК: ``status_code`` и ``json()`` (как у httpx)."""

    def __init__(self, payload, status_code: int = 200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


class _FakeClient:
    """Клиент-однодневка: отдаёт заранее заданный ответ."""

    def __init__(self, payload, status_code: int = 200):
        self._response = _FakeResponse(payload, status_code)

    async def post(self, *args, **kwargs):
        return self._response


async def test_vk_profile_that_is_not_an_object_is_a_readable_error():
    """ВК ответил не объектом — читаемая ошибка, а не 500 на входе.

    Причина (промт КАРМАНА #1031). Ответ разбирался как объект без проверки:
    ``body.get(...)`` на не-объекте (список, строка) давал ``AttributeError``.
    Ловил его только маршрут ``/auth/vk/callback``, а он ловит
    ``VkUpstreamError`` — то есть человек, который только что правильно
    нажал «Войти через ВК», получал «сервер сломался» вместо входа. Тот же
    класс, что закрыт в промте КАРМАНА #911 для гонки входа.
    """
    with pytest.raises(VkUpstreamError):
        await fetch_vk_user("token", client=_FakeClient(["не объект"]))


async def test_vk_profile_that_is_not_json_names_the_http_status():
    """Ответ не-JSON: «недоступен» — неправда, сервис-то ответил.

    Ошибка обязана называть свой факт: транспорт не прошёл — «недоступен»;
    ответ пришёл, но разобрать его нельзя — HTTP-статус. Иначе разбор
    вклада в журнал ведёт не туда.
    """
    with pytest.raises(VkUpstreamError) as exc:
        await fetch_vk_user("token", client=_FakeClient(ValueError("не JSON"), status_code=502))

    message = str(exc.value)
    assert "недоступен" not in message
    assert "502" in message


async def test_vk_token_answer_that_is_not_an_object_is_a_readable_error():
    """Тот же край на обмене кода: читаемая ошибка вместо необработанного."""
    with pytest.raises(VkUpstreamError):
        await exchange_vk_code(
            code="code",
            device_id="device",
            state="state",
            code_verifier="verifier",
            client=_FakeClient(["не объект"]),
        )


async def test_vk_profile_refusal_names_what_vk_said():
    """Отказ на профиле называет свой факт — как на обмене кода.

    Причина (промт КАРМАНА #1079). Правило #1031 («каждый отказ называет свой
    факт») действует на обмене кода: там в текст отказа идёт то, что ответил
    ВК (``error_description``/``error``), а если этого нет — HTTP-статус. На
    профиле правило не действовало: отказ всегда звучал одинаково — «VK не
    вернул профиль пользователя», — и ни что ответил ВК, ни HTTP-статуса в
    тексте не было. Человек на странице входа читал отказ, который ничего не
    говорил о причине, а разбор вклада в журнал вёл не туда.
    """
    with pytest.raises(VkUpstreamError) as exc:
        await fetch_vk_user(
            "token",
            client=_FakeClient(
                {"error": "invalid_token", "error_description": "token expired"},
                status_code=401,
            ),
        )

    message = str(exc.value)
    assert "token expired" in message
    assert "недоступен" not in message


async def test_vk_profile_refusal_names_http_status_when_vk_said_nothing():
    """ВК не объяснил причину — в отказе называется HTTP-статус."""
    with pytest.raises(VkUpstreamError) as exc:
        await fetch_vk_user("token", client=_FakeClient({"user": {}}, status_code=503))

    assert "503" in str(exc.value)


async def test_vk_profile_refusal_says_that_there_is_no_profile():
    """Ответ 200, но профиля в нём нет — отказ называет и этот факт."""
    with pytest.raises(VkUpstreamError) as exc:
        await fetch_vk_user("token", client=_FakeClient({"user": {}}, status_code=200))

    message = str(exc.value)
    assert "профиля" in message
    assert "HTTP 200" not in message


# ---------------------------------------------------------------------------
# Значения профиля ВК — ИЗВНЕ: приводятся к ожидаемому виду, а не роняют вход
# ---------------------------------------------------------------------------


async def test_vk_profile_with_non_string_email_is_not_a_crash():
    """Не-строковый адрес — «адреса нет», а не падение на публичном входе.

    Причина (промт КАРМАНА #1218). Ответ ВК — ИЗВНЕ, и значения брались как
    есть: ``email.strip()`` на числе → ``AttributeError``. Никто это не ловил:
    маршрут ``/auth/vk/callback`` ловит только ``VkUpstreamError`` — то есть
    человек, который только что правильно нажал «Войти через ВК», получал
    «сервер сломался» вместо входа.
    """
    profile = await fetch_vk_user(
        "token", client=_FakeClient({"user": {"user_id": 7, "email": 12345}})
    )

    assert profile["user_id"] == 7
    assert profile["email"] is None


async def test_vk_profile_with_non_string_name_is_not_a_crash():
    """Не-строковое имя — «имени нет», а не ``TypeError`` на склейке."""
    profile = await fetch_vk_user(
        "token",
        client=_FakeClient({"user": {"user_id": 8, "first_name": 42, "last_name": None}}),
    )

    assert profile["user_id"] == 8
    assert profile["first_name"] == ""
    assert profile["last_name"] == ""


async def test_vk_profile_with_non_numeric_user_id_is_a_readable_error():
    """Идентификатор не число — отказ по существу, а не 500."""
    with pytest.raises(VkUpstreamError) as exc:
        await fetch_vk_user("token", client=_FakeClient({"user": {"user_id": "не-число"}}))

    message = str(exc.value)
    assert "user_id" in message
    assert "не число" in message


async def test_vk_profile_with_numeric_string_user_id_is_accepted():
    """Числовая строка — тот же идентификатор (ВК мог прислать его строкой)."""
    profile = await fetch_vk_user("token", client=_FakeClient({"user": {"user_id": "42"}}))

    assert profile["user_id"] == 42


async def test_vk_login_with_garbage_profile_values_creates_an_account(session):
    """Мусорные значения профиля не роняют вход — аккаунт заводится как есть.

    Тот же класс, что в промте КАРМАНА #1218: приведение внешних значений —
    одно место (``_vk_profile``), и мусорное поле означает «поля нет», а не
    падение.
    """
    user = await find_or_create_user(session, {"user_id": 4243, "email": 12345})

    assert user.vk_user_id == 4243
    assert user.email is None
    assert user.email_verified is False


