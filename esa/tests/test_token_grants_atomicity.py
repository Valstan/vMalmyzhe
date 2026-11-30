"""Атомарность выдачи токенов: одноразовый код и ротация refresh.

Дефект (промт КАРМАНА #400): и код авторизации, и refresh-токен гасились по
схеме «прочитал поле → записал поле». Между чтением и записью два параллельных
запроса успевали пройти проверку, и:

* код «одноразовый» выдавал токены дважды;
* ротация refresh-токена оставляла в одной family два действующих токена —
  то есть ровно то, от чего ротация и reuse-detection защищают.

Проверка — на трёх уровнях: сам примитив «забрать можно только один раз»,
условный UPDATE в самом обмене (а не «прочитал-записал») и граница срока
(``expires_at`` — момент, в который токен УЖЕ мёртв).
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from authlib.oauth2.rfc7636 import create_s256_code_challenge
from sqlalchemy import event, select

from app.clock import utcnow
from app.db import get_engine
from app.models import OAuthAuthCode, OAuthRefreshToken
from app.oidc import service
from app.oidc.service import OidcError

REDIRECT = "https://client.example/cb"


async def _issue(session, user, client, **kwargs) -> str:
    """Выдать код с дефолтами (PKCE S256)."""
    params = {
        "client": client,
        "user": user,
        "redirect_uri": REDIRECT,
        "scope": "openid profile",
        "code_challenge": create_s256_code_challenge("verifier-1"),
        "code_challenge_method": "S256",
        "nonce": None,
    }
    params.update(kwargs)
    return await service.issue_auth_code(session, **params)


async def _exchange(session, client, raw):
    return await service.exchange_code(
        session,
        client=client,
        raw_code=raw,
        redirect_uri=REDIRECT,
        code_verifier="verifier-1",
    )


def _capture_statements():
    """Собрать SQL-команды, уходящие в базу во время блока."""
    statements: list[str] = []
    # Слушатель — на sync_engine: асинхронные события SQLAlchemy не умеет.
    engine = get_engine().sync_engine

    def _listener(conn, cursor, statement, parameters, context, executemany):
        statements.append(" ".join(statement.split()))

    event.listen(engine, "before_cursor_execute", _listener)
    return engine, statements, _listener


# ---------------------------------------------------------------------------
# Примитив «забрать»
# ---------------------------------------------------------------------------


async def test_auth_code_can_be_claimed_only_once(session, make_user, make_oauth_client):
    """Код забирается один раз: второй claim — уже не ours."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    row = (
        await session.execute(
            select(OAuthAuthCode).where(
                OAuthAuthCode.code_hash == service._sha256(raw)
            )
        )
    ).scalar_one()

    assert await service.claim_auth_code(session, row.id) is True
    assert await service.claim_auth_code(session, row.id) is False


async def test_refresh_token_can_be_claimed_only_once(session, make_user, make_oauth_client):
    """Refresh-токен гасится один раз: вторая попытка — уже погашен."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    bundle = await _exchange(session, client, raw)
    row = (
        await session.execute(
            select(OAuthRefreshToken).where(
                OAuthRefreshToken.token_hash == service._sha256(bundle.refresh_token)
            )
        )
    ).scalar_one()

    assert await service.claim_refresh_token(session, row.id) is True
    assert await service.claim_refresh_token(session, row.id) is False


# ---------------------------------------------------------------------------
# Место вызова: условный UPDATE, а не «прочитал → записал»
# ---------------------------------------------------------------------------


async def test_code_exchange_claims_code_by_one_conditional_update(
    session, make_user, make_oauth_client
):
    """Обмен кода — ОДИН UPDATE с условием «used_at IS NULL»."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)

    engine, statements, listener = _capture_statements()
    try:
        await _exchange(session, client, raw)
    finally:
        event.remove(engine, "before_cursor_execute", listener)

    claims = [s for s in statements if s.upper().startswith("UPDATE OAUTH_AUTH_CODES")]
    assert len(claims) == 1, claims
    assert "USED_AT IS NULL" in claims[0].upper(), claims[0]


async def test_refresh_rotation_claims_token_by_one_conditional_update(
    session, make_user, make_oauth_client
):
    """Ротация refresh — ОДИН UPDATE с условием «revoked_at IS NULL»."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    bundle = await _exchange(session, client, raw)

    engine, statements, listener = _capture_statements()
    try:
        await service.refresh_grant(session, client=client, raw_refresh=bundle.refresh_token)
    finally:
        event.remove(engine, "before_cursor_execute", listener)

    claims = [s for s in statements if s.upper().startswith("UPDATE OAUTH_REFRESH_TOKENS")]
    assert len(claims) == 1, claims
    assert "REVOKED_AT IS NULL" in claims[0].upper(), claims[0]


async def test_code_already_claimed_is_refused(session, make_user, make_oauth_client):
    """Код, который забрали (в том числе параллельный запрос), — отказ."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    row = (
        await session.execute(
            select(OAuthAuthCode).where(
                OAuthAuthCode.code_hash == service._sha256(raw)
            )
        )
    ).scalar_one()
    # «Параллельный запрос» забрал код — наш обмен приходит вторым.
    assert await service.claim_auth_code(session, row.id) is True

    with pytest.raises(OidcError) as exc:
        await _exchange(session, client, raw)
    assert exc.value.error == "invalid_grant"
    assert "already used" in exc.value.description


async def test_refresh_token_already_rotated_is_refused(session, make_user, make_oauth_client):
    """Токен, который уже погасили (параллельный запрос), — отказ и гашение family."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    bundle = await _exchange(session, client, raw)
    row = (
        await session.execute(
            select(OAuthRefreshToken).where(
                OAuthRefreshToken.token_hash == service._sha256(bundle.refresh_token)
            )
        )
    ).scalar_one()
    assert await service.claim_refresh_token(session, row.id) is True

    with pytest.raises(OidcError) as exc:
        await service.refresh_grant(session, client=client, raw_refresh=bundle.refresh_token)
    assert exc.value.error == "invalid_grant"
    assert "reuse" in exc.value.description


# ---------------------------------------------------------------------------
# Граница срока
# ---------------------------------------------------------------------------


async def test_code_dies_exactly_at_expires_at(session, make_user, make_oauth_client, monkeypatch):
    """``expires_at`` — момент, в который код УЖЕ мёртв (не «ещё жив»)."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    row = (
        await session.execute(
            select(OAuthAuthCode).where(
                OAuthAuthCode.code_hash == service._sha256(raw)
            )
        )
    ).scalar_one()
    moment = row.expires_at
    # Ровно на границе срока код уже мёртв.
    monkeypatch.setattr(service, "_utcnow", lambda: moment)

    with pytest.raises(OidcError) as exc:
        await _exchange(session, client, raw)
    assert exc.value.error == "invalid_grant"
    assert "expired" in exc.value.description


async def test_refresh_token_dies_exactly_at_expires_at(
    session, make_user, make_oauth_client, monkeypatch
):
    """То же для refresh-токена: на границе срока он уже мёртв."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    bundle = await _exchange(session, client, raw)
    row = (
        await session.execute(
            select(OAuthRefreshToken).where(
                OAuthRefreshToken.token_hash == service._sha256(bundle.refresh_token)
            )
        )
    ).scalar_one()
    moment = row.expires_at
    monkeypatch.setattr(service, "_utcnow", lambda: moment)

    with pytest.raises(OidcError) as exc:
        await service.refresh_grant(session, client=client, raw_refresh=bundle.refresh_token)
    assert exc.value.error == "invalid_grant"
    assert "expired" in exc.value.description


async def test_code_lives_right_before_expires_at(
    session, make_user, make_oauth_client, monkeypatch
):
    """За секунду до срока код ещё жив (граница не съехала в сторону отказа)."""
    user = await make_user()
    client = await make_oauth_client(is_confidential=False)
    raw = await _issue(session, user, client)
    row = (
        await session.execute(
            select(OAuthAuthCode).where(
                OAuthAuthCode.code_hash == service._sha256(raw)
            )
        )
    ).scalar_one()
    monkeypatch.setattr(service, "_utcnow", lambda: row.expires_at - timedelta(seconds=1))

    bundle = await _exchange(session, client, raw)
    assert bundle.access_token
