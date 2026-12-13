import asyncio
import hashlib
import hmac
import json
import logging
import time
from typing import Annotated

import httpx
import jwt
from fastapi import APIRouter, Header, HTTPException, Request, status
from pydantic import BaseModel, Field, ValidationError
from redis.exceptions import RedisError
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import get_settings
from app.core.database import Session
from app.services.repositories import find_repository, is_monitored
from app.services.scanner import redact
from app.services.slash_commands import parse_slash_command

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/webhooks", tags=["github-webhooks"])
PR_ACTIONS = {"opened", "synchronize", "reopened"}
INSTALLATION_ACTIONS = {"created", "deleted", "suspend", "unsuspend", "added", "removed", "new_permissions_accepted"}
GITHUB_ID = Annotated[int, Field(gt=0, le=2**63 - 1, strict=True)]


class Installation(BaseModel):
    id: GITHUB_ID


class WebhookRepo(BaseModel):
    id: GITHUB_ID
    full_name: str = Field(max_length=255, pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


class Head(BaseModel):
    sha: str = Field(pattern=r"^[0-9a-f]{40,64}$")


class PullRequest(BaseModel):
    number: int = Field(gt=0, le=2**31 - 1, strict=True)
    head: Head
    title: str = Field(default="", max_length=512)


class PullDelivery(BaseModel):
    installation: Installation
    repository: WebhookRepo
    pull_request: PullRequest


class InstallationDelivery(BaseModel):
    installation: Installation


class CommentIssue(BaseModel):
    number: int = Field(gt=0, le=2**31 - 1, strict=True)
    pull_request: dict


class CommentUser(BaseModel):
    login: str = Field(max_length=100, pattern=r"^[A-Za-z0-9_-]+$")


class IssueComment(BaseModel):
    id: GITHUB_ID
    user: CommentUser


class CommentDelivery(BaseModel):
    installation: Installation
    repository: WebhookRepo
    issue: CommentIssue
    comment: IssueComment


async def queue_slash_command(request: Request, payload: dict) -> dict:
    ignored = {"accepted": True, "queued": False}
    issue, comment, sender = (payload.get(field) for field in ("issue", "comment", "sender"))
    author = comment.get("user") if isinstance(comment, dict) else None
    if (not isinstance(issue, dict) or not isinstance(issue.get("pull_request"), dict)
            or not isinstance(comment, dict) or not isinstance(sender, dict)
            or sender.get("type") == "Bot" or (isinstance(author, dict) and author.get("type") == "Bot")):
        return ignored
    command = parse_slash_command(comment.get("body"))
    if command is None:
        return ignored

    parsed = CommentDelivery.model_validate(payload)
    repo_id, install_id, comment_id = parsed.repository.id, parsed.installation.id, parsed.comment.id
    full_name = parsed.repository.full_name
    try:
        async with Session() as session:
            repo = await find_repository(session, repo_id, install_id)
    except SQLAlchemyError:
        raise HTTPException(503, "Repository lookup is unavailable") from None
    if not is_monitored(repo):
        return ignored

    redis = request.app.state.redis
    try:
        rate_key = f"prguard:slash-rate:{repo_id}:{int(time.time()) // 60}"
        async with redis.pipeline(transaction=True) as pipeline:
            count, _ = await pipeline.incr(rate_key).expire(rate_key, 120).execute()
        if count > get_settings().slash_commands_per_minute:
            return ignored
        queued = await redis.enqueue_job(
            "run_slash_command_job", full_name, install_id, parsed.issue.number, command.value,
            parsed.comment.user.login, comment_id, repo_id, _job_id=f"gh:slash:{repo_id}:{comment_id}",
        )
    except (RedisError, TimeoutError):
        raise HTTPException(503, "Webhook queue is unavailable") from None
    if queued is None:
        return ignored

    github = request.app.state.github
    try:
        async with asyncio.timeout(2):
            token = await github.installation_token(install_id, repo_id)
            await github.react_to_comment(full_name, comment_id, token)
    except (httpx.HTTPError, TimeoutError, jwt.PyJWTError, OSError, ValueError, KeyError) as error:
        logger.info("Slash command reaction failed for comment %s (%s)", comment_id, type(error).__name__)
    return {"accepted": True, "queued": True}


def valid_signature(secret: str, body: bytes, signature: str) -> bool:
    if not secret or len(signature) != 71 or not signature.isascii():
        return False
    digest = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(f"sha256={digest}", signature)


@router.post("/github", status_code=status.HTTP_202_ACCEPTED)
async def receive_github(
    request: Request,
    signature: Annotated[str, Header(alias="X-Hub-Signature-256")] = "",
    event: Annotated[str, Header(alias="X-GitHub-Event")] = "",
    delivery: Annotated[str, Header(alias="X-GitHub-Delivery", max_length=128)] = "",
):
    settings = get_settings()
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > settings.webhook_max_bytes:
            raise HTTPException(413, "Webhook body is too large")
        body.extend(chunk)
    if not valid_signature(settings.github_webhook_secret.get_secret_value(), body, signature):
        raise HTTPException(401, "Invalid webhook signature")

    try:
        payload = json.loads(body)
    except (ValueError, UnicodeError, RecursionError):
        raise HTTPException(400, "Malformed GitHub payload") from None
    if not isinstance(payload, dict):
        raise HTTPException(400, "Expected a GitHub event object")
    action = payload.get("action")
    if not isinstance(action, str):
        return {"accepted": True, "queued": False}
    try:
        if event == "issue_comment" and action == "created":
            return await queue_slash_command(request, payload)
        if event == "pull_request" and action in PR_ACTIONS:
            parsed = PullDelivery.model_validate(payload)
            job = ("process_pull", parsed.installation.id, parsed.repository.id,
                   parsed.pull_request.number, parsed.pull_request.head.sha, parsed.repository.full_name,
                   redact(parsed.pull_request.title))
        elif event in {"installation", "installation_repositories"} and action in INSTALLATION_ACTIONS:
            parsed = InstallationDelivery.model_validate(payload)
            job = ("sync_installation", parsed.installation.id, action)
        else:
            return {"accepted": True, "queued": False}
    except ValidationError:
        raise HTTPException(400, "Malformed GitHub event fields") from None
    job_id = hashlib.sha256((delivery or event).encode() + b":" + body).hexdigest()
    try:
        queued = await request.app.state.redis.enqueue_job(*job, _job_id=f"gh:{job_id}")
    except (RedisError, TimeoutError):
        raise HTTPException(503, "Webhook queue is unavailable") from None
    return {"accepted": True, "queued": queued is not None}
