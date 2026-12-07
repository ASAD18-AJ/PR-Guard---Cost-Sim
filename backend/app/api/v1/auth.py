import base64
import hashlib
import secrets
from datetime import timedelta
from urllib.parse import quote, urlencode

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy.dialects.postgresql import insert

from app.core.auth import SESSION_COOKIE, CurrentUser, Db, decode_token, encode_token, issue_session
from app.core.config import get_settings
from app.models import User
from app.schemas.dashboard import PublicConfig, UserRead
from app.services.repositories import revoke_missing_repositories, upsert_repositories

router = APIRouter(prefix="/auth", tags=["auth"])
STATE_COOKIE = "prguard_oauth"
STATE_TTL = timedelta(minutes=10)
CALLBACK_PATH = "/api/v1/auth/github/callback"


@router.get("/config", response_model=PublicConfig)
async def public_config():
    settings = get_settings()
    install_url = (
        f"https://github.com/apps/{quote(settings.github_app_slug, safe='')}/installations/new"
        if settings.github_app_slug else None
    )
    return PublicConfig(
        oauth_enabled=settings.oauth_enabled, install_url=install_url,
        ai_enabled=bool(settings.openai_api_key.get_secret_value()),
        risk_gate_enabled=settings.github_risk_gate_enabled,
    )


@router.get("/github/login")
@router.get("/github/setup", include_in_schema=False)
async def github_login():
    settings = get_settings()
    if not settings.oauth_enabled:
        raise HTTPException(503, "GitHub OAuth is unavailable")
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    params = urlencode({
        "client_id": settings.github_client_id, "redirect_uri": settings.github_callback_url,
        "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
    })
    response = RedirectResponse(f"https://github.com/login/oauth/authorize?{params}", 302)
    response.set_cookie(
        STATE_COOKIE, encode_token("oauth-state", STATE_TTL, {"state": state, "verifier": verifier}),
        max_age=int(STATE_TTL.total_seconds()), path=CALLBACK_PATH,
        secure=settings.secure_cookies, httponly=True, samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/github/callback")
async def github_callback(
    request: Request, session: Db, code: str = Query("", max_length=2048),
    state: str = Query("", max_length=128),
):
    settings = get_settings()

    def redirect(path: str) -> RedirectResponse:
        response = RedirectResponse(f"{settings.app_origin}{path}", 303)
        response.delete_cookie(STATE_COOKIE, path=CALLBACK_PATH, secure=settings.secure_cookies)
        response.headers["Cache-Control"] = "no-store"
        return response

    try:
        signed = decode_token(request.cookies.get(STATE_COOKIE, ""), "oauth-state")
        if not code or not secrets.compare_digest(state, signed["state"]):
            raise ValueError("OAuth state mismatch")
    except (jwt.InvalidTokenError, KeyError, ValueError, TypeError):
        return redirect("/welcome?login=expired")

    github = request.app.state.github
    try:
        token = await github.exchange_code(code, signed["verifier"])
        profile = (await github.request("GET", "/user", token)).json()
        installations = [
            installation async for installation in github.pages("/user/installations", token, "installations")
            if not installation.get("suspended_at")
        ]
        repositories = {
            installation["id"]: [
                repo async for repo in github.pages(
                    f"/user/installations/{installation['id']}/repositories", token, "repositories",
                )
                if repo.get("permissions", {}).get("admin")
                or (repo.get("owner") or {}).get("id") == profile["id"]
            ]
            for installation in installations
        }
    except (httpx.HTTPError, KeyError, ValueError):
        return redirect("/welcome?login=github")

    statement = insert(User).values(
        github_id=profile["id"], username=profile["login"],
        email=profile.get("email"), avatar_url=profile.get("avatar_url"),
    )
    user = (await session.scalars(statement.on_conflict_do_update(
        index_elements=[User.github_id],
        set_={key: getattr(statement.excluded, key) for key in ("username", "email", "avatar_url")},
    ).returning(User))).one()
    authorized: set[int] = set()
    for installation_id, repos in sorted(repositories.items()):
        authorized.update(await upsert_repositories(session, user.id, installation_id, repos))
    await revoke_missing_repositories(session, user.id, authorized)
    await session.commit()
    response = redirect("/")
    response.set_cookie(
        SESSION_COOKIE, await issue_session(request, user),
        max_age=settings.session_minutes * 60, secure=settings.secure_cookies, httponly=True, samesite="lax",
    )
    return response


@router.get("/me", response_model=UserRead)
async def me(user: CurrentUser, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return user


@router.post("/logout", status_code=204)
async def logout(request: Request, user: CurrentUser):
    await request.app.state.redis.delete(f"prguard:session:{request.state.session_id}")
    response = Response(status_code=204)
    response.delete_cookie(SESSION_COOKIE, secure=get_settings().secure_cookies)
    return response
