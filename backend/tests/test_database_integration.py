import os
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from unittest.mock import AsyncMock
from uuid import uuid4
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.v1.repos import list_repositories
from app.core.auth import SESSION_COOKIE, database, decode_token, encode_token
from app.core.config import get_settings
from app.main import create_app
from app.models import Finding, PRAnalysis, Repository, User
from app.services.repositories import upsert_repositories
from app.workers import jobs

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DATABASE_URL, reason="Set TEST_DATABASE_URL to a migrated test database")
REVISION = "b" * 40


@pytest.fixture
async def database_accounts():
    engine = create_async_engine(TEST_DATABASE_URL)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    def external_id():
        return uuid4().int % (2**63 - 1) or 1

    async with sessions.begin() as session:
        owner = User(github_id=external_id(), username="owner")
        outsider = User(github_id=external_id(), username="other")
        session.add_all([owner, outsider])
        await session.flush()
        repo = Repository(
            user_id=owner.id, github_repo_id=external_id(), full_name="sample/example",
            installation_id=external_id(), daily_request_estimate=250,
        )
        session.add(repo)
    try:
        yield sessions, owner, outsider, repo
    finally:
        async with sessions.begin() as session:
            await session.execute(delete(User).where(User.id.in_([owner.id, outsider.id])))
        await engine.dispose()


async def test_connected_repositories_use_github_creation_dates(database_accounts, monkeypatch):
    sessions, owner, _, repo = database_accounts
    monkeypatch.setattr(jobs, "Session", sessions)
    newest = {"id": repo.github_repo_id - 1, "full_name": "sample/newest", "created_at": "2026-11-28T12:00:00Z"}
    unknown = {"id": repo.github_repo_id - 2, "full_name": "sample/aaa-undated"}
    original = {"id": repo.github_repo_id, "full_name": repo.full_name, "created_at": "2024-01-03T12:00:00Z"}
    latest_pr_at = datetime.now(UTC) - timedelta(hours=1)
    async with sessions.begin() as session:
        await upsert_repositories(session, owner.id, repo.installation_id, [newest, unknown])
        await upsert_repositories(
            session, owner.id, repo.installation_id, [{**newest, "created_at": None}],
        )
        session.add_all([
            PRAnalysis(repo_id=repo.id, pr_number=1, pr_title="Test PR", commit_sha="a" * 40,
                       status="completed", created_at=latest_pr_at - timedelta(days=1)),
            PRAnalysis(repo_id=repo.id, pr_number=1, pr_title="Test PR", commit_sha="b" * 40,
                       status="pending", created_at=latest_pr_at),
            PRAnalysis(repo_id=repo.id, pr_number=2, pr_title="Earlier PR", commit_sha="c" * 40,
                       status="completed", estimated_monthly_cost_delta=-24,
                       created_at=latest_pr_at - timedelta(days=16)),
        ])

    github = SimpleNamespace(
        settings=SimpleNamespace(github_app_id="test"),
        installation_repositories=AsyncMock(return_value=[original, newest, unknown]),
    )
    await jobs.backfill_repository_dates({"github": github})

    async with sessions() as session:
        page = await list_repositories(session, owner)

    first, second, last = page.repositories
    assert first.full_name == newest["full_name"]
    assert first.github_created_at.isoformat() == "2026-11-28T12:00:00+00:00"
    assert first.latest_pr_at is None
    assert second.id == repo.id and second.daily_request_estimate == 250
    assert second.github_created_at.isoformat() == "2024-01-03T12:00:00+00:00"
    assert second.latest_pr_at == latest_pr_at
    assert last.full_name == unknown["full_name"] and last.github_created_at is None
    assert page.metrics.scanned == 2
    assert page.comparison.current.scanned == page.comparison.previous.scanned == 1
    assert page.comparison.current.estimated_monthly_cost_saved == 0
    assert page.comparison.previous.estimated_monthly_cost_saved == 24


@pytest.mark.parametrize("merge_gate", [False, True])
async def test_worker_persists_review_and_dashboard_enforces_ownership(database_accounts, monkeypatch, merge_gate):
    sessions, owner, outsider, repo = database_accounts
    monkeypatch.setattr(jobs, "Session", sessions)
    settings = get_settings().model_copy(update={"github_risk_gate_enabled": True})
    monkeypatch.setattr(jobs, "get_settings", lambda: settings)
    github = AsyncMock()
    github.publish_review.return_value = ("Published review", merge_gate)
    async with sessions.begin() as session:
        (await session.get(Repository, repo.id)).merge_gate_enabled = merge_gate
    github.installation_token.return_value = "test-installation"
    github.pull.return_value = {"head": {"sha": REVISION}, "title": "Update customers", "changed_files": 1}
    github.pull_diff.return_value = (
        "diff --git a/customers.py b/customers.py\n"
        "--- a/customers.py\n+++ b/customers.py\n@@ -1,3 +1,4 @@\n"
        " async def get_all(session, ids):\n"
        "     for id in ids:\n"
        "+        await session.get(Customer, id)\n"
        "         log.info(id)\n"
    )
    github.file_text.return_value = (
        "async def get_all(session, ids):\n"
        "    for id in ids:\n"
        "        await session.get(Customer, id)\n"
        "        log.info(id)\n"
    )
    await jobs.review_pull(github, repo, repo.full_name, 1, REVISION, "Update")
    await jobs.review_pull(github, repo, repo.full_name, 1, REVISION, "Update")
    async with sessions() as session:
        row = (await session.scalars(select(PRAnalysis).where(PRAnalysis.repo_id == repo.id))).one()
        assert await session.scalar(select(func.count()).where(Finding.analysis_id == row.id)) == 1
    assert row.risk_score >= 70 and row.comment_published and row.risk_gate_failed
    github.pull_diff.assert_awaited_once()
    github.publish_gate.assert_awaited_once()
    github.publish_review.assert_awaited_once()
    assert github.publish_review.await_args.args[4].startswith("## PR Guard & Cost Sim")
    assert github.publish_review.await_args.args[5][0]["line"] == 3
    assert github.publish_review.await_args.kwargs["request_changes"] is merge_gate

    app = create_app()

    async def db_override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[database] = db_override
    active_sessions = {}

    def login(user):
        session_id = str(uuid4())
        active_sessions[f"prguard:session:{session_id}"] = str(user.id).encode()
        token = encode_token("access", timedelta(minutes=5), {"sub": str(user.id), "jti": session_id})
        return {"Authorization": f"Bearer {token}"}

    app.state.redis = AsyncMock()
    app.state.redis.get.side_effect = active_sessions.get
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        auth = login(owner)
        response = await client.get("/api/v1/repos", headers=auth)
        assert response.status_code == 200
        assert response.json()["metrics"]["high_risk_blocked"] == 1
        history = await client.get(f"/api/v1/repos/{repo.id}/analyses?high_risk=true", headers=auth)
        assert history.status_code == 200
        assert history.json()["total"] == 1 and len(history.json()["trend"]) == 1
        activity = await client.get("/api/v1/repos/activity", headers=auth)
        assert activity.status_code == 200 and activity.json()[0]["repository_name"] == repo.full_name
        detail = await client.get(f"/api/v1/analyses/{row.id}", headers=auth)
        assert detail.status_code == 200
        assert detail.json()["findings"][0]["category"] == "sql_n_plus_1"
        assert detail.json()["test_generation_unavailable_reason"] is None
        response = await client.patch(f"/api/v1/repos/{repo.id}/settings", headers=auth,
                                      json={"daily_request_estimate": 2000, "is_active": False})
        assert response.status_code == 200 and response.json()["daily_request_estimate"] == 2000
        outsider_auth = login(outsider)
        assert (await client.get(f"/api/v1/analyses/{row.id}", headers=outsider_auth)).status_code == 404
        assert (await client.patch(f"/api/v1/repos/{repo.id}/settings",
                                   headers=outsider_auth, json={"is_active": True})).status_code == 404


@pytest.mark.parametrize("has_repos", [False, True])
async def test_github_oauth_issues_session_only_after_pkce_state_validation(database_accounts, monkeypatch, has_repos):
    sessions, owner, _, repo = database_accounts
    monkeypatch.setenv("GITHUB_CLIENT_ID", "test-app-client")
    monkeypatch.setenv("GITHUB_CLIENT_SECRET", "test-app-secret")
    get_settings.cache_clear()
    app = create_app()
    redis = AsyncMock()
    github = SimpleNamespace(
        exchange_code=AsyncMock(return_value="test-user-token"),
        request=AsyncMock(return_value=httpx.Response(200, json={
            "id": owner.github_id, "login": owner.username,
        })),
    )

    async def pages(path, token, key):
        assert token == "test-user-token"
        if key == "installations":
            yield {"id": repo.installation_id}
        elif key == "repositories" and has_repos:
            yield {"id": repo.github_repo_id, "full_name": repo.full_name, "owner": {"id": owner.github_id}}

    async def db_override():
        async with sessions() as session:
            yield session

    github.pages = pages
    app.state.github = github
    app.state.redis = redis
    app.dependency_overrides[database] = db_override
    settings = get_settings()
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=settings.app_origin) as client:
            guest = await client.get("/api/v1/auth/session")
            assert guest.status_code == 200 and guest.json() is None
            assert guest.headers["cache-control"] == "no-store"
            assert (await client.get("/api/v1/auth/me")).status_code == 401
            config = (await client.get("/api/v1/auth/config")).json()
            assert config["oauth_enabled"] is True
            assert config["oauth_login_url"] == "/api/v1/auth/github/login"
            redirect = await client.get(config["oauth_login_url"])
            assert redirect.status_code == 302
            params = parse_qs(urlsplit(redirect.headers["location"]).query)
            assert params["code_challenge_method"] == ["S256"]
            assert params["redirect_uri"] == [settings.github_callback_url]
            bad = await client.get("/api/v1/auth/github/callback?code=test-code&state=invalid")
            assert bad.headers["location"].endswith("/?login=expired")
            github.exchange_code.assert_not_awaited()
            redirect = await client.get("/api/v1/auth/github/login")
            state = parse_qs(urlsplit(redirect.headers["location"]).query)["state"][0]
            callback = await client.get("/api/v1/auth/github/callback", params={"code": "test-code", "state": state})
            assert callback.status_code == 303
            assert callback.headers["location"] == settings.app_origin + ("/dashboard" if has_repos else "/onboarding")
            token = decode_token(callback.cookies.get(SESSION_COOKIE), "access")
            assert token["sub"] == str(owner.id)
            assert "HttpOnly" in callback.headers["set-cookie"]
            assert github.exchange_code.await_args.args[0] == "test-code"
            assert len(github.exchange_code.await_args.args[1]) >= 43
            redis.get.side_effect = lambda key: b"test-user-token" if key.startswith("prguard:github-session:") else str(owner.id).encode()
            assert (await client.get("/api/v1/auth/me")).json()["username"] == owner.username
            assert (await client.get("/api/v1/auth/session")).json()["username"] == owner.username
            origin = {"Origin": settings.app_origin}
            sync = await client.post("/api/v1/auth/github/sync", headers=origin)
            assert sync.status_code == 200 and sync.json()["connected"] == int(has_repos)
            configuration = await client.post("/api/v1/repos/onboarding", headers=origin, json=[
                {"id": str(repo.id), "is_active": True, "daily_request_estimate": 3200},
            ])
            assert configuration.status_code == (204 if has_repos else 404)
            assert (await client.post("/api/v1/auth/logout")).status_code == 403
            assert (await client.post("/api/v1/auth/logout", headers={"Origin": settings.app_origin})).status_code == 204
            redis.delete.assert_awaited_once_with(
                f"prguard:session:{token['jti']}", f"prguard:github-session:{token['jti']}",
            )
    finally:
        get_settings.cache_clear()
