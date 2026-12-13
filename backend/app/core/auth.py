import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import Session
from app.models import User

SESSION_COOKIE = "prguard_session"
ISSUER = "prguard"
bearer = HTTPBearer(auto_error=False)


async def database():
    async with Session() as session:
        yield session


Db = Annotated[AsyncSession, Depends(database)]


def encode_token(audience: str, expires: timedelta, extra: dict) -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {"iss": ISSUER, "aud": audience, "iat": now, "exp": now + expires, **extra},
        get_settings().jwt_secret.get_secret_value(), algorithm="HS256",
    )


def decode_token(token: str, audience: str) -> dict:
    return jwt.decode(
        token, get_settings().jwt_secret.get_secret_value(), algorithms=["HS256"],
        issuer=ISSUER, audience=audience,
        options={"require": ["exp", "iss", "aud", "iat"]},
    )


async def issue_session(request: Request, user: User, github_token: str) -> str:
    duration = timedelta(minutes=get_settings().session_minutes)
    session_id = str(uuid.uuid4())
    await request.app.state.redis.setex(f"prguard:github-session:{session_id}", duration, github_token)
    await request.app.state.redis.setex(f"prguard:session:{session_id}", duration, str(user.id))
    return encode_token("access", duration, {"sub": str(user.id), "jti": session_id})


async def session_user(
    request: Request, session: Db,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> User | None:
    token = credentials.credentials if credentials else request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    if credentials is None and request.method not in {"GET", "HEAD", "OPTIONS"}:
        if request.headers.get("Origin") != get_settings().app_origin:
            raise HTTPException(403, "Invalid request origin")
    try:
        payload = decode_token(token, "access")
        user_id = uuid.UUID(payload["sub"])
        session_id = uuid.UUID(payload["jti"])
    except (jwt.InvalidTokenError, KeyError, ValueError):
        return None
    active_id = await request.app.state.redis.get(f"prguard:session:{session_id}")
    user = await session.get(User, user_id) if active_id == str(user_id).encode() else None
    if user is not None:
        request.state.session_id = session_id
    return user


OptionalUser = Annotated[User | None, Depends(session_user)]


async def current_user(user: OptionalUser) -> User:
    if user is None:
        raise HTTPException(401, "Sign in with GitHub", headers={"WWW-Authenticate": "Bearer"})
    return user


CurrentUser = Annotated[User, Depends(current_user)]
