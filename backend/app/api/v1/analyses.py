import time
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.auth import CurrentUser, Db
from app.core.config import get_settings
from app.models import PRAnalysis, Repository
from app.models.entities import AnalysisStatus
from app.schemas.dashboard import AnalysisDetail, AnalysisRead, FindingRead, RepositoryRead, TestGenerationRequest
from app.services.test_generation import stream_tests, test_context

router = APIRouter(prefix="/analyses", tags=["analyses"])


async def owned_analysis(analysis_id: UUID, session: Db, user: CurrentUser) -> AnalysisDetail:
    match = (await session.execute(
        select(PRAnalysis, Repository).join(Repository, PRAnalysis.repo_id == Repository.id)
        .options(selectinload(PRAnalysis.findings))
        .where(PRAnalysis.id == analysis_id, Repository.user_id == user.id, Repository.owner_authorized)
    )).one_or_none()
    if match is None:
        raise HTTPException(404, "Analysis was not found")
    analysis, repo = match
    return AnalysisDetail(
        **AnalysisRead.model_validate(analysis).model_dump(),
        repository=RepositoryRead.model_validate(repo),
        summary_markdown=analysis.summary_markdown, flagged_diff=analysis.flagged_diff,
        findings=[FindingRead.model_validate(finding) for finding in analysis.findings],
    )


@router.get("/{analysis_id}", response_model=AnalysisDetail)
async def detail(analysis_id: UUID, session: Db, user: CurrentUser):
    analysis = await owned_analysis(analysis_id, session, user)
    analysis.test_generation_unavailable_reason = test_context(analysis).unavailable_reason
    return analysis


@router.post("/{analysis_id}/generate-tests", responses={200: {"content": {"text/event-stream": {}}}})
async def generate_tests(
    analysis_id: UUID, payload: TestGenerationRequest, request: Request, session: Db, user: CurrentUser,
):
    analysis = await owned_analysis(analysis_id, session, user)
    if analysis.status != AnalysisStatus.COMPLETED:
        raise HTTPException(409, "Wait for a completed analysis")
    context = test_context(analysis)
    if context.unavailable_reason:
        raise HTTPException(422, context.unavailable_reason)
    settings = get_settings()
    if not settings.openai_api_key.get_secret_value():
        raise HTTPException(503, "Test generation requires OpenAI configuration")
    key = f"prguard:tests:{user.id}:{int(time.time()) // 60}"
    async with request.app.state.redis.pipeline(transaction=True) as pipeline:
        count, _ = await pipeline.incr(key).expire(key, 120).execute()
    if count > settings.test_requests_per_minute:
        raise HTTPException(429, "Test generation rate limit reached", headers={"Retry-After": "60"})
    await session.close()
    return StreamingResponse(
        stream_tests(settings, context, payload.language),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no"},
    )
