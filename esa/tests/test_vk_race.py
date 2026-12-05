"""Гонка при ВК-входе: два параллельных входа не должны давать 500
(промт КАРМАНА #911).

Причина. ``find_or_create_user`` сначала ИЩЕТ аккаунт по ``vk_user_id``, а
потом СОЗДАЁТ ряд — это две разные операции, и между ними есть окно. Два
входа по ВК одного человека (двойной клик по кнопке «Войти через ВК ID», две
вкладки, повтор запроса браузера) оба проходят проверку «такого аккаунта нет»,
и второй падает на уникальном индексе (``uq_radar_users_vk_user_id``).

Исключение ``IntegrityError`` никто не ловил: маршрут ``/auth/vk/callback``
ловит только ``VkUpstreamError``. То есть гонка давала **500** на публичном
входе — человек, который только что правильно вошёл через ВК, получал
«сервер сломался» вместо сессии.

Тот же класс, что закрыт в промте КАРМАНА #554 для регистрации
(``register_user``): уникальный индекс не должен отдавать 500.

Как воспроизвести гонку детерминированно. Окно между поиском и записью
создаётся подменой поиска: первый вызов «видит» аккаунт отсутствующим (как в
гонке), а настоящий ряд в базе уже есть. Второй вызов — настоящий, по нему и
решаем.
"""

from __future__ import annotations

from app.models import RadarUser
from app.oidc import vk_upstream


async def _add_vk_user(session, **kwargs) -> RadarUser:
    """Ряд аккаунта, привязанного к VK."""
    fields = {
        "login": None,
        "password_hash": None,
        "role": "radar",
        "email_verified": False,
        "display_name": None,
    }
    fields.update(kwargs)
    user = RadarUser(**fields)
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


async def test_parallel_vk_login_gives_the_same_account(session, monkeypatch):
    """Параллельный вход того же человека — тот же аккаунт, а не 500."""
    winner = await _add_vk_user(session, vk_user_id=4242, display_name="Первый вход")

    original = vk_upstream._find_by_vk_user_id
    calls = {"n": 0}

    async def _racy_lookup(s, vk_id):
        # Первый вызов — «окно гонки»: аккаунта ещё «нет», а ряд уже создан
        # параллельным входом. Второй — настоящий, по нему и решаем.
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await original(s, vk_id)

    monkeypatch.setattr(vk_upstream, "_find_by_vk_user_id", _racy_lookup)

    user = await vk_upstream.find_or_create_user(session, {"user_id": 4242})

    assert user.id == winner.id


async def test_parallel_vk_login_taking_the_address_gives_account_without_email(
    session, monkeypatch
):
    """Параллельный вход ДРУГОГО человека занял адрес — аккаунт без адреса, не 500.

    Адрес уникален по ``lower(email)`` (``uq_radar_users_email_lower``), и
    занять его может чужой вход между нашей проверкой и нашей записью. Вход
    важнее claim'а: аккаунт создаётся без адреса, след — в журнале (та же
    логика, что в ветке «адрес занят рядом, который связать нельзя»).
    """
    await _add_vk_user(session, vk_user_id=777, email="someone@example.com")

    original = vk_upstream.find_user_by_email
    calls = {"n": 0}

    async def _racy_lookup(s, email, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return None
        return await original(s, email, **kwargs)

    monkeypatch.setattr(vk_upstream, "find_user_by_email", _racy_lookup)

    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 888, "email": "someone@example.com"}
    )

    assert user.vk_user_id == 888
    assert user.email is None


async def test_parallel_login_taking_the_address_does_not_break_backfill(
    session, monkeypatch
):
    """Адрес заняли параллельно — вход продолжается, адрес не дозаполняется.

    Причина (промт КАРМАНА #1274). ``_backfill_email`` ПРОВЕРЯЕТ занятость
    адреса и ЗАПИСЫВАЕТ его — это две разные операции, и между ними есть окно.
    Параллельный вход другого человека занимает адрес в этом окне, и запись
    падает на уникальном индексе (``uq_radar_users_email_lower``).

    ``IntegrityError`` никто не ловил: маршрут ``/auth/vk/callback`` ловит
    только ``VkUpstreamError``/``VkAccountDisabled`` — то есть гонка давала
    **500** на публичном входе: человек, который только что правильно вошёл
    через ВК, получал «сервер сломался» вместо сессии.

    Ровно тот же класс, что закрыт в промте КАРМАНА #911 для ветки «создать
    аккаунт» и в промте КАРМАНА #554 для регистрации: уникальный индекс не
    должен отдавать 500. Вход важнее claim'а — аккаунт остаётся, адрес не
    дозаполняется, след — в журнале.
    """
    row = await _add_vk_user(session, vk_user_id=555)
    # Адрес занял параллельный вход другого человека.
    await _add_vk_user(session, vk_user_id=666, email="taken@example.com")

    original = vk_upstream.find_user_by_email
    calls = {"n": 0}

    async def _racy_lookup(s, email, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            # «Окно гонки»: проверка занятости ещё ничего не видит.
            return None
        return await original(s, email, **kwargs)

    monkeypatch.setattr(vk_upstream, "find_user_by_email", _racy_lookup)

    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 555, "email": "taken@example.com"}
    )

    assert user.id == row.id
    assert user.email is None


async def test_parallel_login_binding_the_address_does_not_break_login(session, monkeypatch):
    """Параллельный вход занял vk_user_id — вход продолжается, а не 500.

    Причина (промт КАРМАНА #1274). Тот же класс в ВТОРОЙ ветке того же
    сценария: привязка аккаунта к ВК-идентичности по подтверждённому адресу.
    Проверка «у этого аккаунта ещё нет vk_user_id» и запись — две разные
    операции; параллельный вход того же человека (двойной клик, две вкладки)
    занимает ``vk_user_id`` в этом окне, и запись падает на уникальном индексе
    ``uq_radar_users_vk_user_id``.

    ``IntegrityError`` и здесь никто не ловил — маршрут ловит только
    ``VkUpstreamError``/``VkAccountDisabled``, то есть гонка давала **500** на
    публичном входе. Ветка «создать аккаунт» тот же класс закрывает (промт
    КАРМАНА #911) — то есть правило было применено к половине сценария.

    Разбор — как в ветке «создать аккаунт»: спрашиваем у базы, кто теперь
    владеет этим ``vk_user_id``, и отдаём ЕГО аккаунт — это тот же человек,
    вход продолжается.
    """
    # Аккаунт с подтверждённым адресом, к ВК ещё не привязан.
    await _add_vk_user(session, email="link@example.com", email_verified=True)
    # Параллельный вход уже занял этот vk_user_id.
    winner = await _add_vk_user(session, vk_user_id=4242)
    winner_id = winner.id

    original = vk_upstream._find_by_vk_user_id
    calls = {"n": 0}

    async def _racy_lookup(s, vk_id):
        calls["n"] += 1
        if calls["n"] == 1:
            # «Окно гонки»: аккаунта ещё «нет», а ряд уже создан параллельно.
            return None
        return await original(s, vk_id)

    monkeypatch.setattr(vk_upstream, "_find_by_vk_user_id", _racy_lookup)

    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 4242, "email": "link@example.com"}
    )

    assert user.id == winner_id


async def test_ordinary_vk_login_still_creates_an_account(session):
    """Обычный первый вход по ВК — новый аккаунт (поведение не изменилось)."""
    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 999, "email": "new@example.com", "first_name": "Иван"}
    )
    assert user.vk_user_id == 999
    assert user.email == "new@example.com"
    assert user.email_verified is True
    assert user.display_name == "Иван"


async def test_ordinary_vk_login_still_backfills_a_free_address(session):
    """Адрес свободен — он дозаполняется, как и прежде (поведение не изменилось)."""
    row = await _add_vk_user(session, vk_user_id=777)
    row_id = row.id

    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 777, "email": "free@example.com"}
    )

    assert user.id == row_id
    assert user.email == "free@example.com"
    assert user.email_verified is True


async def test_ordinary_vk_login_still_links_by_verified_email(session):
    """Аккаунт с подтверждённым адресом — привязывается к ВК, как и прежде."""
    by_email = await _add_vk_user(
        session, email="owner@example.com", email_verified=True, display_name="Иван"
    )
    by_email_id = by_email.id

    user = await vk_upstream.find_or_create_user(
        session, {"user_id": 31337, "email": "owner@example.com"}
    )

    assert user.id == by_email_id
    assert user.vk_user_id == 31337


async def test_ordinary_vk_login_of_known_user_returns_that_account(session):
    """Повторный вход по ВК — тот же аккаунт (поведение не изменилось)."""
    first = await vk_upstream.find_or_create_user(session, {"user_id": 1001})
    second = await vk_upstream.find_or_create_user(session, {"user_id": 1001})
    assert second.id == first.id
