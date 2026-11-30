"""Единый ответ на «отказ операции с аккаунтом».

Зачем. Сервис различает ПРИЧИНУ отказа (инвайт не введён / инвайт неверный /
логин занят), а транспорт collapses их в один HTTP-код 403. Портал по коду
ответа показывал человеку «Неверный инвайт-код.» даже когда код просто не был
введён, — то есть говорил неправду.

Поэтому у каждой ошибки аккаунта есть машинный код (``AccountError.code``), а
тело отказа содержит и человекочитаемый ``detail``, и код. Клиенты, которые
читают только ``detail`` и статус, работают как раньше; портал читает ``code``.

Одно место на оба пути регистрации (публичный ``/api/auth/register`` и
внутренний ``/internal/auth/register``).
"""

from __future__ import annotations

from fastapi.responses import JSONResponse

from ..accounts import AccountError


def account_error_response(error: AccountError) -> JSONResponse:
    """Ответ с кодом ответа, человекочитаемым текстом и машинным кодом."""
    return JSONResponse(
        {"detail": str(error), "code": error.code},
        status_code=error.status_code,
    )
