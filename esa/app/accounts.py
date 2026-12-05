"""Аккаунты ЕСА: общие правила входа и регистрации.

Правила одинаковы для публичного ``/api/auth/register`` и для внутреннего
``/internal/auth/register`` — иначе один и тот же человек заводил бы себя
двумя разными путями с разными правилами.

Инвайт-регистрация (правило владельца, 2026-11-27):
- ``ESA_INVITE_CODE`` задан и непустой → регистрация требует поле
  ``invite_code`` и его совпадения (сравнение ``hmac.compare_digest``);
- ``ESA_INVITE_CODE`` не задан → регистрация открыта.

Старый ``RADAR_INVITE_CODE`` здесь НЕ используется.

Логины владельца зарезервированы: завести аккаунт с таким логином нельзя
(владелец опознаётся по логину, а уникальность логина в БД регистрозависима —
иначе «VALSTAN» завёлся бы рядом с «valstan»).

Логин — ключ уникальности (``uq_radar_users_login_lower`` в БД, то есть по
``lower(login)``). Проверка занятости живёт здесь, в ``find_user_by_login``, и
её зовут все, кто ищет аккаунт по логину (вход, регистрация).

Адрес — тоже ключ уникальности (``uq_radar_users_email_lower`` в БД). Проверка
занятости живёт здесь, в ``find_user_by_email``, и зовется всеми, кто пишет
адрес в ``radar_users`` (регистрация, дозаполнение при ВК-входе, создание
аккаунта при ВК-входе) — см. промт КАРМАНА #446.
"""

from __future__ import annotations

import hmac
import logging
from typing import Optional

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from .auth import verify_login_password
from .clock import utcnow
from .config import get_invite_code, get_owner_logins
from .models import RadarUser

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Правило «что считается логином и паролем» — ОДНО место на сервис
# ---------------------------------------------------------------------------
#
# Причина (промт КАРМАНА #544). Модели тела запроса были написаны ДВАЖДЫ: в
# ``app/routes/auth.py`` (публичные маршруты) и в ``app/routes/internal.py``
# (внутренний API) — копия копии, поле в поле. Пока это копии, правка в одной
# не доезжает в другую: один и тот же человек заводил бы себя двумя разными
# путями с разными правилами — ровно то, от чего предостерегает докстрока
# этого модуля.
#
# Правило одно, и у него два режима:
#
#   * ВХОД — логин 1..64 (любой символ), пароль 1..256;
#   * РЕГИСТРАЦИЯ — логин 3..64 (латиница, цифры, ``_``, ``.``, ``-``),
#     пароль 8..256.
#
# Разница между режимами — не украшение. Правило входа мягче правила
# регистрации намеренно: перенесённые со Сарафана аккаунты могут иметь
# короткий логин и короткий пароль, и сервис их принимает. Портал же держал
# копию правила, строже сервиса, и одинаковую для обоих режимов — из-за чего
# человек с таким аккаунтом не мог войти через портал (промт КАРМАНА #544).


class LoginIn(BaseModel):
    """Тело входа: логин и пароль существующего аккаунта."""

    login: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=256)


class RegisterIn(BaseModel):
    """Тело регистрации: правило НОВОГО аккаунта."""

    login: str = Field(..., min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(..., min_length=8, max_length=256)
    email: Optional[str] = Field(None, max_length=255)
    invite_code: Optional[str] = Field(None, max_length=128)


class AccountError(Exception):
    """Базовая ошибка операции с аккаунтом."""

    status_code = 400
    # Машинный код причины (одно место на оба пути регистрации). Нужен, потому
    # что транспорт отдаёт по коду ответа один и тот же 403 на разные причины
    # (инвайт не введён / инвайт неверный), и клиент не может их различить.
    code = "invalid_request"


class InviteRequired(AccountError):
    """Регистрация закрыта инвайт-кодом, а код не пришёл."""

    status_code = 403
    code = "invite_required"


class InviteInvalid(AccountError):
    """Инвайт-код не совпал."""

    status_code = 403
    code = "invalid_invite"


class LoginTaken(AccountError):
    """Логин уже занят (включая зарезервированные логины владельца)."""

    status_code = 409
    code = "login_taken"


class EmailTaken(AccountError):
    """Электронная почта уже занята другим аккаунтом.

    Отдельная причина, а не «login_taken»: человек видит текст отказа, и
    «занят логин» про адрес — враньё. Код причины уходит на портал
    (``email_taken``) — портал показывает свой текст (lib/auth/errors.ts).
    """

    status_code = 409
    code = "email_taken"


def normalize_login(login: str) -> str:
    """Нормализованный логин (trim + нижний регистр) — ключ уникальности."""
    return (login or "").strip().lower()


def normalize_email(email: Optional[str]) -> str:
    """Ключ сравнения адресов (trim + нижний регистр) — как уникальный индекс БД.

    Хранится адрес в исходном виде (с пробелами снятыми): правило уникальности
    — по lower(email), и менять написание письма при записи не надо.
    """
    return (email or "").strip().lower()


def is_reserved_login(login: str) -> bool:
    """Логин зарезервирован за владельцем?"""
    return normalize_login(login) in get_owner_logins()


def check_invite(invite_code: Optional[str]) -> None:
    """Проверить инвайт-код по правилу выше (нет кода в env — регистрация открыта).

    Сравнение — ``hmac.compare_digest`` по БАЙТАМ: ``compare_digest`` для
    строк принимает только ASCII, а код владельца может быть любым — с
    не-ASCII сравнение строк бросило бы исключение (500 вместо 403).
    """
    expected = get_invite_code()
    if not expected:
        return
    if not invite_code:
        raise InviteRequired("Регистрация по инвайт-коду")
    if not hmac.compare_digest(invite_code.encode("utf-8"), expected.encode("utf-8")):
        raise InviteInvalid("Неверный инвайт-код")


async def find_user_by_login(session, login: str) -> Optional[RadarUser]:
    """Аккаунт по нормализованному логину (None — не найден).

    ОДНО место для правила «логин уникален по lower(login)» — ровно так же,
    как уникален индекс ``uq_radar_users_login_lower`` в БД (``app/models.py``).
    Сравнение регистронезависимое, ведущие пробелы снимаются: иначе «Ivan» и
    «ivan» считались бы разными логинами, а база — одним.

    Причина (промт КАРМАНА #467). Правило было **написано** в индексе БД, но
    **применено** только в одной из двух форм сравнения: поиск сверял
    ``login == normalized`` (то есть уже приведённый к нижнему регистру логин с
    СЫРЫМ значением в базе). Два следствия расхождения:

    1. строка, приехавшая из старой базы Сарафана дампом (``--data-only``,
       логины остались как есть — «Ivan»), **не находилась вообще**: ни вход,
       ни проверка занятости её не видели;
    2. регистрация логина, отличающегося от существующего только регистром,
       упиралась в уникальный индекс — ``IntegrityError`` → 500 вместо внятного
       отказа «логин занят».

    Тот же класс, что был закрыт для адреса в промте КАРМАНА #446
    (``find_user_by_email`` → ``func.lower(...)``): правило уникальности должно
    быть написано и **применено** одно.
    """
    normalized = normalize_login(login)
    if not normalized:
        return None
    query = select(RadarUser).where(func.lower(RadarUser.login) == normalized)
    return (await session.execute(query.limit(1))).scalars().first()


async def find_user_by_email(
    session,
    email: Optional[str],
    *,
    exclude_id: Optional[int] = None,
) -> Optional[RadarUser]:
    """Аккаунт по адресу (None — адрес свободен).

    ОДНО место для правила «адрес уникален по lower(email)» — ровно так же, как
    уникален индекс ``uq_radar_users_email_lower`` в БД (``app/models.py``).
    Сравнение регистронезависимое, ведущие пробелы снимаются: иначе «Ivan@…»
    и «ivan@…» считались бы разными адресами, а база — одним.

    Причина (промт КАРМАНА #446). Правило было написано в трёх местах и
    применено в одном: дозаполнение адреса при ВК-входе проверяло занятость
    перед записью, а регистрация и создание аккаунта при ВК-входе — нет.
    Оба пропущенных пути упирались в уникальный индекс БД, то есть отдавали
    **500** вместо внятного отказа. Проверка живёт здесь, и её зовут все,
    кто пишет адрес в ``radar_users``.

    ``exclude_id`` — свой же ряд (дозаполнение адреса у того же аккаунта:
    его собственный адрес не «занят»).
    """
    normalized = normalize_email(email)
    if not normalized:
        return None
    query = select(RadarUser).where(func.lower(RadarUser.email) == normalized)
    if exclude_id is not None:
        query = query.where(RadarUser.id != exclude_id)
    return (await session.execute(query.limit(1))).scalars().first()


async def login_user(session, login: str, password: str) -> Optional[RadarUser]:
    """Вход по логину и паролю — ОДНО место на сервис.

    Причина (промт КАРМАНА #1295). Правило входа было написано ДВАЖДЫ, копией
    друг друга, — в ``app/routes/auth.py`` (публичный ``/api/auth/login``) и в
    ``app/routes/internal.py`` (внутренний ``/internal/auth/login``, которым
    пользуется портал). Копия копия, поле в поле: «нашёл по логину → проверил
    пароль → проверил активность → отказал 401 → записал время последнего
    входа → закоммитил».

    Промт КАРМАНА #544 свёл в одно место МОДЕЛИ тела запроса (``LoginIn`` /
    ``RegisterIn``) — но сам ход входа остался продублирован. Правка в одной
    копии не доезжала до другой: например, запись ``last_login_at`` или
    проверка активности, добавленные в одну, не появлялись в другой — ровно
    тот дефект («правка в одной копии — не правка, а расхождение»), который
    проект закрывает для адресов новостей (#875), постраничного сбора (#911),
    чтения баннеров (#963) и адресов новости и рубрики (#1282).

    Правило — здесь. Вызывающий (маршрут) решает только ТРАНСПОРТ: как отказать
    (401) и что положить в ответ (кука сессии для публичного пути, описание
    сессии для внутреннего). Проверка пароля — ВСЕГДА, и на несуществующем
    логине, и у соц-only аккаунта без пароля (фиктивный хэш не храним — просто
    ровняем стоимость ответа, не выдавая enumeration по таймингу scrypt;
    промт КАРМАНА #422).

    ``None`` — вход не состоялся: пароль не совпал, аккаунта нет или он
    отключён. Транспортное «как отказать» — у вызывающего.

    Время последнего входа пишется и коммитится ТОЛЬКО при успешном входе:
    неудачная попытка — не вход.
    """
    user = await find_user_by_login(session, login)
    # Проверка пароля выполняется ВСЕГДА — и на несуществующем юзере, и у
    # соц-only аккаунта без пароля (фиктивный хэш не храним — просто ровняем
    # стоимость ответа). Прежде здесь стояло короткое замыкание
    # `bool(user) and verify_password(...)`: ответ на несуществующий логин
    # приходил за ~0.002 мс против ~50 мс, и по времени логини перебирались
    # (промт КАРМАНА #422).
    ok = verify_login_password(password, user)
    # ``user is None`` — несуществующий логин. Проверка явная, а не «повезло»,
    # что короткое замыкание `not ok` не дошло до ``user.is_active``: при
    # «успешной» проверке по фиктивному хэшу обращение к None поднимало
    # AttributeError → 500 вместо 401 (промт КАРМАНА #526).
    if not ok or user is None or not user.is_active:
        return None
    user.last_login_at = utcnow()
    await session.commit()
    return user


async def register_user(
    session,
    *,
    login: str,
    password: str,
    email: Optional[str] = None,
    invite_code: Optional[str] = None,
    display_name: Optional[str] = None,
) -> RadarUser:
    """Создать аккаунт ЕСА.

    Порядок проверок — тот же, что в Сарафане: сначала инвайт, потом занятость
    логина, потом занятость адреса, потом запись. Логины владельца считаются
    занятыми всегда.
    """
    from .auth import hash_password

    check_invite(invite_code)

    normalized = normalize_login(login)
    if not normalized:
        raise AccountError("Логин не указан")
    if is_reserved_login(normalized):
        logger.warning("Register attempt on reserved owner login: %s", normalized)
        raise LoginTaken("Логин занят")

    if await find_user_by_login(session, normalized) is not None:
        raise LoginTaken("Логин занят")

    # Адрес — тоже ключ уникальности (uq_radar_users_email_lower). Без проверки
    # запись падала бы на индексе БД — то есть 500 на регистрации вместо
    # внятного отказа (промт КАРМАНА #446). Правило — одно, см.
    # find_user_by_email.
    trimmed_email = (email or "").strip() or None
    if trimmed_email and await find_user_by_email(session, trimmed_email) is not None:
        raise EmailTaken("Электронная почта уже занята")

    user = RadarUser(
        login=normalized,
        password_hash=hash_password(password),
        role="radar",
        is_active=True,
        email=trimmed_email,
        email_verified=False,  # адрес из формы не подтверждён — портал его не покажет
        display_name=display_name or None,
    )
    session.add(user)
    try:
        await session.commit()
    except IntegrityError:
        # Гонка регистрации (промт КАРМАНА #554). Проверка занятости и запись —
        # две разные операции, и между ними есть окно: два одновременных
        # запроса с одним логином оба проходят проверку «свободно», и второй
        # падает на уникальном индексе. Исключение никто не ловил, то есть
        # гонка отдавала 500 («сервер сломался») вместо внятного 409 с кодом
        # причины, который читает портал.
        #
        # Разбор: спрашиваем у БД, кто именно занят, и отдаём тот же отказ, что
        # и при обычной проверке. Если никто не занят — отказ не наш, отдаём
        # исключение как есть (не маскируем чужую ошибку).
        await session.rollback()
        if await find_user_by_login(session, normalized) is not None:
            raise LoginTaken("Логин занят")
        if trimmed_email and await find_user_by_email(session, trimmed_email) is not None:
            raise EmailTaken("Электронная почта уже занята")
        raise
    await session.refresh(user)
    logger.info("Account registered: %s", user.login)
    return user
