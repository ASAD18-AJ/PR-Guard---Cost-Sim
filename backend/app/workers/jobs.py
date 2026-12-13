import asyncio
import json
import logging

import httpx
from arq import Retry, cron
from arq.connections import RedisSettings
from redis.exceptions import LockNotOwnedError
from sqlalchemy import select, update
from unidiff.errors import UnidiffParseError

from app.core.config import get_settings
from app.core.database import Session, engine
from app.models import Finding, PRAnalysis, Repository, User
from app.models.entities import AnalysisStatus
from app.services.analyzer_service import HIGH_RISK, analyze
from app.services.github import DiffTooLarge, GitHub
from app.services.repositories import find_repository as lookup_repository
from app.services.repositories import github_creation_date, is_monitored, upsert_repositories
from app.services.scanner import redact
from app.services.slash_commands import SlashCommand, command_result, format_reply

logger = logging.getLogger(__name__)
MAX_TRIES = 5
MAX_QUEUE_TRIES = 10


async def startup(context: dict) -> None:
    context["http"] = httpx.AsyncClient(timeout=20, follow_redirects=False)
    context["github"] = GitHub(context["http"], get_settings())


async def shutdown(context: dict) -> None:
    await context["http"].aclose()
    await engine.dispose()


def retryable(error: Exception) -> bool:
    if isinstance(error, httpx.HTTPStatusError):
        response = error.response
        return response.status_code >= 500 or response.status_code == 429 or (
            response.status_code == 403
            and ("retry-after" in response.headers or response.headers.get("x-ratelimit-remaining") == "0")
        )
    return not isinstance(error, (DiffTooLarge, UnidiffParseError, ValueError, KeyError))


async def reconcile_installation(github: GitHub, installation_id: int) -> None:
    try:
        response = await github.request("GET", f"/app/installations/{installation_id}", github.app_token())
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code != 404:
            raise
        async with Session.begin() as session:
            await session.execute(update(Repository).where(
                Repository.installation_id == installation_id,
            ).values(installation_available=False))
        return
    installation = response.json()
    if installation.get("suspended_at"):
        async with Session.begin() as session:
            await session.execute(update(Repository).where(
                Repository.installation_id == installation_id,
            ).values(installation_available=False))
        return
    repos = await github.installation_repositories(installation_id)
    ids = {repo["id"] for repo in repos}
    async with Session.begin() as session:
        account = installation.get("account") or {}
        if account.get("type") == "User":
            owner = await session.scalar(select(User.id).where(User.github_id == account["id"]))
            if owner is not None:
                await upsert_repositories(session, owner, installation_id, repos)
        await session.execute(
            update(Repository).where(Repository.installation_id == installation_id,
                                     Repository.github_repo_id.not_in(ids))
            .values(installation_available=False)
        )
        for repo in sorted(repos, key=lambda item: item["id"]):
            changes = {"installation_available": True, "full_name": repo["full_name"]}
            if (created_at := github_creation_date(repo)) is not None:
                changes["github_created_at"] = created_at
            await session.execute(update(Repository).where(
                Repository.installation_id == installation_id, Repository.github_repo_id == repo["id"],
            ).values(**changes))


async def sync_installation(context: dict, installation_id: int, action: str) -> None:
    lock = context["redis"].lock(f"prguard:installation:{installation_id}", timeout=270)
    if not await lock.acquire(blocking=False):
        raise Retry(defer=min(60, 5 * context["job_try"]))
    try:
        async with asyncio.timeout(220):
            await reconcile_installation(context["github"], installation_id)
    except Exception as error:
        logger.warning("Installation sync failed for %s %s (%s)", installation_id, action, type(error).__name__)
        if retryable(error) and context["job_try"] < MAX_TRIES:
            raise Retry(defer=2 ** context["job_try"] * 3) from None
        raise RuntimeError("Installation sync failed") from None
    finally:
        try:
            await lock.release()
        except LockNotOwnedError:
            logger.warning("Installation lock expired for %s", installation_id)


async def backfill_repository_dates(context: dict) -> None:
    github = context["github"]
    if not github.settings.github_app_id:
        return
    needs_date = (
        Repository.github_created_at.is_(None), Repository.installation_available, Repository.owner_authorized,
    )
    async with Session() as session:
        installations = (await session.scalars(
            select(Repository.installation_id).where(*needs_date).distinct()
        )).all()
    for installation_id in installations:
        try:
            repos = await github.installation_repositories(installation_id)
        except httpx.HTTPError:
            logger.warning("Repository creation dates could not be synced for installation %s", installation_id)
            continue
        async with Session.begin() as session:
            for repo in sorted(repos, key=lambda item: item["id"]):
                if (created_at := github_creation_date(repo)) is not None:
                    await session.execute(update(Repository).where(
                        *needs_date, Repository.installation_id == installation_id, Repository.github_repo_id == repo["id"],
                    ).values(github_created_at=created_at))


async def find_repository(github_id: int, installation_id: int) -> Repository | None:
    async with Session() as session:
        return await lookup_repository(session, github_id, installation_id)


async def active_revision(session, repo: Repository, number: int, sha: str) -> PRAnalysis | None:
    return await session.scalar(select(PRAnalysis).where(
        PRAnalysis.repo_id == repo.id, PRAnalysis.pr_number == number, PRAnalysis.commit_sha == sha,
    ))


async def review_pull(
    github: GitHub, repo: Repository, full_name: str, number: int, sha: str, title: str,
) -> None:
    settings = get_settings()
    async with Session() as session:
        analysis = await active_revision(session, repo, number, sha)
        if analysis is None:
            analysis = PRAnalysis(repo_id=repo.id, pr_number=number, commit_sha=sha, pr_title=redact(title)[:512])
            session.add(analysis)
        if analysis.status == AnalysisStatus.FAILED:
            analysis.status = AnalysisStatus.PENDING
            analysis.summary_markdown = ""
        await session.commit()

        token = await github.installation_token(repo.installation_id, repo.github_repo_id)
        pull = await github.pull(full_name, number, token)
        if pull["head"]["sha"] != sha:
            if analysis.status != AnalysisStatus.COMPLETED:
                analysis.status = AnalysisStatus.FAILED
                analysis.summary_markdown = "This revision was superseded before analysis could finish."
                await session.commit()
            return

        if analysis.status != AnalysisStatus.COMPLETED:
            diff = await github.pull_diff(full_name, number, token)
            # The diff endpoint serves the current PR head. Discard any diff fetched during a push.
            if (await github.pull(full_name, number, token))["head"]["sha"] != sha:
                analysis.status = AnalysisStatus.FAILED
                analysis.summary_markdown = "This revision was superseded while its diff was being fetched."
                await session.commit()
                return

            async def source(path: str) -> str | None:
                return await github.file_text(full_name, path, sha, token)

            result = await analyze(diff, sha, repo.daily_request_estimate, settings, source, pull.get("changed_files"))
            analysis.pr_title = redact(pull.get("title", title))[:512]
            analysis.status = AnalysisStatus.COMPLETED
            analysis.risk_score = result.risk_score
            analysis.estimated_monthly_cost_delta = result.cost_delta
            analysis.summary_markdown = result.summary_markdown
            analysis.flagged_diff = result.flagged_diff
            analysis.review_comments = result.inline_comments
            session.add_all([
                Finding(
                    analysis_id=analysis.id, category=item.signal.category, severity=item.signal.severity,
                    file_path=redact(item.signal.file_path)[:1024], line_number=item.signal.line_number,
                    explanation=item.explanation, suggested_fix_diff=item.suggested_fix_diff,
                )
                for item in result.findings
            ])
            await session.commit()

        current_repo = await find_repository(repo.github_repo_id, repo.installation_id)
        if current_repo is None or not is_monitored(current_repo):
            return
        if (await github.pull(full_name, number, token))["head"]["sha"] != sha:
            return
        if not analysis.comment_published:
            summary, requested_changes = await github.publish_review(
                full_name, number, sha, token, analysis.summary_markdown, analysis.review_comments,
                request_changes=current_repo.merge_gate_enabled and analysis.risk_score >= HIGH_RISK,
            )
            analysis.summary_markdown = summary
            analysis.comment_published = True
            analysis.risk_gate_failed = requested_changes
            await session.commit()
        if settings.github_risk_gate_enabled and not analysis.risk_gate_published:
            failed = analysis.risk_score >= HIGH_RISK
            await github.publish_gate(full_name, sha, token, failed, f"{settings.app_origin}/dashboard/analyses/{analysis.id}")
            analysis.risk_gate_failed = analysis.risk_gate_failed or failed
            analysis.risk_gate_published = True
            await session.commit()
        if current_repo.full_name != full_name:
            await session.execute(update(Repository).where(
                Repository.id == current_repo.id, Repository.installation_id == repo.installation_id,
                Repository.full_name == current_repo.full_name,
            ).values(full_name=full_name))
            await session.commit()


async def process_pull(
    context: dict, installation_id: int, github_id: int, number: int, sha: str, full_name: str, title: str,
) -> None:
    lock = context["redis"].lock(f"prguard:pull:{github_id}:{number}", timeout=270)
    if not await lock.acquire(blocking=False):
        raise Retry(defer=min(60, 10 * context["job_try"]))
    repo = None
    try:
        async with asyncio.timeout(220):
            github = context["github"]
            repo = await find_repository(github_id, installation_id)
            if repo is None and context["job_try"] < 3:
                # Installation webhooks and PR deliveries can reach different workers out of order.
                raise Retry(defer=15)
            if repo is None or not is_monitored(repo):
                return
            await review_pull(github, repo, full_name, number, sha, title)
    except Retry:
        raise
    except Exception as error:
        logger.warning("PR analysis failed for repository %s PR %s (%s)", github_id, number, type(error).__name__)
        if retryable(error) and context["job_try"] < MAX_TRIES:
            raise Retry(defer=2 ** context["job_try"] * 3) from None
        if repo is not None:
            async with Session.begin() as session:
                analysis = await active_revision(session, repo, number, sha)
                if analysis is not None and analysis.status == AnalysisStatus.PENDING:
                    analysis.status = AnalysisStatus.FAILED
                    analysis.summary_markdown = (
                        "GitHub returned a diff beyond the configured analysis size limit."
                        if isinstance(error, DiffTooLarge)
                        else "This pull request could not be analyzed. Check GitHub App access and worker logs."
                    )
        raise RuntimeError("Pull request processing failed") from None
    finally:
        try:
            await lock.release()
        except LockNotOwnedError:
            logger.warning("PR lock expired for repository %s PR %s", github_id, number)


async def run_slash_command_job(
    context: dict, repo_full_name: str, installation_id: int, pr_number: int,
    command: str, comment_author: str, comment_id: int, github_id: int,
) -> None:
    lock = context["redis"].lock(f"prguard:slash:{github_id}:{comment_id}", timeout=260)
    if not await lock.acquire(blocking=False):
        raise Retry(defer=min(60, 5 * context["job_try"]))
    try:
        async with asyncio.timeout(220):
            repo = await find_repository(github_id, installation_id)
            if not is_monitored(repo):
                return
            github = context["github"]
            token = await github.installation_token(installation_id, github_id)
            if await github.slash_reply_exists(repo_full_name, pr_number, comment_id, token):
                return
            requested_command = SlashCommand(command)
            sha, body = await command_result(github, repo_full_name, pr_number, token, requested_command)
            if is_monitored(await find_repository(github_id, installation_id)):
                await github.post_slash_reply(
                    repo_full_name, pr_number, comment_id, token,
                    format_reply(requested_command, comment_author, comment_id, sha, body),
                )
    except Exception as error:
        logger.warning("Slash command failed for repository %s comment %s (%s)", github_id, comment_id, type(error).__name__)
        if retryable(error) and context["job_try"] < MAX_TRIES:
            raise Retry(defer=2 ** context["job_try"] * 3) from None
        raise RuntimeError("Slash command processing failed") from None
    finally:
        try:
            await lock.release()
        except LockNotOwnedError:
            logger.warning("Slash command lock expired for comment %s", comment_id)


class WorkerSettings:
    functions = [process_pull, sync_installation, run_slash_command_job]
    cron_jobs = [cron(backfill_repository_dates, minute=17, run_at_startup=True)]
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    on_startup = startup
    on_shutdown = shutdown
    max_jobs = 8
    max_tries = MAX_QUEUE_TRIES
    job_timeout = 240
    job_completion_wait = 25
    health_check_interval = 10
    job_serializer = staticmethod(lambda value: json.dumps(value).encode())
    job_deserializer = staticmethod(json.loads)
    keep_result = 300
    log_results = False
