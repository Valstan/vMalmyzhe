"""Rate-limit в процессе: fixed-window по IP.

В Сарафане лимиты считались Redis'ом (``GatewayQuota``). В ЕСА Redis'а нет
(сервис маленький и отдельный), поэтому лимитер свой, в памяти процесса.

Осознанное упрощение: **один процесс — один счётчик**. При нескольких
воркерах uvicorn лимит умножается на число воркеров, а при рестарте счётчики
обнуляются. Для входа посетителей (люди, не боты) этого достаточно; если
впереди появится горизонтальное масштабирование — счётчик уедет в Redis.

Счётчик — по паре (окно, IP): минутное окно и суточное окно считаются
независимо, оба ограничивают запрос.
"""

from __future__ import annotations

import threading
import time
from typing import Dict, Optional, Tuple

MINUTE = 60
DAY = 24 * 60 * 60


class FixedWindowLimiter:
    """Fixed-window счётчик по IP: N в минуту и M в сутки.

    ``check`` возвращает ``(allowed, retry_after)``: ``retry_after`` — через
    сколько секунд окно сдвинется (для заголовка ``Retry-After``).
    """

    def __init__(self, per_minute: int = 30, per_day: int = 2000) -> None:
        self.per_minute = per_minute
        self.per_day = per_day
        self._lock = threading.Lock()
        # ключ → (окно_начало, счётчик, окно)
        self._counters: Dict[str, Tuple[float, int, int]] = {}

    def _consume(self, key: str, window: int, limit: int, now: float) -> Tuple[bool, int]:
        start, count, _window = self._counters.get(key, (0.0, 0, window))
        if now - start >= window:
            start, count = now, 0
        if count >= limit:
            return False, int(window - (now - start)) + 1
        self._counters[key] = (start, count + 1, window)
        return True, 0

    def check(self, bucket: str, ip: str, now: Optional[float] = None) -> Tuple[bool, int]:
        """Проверить и израсходовать один запрос.

        ``bucket`` — окно (authorize/token/vk-login/...), ``ip`` — адрес.
        """
        now = time.time() if now is None else now
        with self._lock:
            # Подчистка — ДО ранних выходов (промт КАРМАНА #446). Раньше она
            # стояла в самом конце, то есть только на разрешённом запросе: когда
            # лимит исчерпан (а исчерпывается он именно под атакой), ни один
            # запрос не доходил до подчистки — и память процесса росла по каждому
            # новому IP вечно. На решения лимита подчистка не влияет: протухший
            # счётчик и так сбрасывается при следующем обращении (см. _consume).
            self._prune(now)
            minute_ok, retry = self._consume(f"m:{bucket}:{ip}", MINUTE, self.per_minute, now)
            if not minute_ok:
                return False, retry
            day_ok, retry = self._consume(f"d:{bucket}:{ip}", DAY, self.per_day, now)
            if not day_ok:
                return False, retry
            return True, 0

    def _prune(self, now: float) -> None:
        """Выбросить истёкшие окна (память не должна расти вечно).

        Порог — по СВОЕМУ окну: минутный счётчик протухает через минуту,
        суточный — через сутки. Прежний порог был один на все счётчики (сутки),
        и минутные окна не вычищались НИКОГДА: по каждому новому IP в памяти
        оставалась запись навсегда, а счётчиков было по два на пару «корзина-IP».

        На решения лимита это не влияет: протухший счётчик и так сбрасывается
        при следующем обращении к нему (см. ``_consume``) — то же самое, что
        удалить его заранее.

        Обход по всем счётчикам — только когда их стало много: на горячем пути
        (authorize/token) лишний проход по тысячам записей не нужен.
        """
        if len(self._counters) < 2048:
            return
        stale = [
            key
            for key, (start, _count, window) in self._counters.items()
            if now - start >= window
        ]
        for key in stale:
            self._counters.pop(key, None)

    def reset(self) -> None:
        """Сбросить счётчики (тесты)."""
        with self._lock:
            self._counters.clear()


_limiter: Optional[FixedWindowLimiter] = None
_limiter_lock = threading.Lock()


def get_limiter() -> FixedWindowLimiter:
    """Лимитер процесса (создаётся один раз)."""
    global _limiter
    if _limiter is None:
        with _limiter_lock:
            if _limiter is None:
                from .config import get_rate_per_day, get_rate_per_min

                _limiter = FixedWindowLimiter(get_rate_per_min(), get_rate_per_day())
    return _limiter
