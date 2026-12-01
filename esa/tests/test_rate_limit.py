"""Rate-limit в процессе: fixed-window по IP."""

from __future__ import annotations

from app.rate_limit import FixedWindowLimiter


def test_limit_per_minute():
    """После N запросов в минуту — отказ с retry_after."""
    limiter = FixedWindowLimiter(per_minute=3, per_day=100)
    now = 1_000_000.0
    for _ in range(3):
        allowed, _retry = limiter.check("authorize", "1.2.3.4", now=now)
        assert allowed is True
    allowed, retry = limiter.check("authorize", "1.2.3.4", now=now)
    assert allowed is False
    assert retry > 0


def test_windows_are_independent_per_bucket():
    """У authorize и token — свои счётчики."""
    limiter = FixedWindowLimiter(per_minute=1, per_day=100)
    now = 1_000_000.0
    assert limiter.check("authorize", "1.2.3.4", now=now)[0] is True
    assert limiter.check("authorize", "1.2.3.4", now=now)[0] is False
    assert limiter.check("token", "1.2.3.4", now=now)[0] is True


def test_windows_are_independent_per_ip():
    """У разных IP — свои счётчики."""
    limiter = FixedWindowLimiter(per_minute=1, per_day=100)
    now = 1_000_000.0
    assert limiter.check("authorize", "1.2.3.4", now=now)[0] is True
    assert limiter.check("authorize", "5.6.7.8", now=now)[0] is True


def test_minute_window_resets():
    """Через минуту окно сдвигается и лимит снова доступен."""
    limiter = FixedWindowLimiter(per_minute=1, per_day=100)
    now = 1_000_000.0
    assert limiter.check("authorize", "1.2.3.4", now=now)[0] is True
    assert limiter.check("authorize", "1.2.3.4", now=now)[0] is False
    assert limiter.check("authorize", "1.2.3.4", now=now + 61)[0] is True


def test_daily_limit():
    """Суточное окно ограничивает отдельно от минутного."""
    limiter = FixedWindowLimiter(per_minute=100, per_day=2)
    now = 1_000_000.0
    assert limiter.check("token", "1.2.3.4", now=now)[0] is True
    assert limiter.check("token", "1.2.3.4", now=now + 61)[0] is True
    allowed, retry = limiter.check("token", "1.2.3.4", now=now + 122)
    assert allowed is False
    assert retry > 0


def test_default_limits_match_legacy_values():
    """Канонические лимиты — 30 в минуту и 2000 в сутки (как в Сарафане)."""
    from app.config import get_rate_per_day, get_rate_per_min

    assert get_rate_per_min() == 30
    assert get_rate_per_day() == 2000


def test_stale_minute_counters_are_pruned():
    """Минутные счётчики вычищаются — память процесса не растёт вечно.

    Порог подчистки — 2048 записей; дальше протухшие окна уходят. Протухшим
    считается счётчик, окно которого прошло: минутный — через минуту, суточный
    — через сутки. Прежде порог был один на все (сутки), и минутные счётчики
    не вычищались никогда: на каждый новый IP оставалась запись навсегда.
    """
    limiter = FixedWindowLimiter(per_minute=100, per_day=100)
    now = 1_000_000.0
    for i in range(2100):
        limiter.check("authorize", f"10.0.0.{i}", now=now)

    minute_keys = [key for key in limiter._counters if key.startswith("m:")]
    assert len(minute_keys) == 2100

    # Через две минуты минутные окна истекли — их счётчики больше не нужны.
    limiter.check("authorize", "10.0.1.1", now=now + 121)
    minute_keys = [key for key in limiter._counters if key.startswith("m:")]
    assert len(minute_keys) < 2100

    # Суточные окна ещё живы — их счётчики остаются на месте.
    day_keys = [key for key in limiter._counters if key.startswith("d:")]
    assert len(day_keys) == 2101


def test_stale_counters_are_pruned_on_denied_requests():
    """Подчистка идёт и по пути ОТКАЗА — иначе память растёт под атакой.

    Причина (промт КАРМАНА #446): подчистка стояла в конце ``check`` — то есть
    только на разрешённом запросе. Когда лимит исчерпан (а исчерпывается он
    именно под атакой), ни один запрос до подчистки не доходил: память
    процесса росла по каждому новому IP вечно.
    """
    limiter = FixedWindowLimiter(per_minute=1, per_day=1)
    now = 1_000_000.0

    # Первый запрос проходит, второй — отказ (исчерпан и минутной, и суточный).
    assert limiter.check("authorize", "10.0.0.1", now=now)[0] is True
    assert limiter.check("authorize", "10.0.0.1", now=now)[0] is False

    # Наполняем память записями и смотрим, что подчистка дойдёт до отказа.
    for i in range(2100):
        limiter.check("authorize", f"10.0.1.{i}", now=now)

    minute_keys = [key for key in limiter._counters if key.startswith("m:")]
    assert len(minute_keys) == 2101

    # Через две минуты минутные окна истекли. Отказ по лимиту — тоже повод
    # подчистить: раньше подчистка на этом пути не выполнялась вовсе.
    assert limiter.check("authorize", "10.0.0.1", now=now + 121)[0] is False
    minute_keys = [key for key in limiter._counters if key.startswith("m:")]
    assert len(minute_keys) < 2101
