from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Body, HTTPException, Query, Response
from sqlalchemy import func, or_, select

from app.core.auth import CurrentUser, Db
from app.models import PRAnalysis, Repository
from app.models.entities import AnalysisStatus
from app.schemas.dashboard import (
    ActivityRead, AnalysisPage, AnalysisRead, Metrics, MetricsComparison, OnboardingRepository, RepositoryOverview, RepositoryPage, RepositoryRead,
    RepositorySettings,
)
from app.services.analytics import repository_metrics, repository_trend
from app.services.analyzer_service import HIGH_RISK

router = APIRouter(prefix="/repos", tags=["repositories"])


def combined_metrics(by_repo: dict[UUID, Metrics]) -> Metrics:
    return Metrics(**{
        field: sum(getattr(value, field) for value in by_repo.values())
        for field in Metrics.model_fields
    })


async def owned_repository(session: Db, user: CurrentUser, id_: UUID) -> Repository:
    repo = await session.scalar(select(Repository).where(
        Repository.id == id_, Repository.user_id == user.id, Repository.owner_authorized,
    ))
    if repo is None:
        raise HTTPException(404, "Repository was not found")
    return repo


@router.get("", response_model=RepositoryPage)
async def list_repositories(session: Db, user: CurrentUser):
    latest_pr_at = (
        select(PRAnalysis.created_at)
        .where(PRAnalysis.repo_id == Repository.id)
        .order_by(PRAnalysis.created_at.desc())
        .limit(1)
        .scalar_subquery()
    )
    repos = (await session.execute(
        select(Repository, latest_pr_at).where(Repository.user_id == user.id, Repository.owner_authorized)
        .order_by(Repository.github_created_at.desc().nulls_last(), Repository.full_name)
    )).all()
    by_repo = await repository_metrics(session, user.id)
    end = datetime.now(UTC)
    interval = timedelta(days=14)
    boundary = end - interval
    current = await repository_metrics(session, user.id, period=(boundary, end))
    previous = await repository_metrics(session, user.id, period=(boundary - interval, boundary))
    return RepositoryPage(
        repositories=[
            RepositoryOverview(**RepositoryRead.model_validate(repo).model_dump(),
                               metrics=by_repo.get(repo.id, Metrics()), latest_pr_at=latest_activity)
            for repo, latest_activity in repos
        ],
        metrics=combined_metrics(by_repo),
        comparison=MetricsComparison(current=combined_metrics(current), previous=combined_metrics(previous)),
    )


@router.get("/activity", response_model=list[ActivityRead])
async def recent_activity(session: Db, user: CurrentUser):
    rows = await session.execute(
        select(PRAnalysis, Repository.full_name).join(Repository, PRAnalysis.repo_id == Repository.id)
        .where(Repository.user_id == user.id, Repository.owner_authorized)
        .order_by(PRAnalysis.created_at.desc(), PRAnalysis.id.desc())
        .limit(20)
    )
    return [ActivityRead(**AnalysisRead.model_validate(analysis).model_dump(), repository_name=name)
            for analysis, name in rows]


@router.patch("/{repo_id}/settings", response_model=RepositoryRead)
async def update_settings(repo_id: UUID, payload: RepositorySettings, session: Db, user: CurrentUser):
    repo = await owned_repository(session, user, repo_id)
    for name, value in payload.model_dump(exclude_unset=True).items():
        setattr(repo, name, value)
    await session.commit()
    return repo


@router.post("/onboarding", status_code=204)
async def configure_repositories(
    changes: Annotated[list[OnboardingRepository], Body(min_length=1)], session: Db, user: CurrentUser,
):
    by_id = {change.id: change for change in changes}
    if len(by_id) != len(changes):
        raise HTTPException(422, "Each repository can be configured once per request.")
    repos = (await session.scalars(select(Repository).where(
        Repository.id.in_(by_id), Repository.user_id == user.id,
        Repository.owner_authorized, Repository.installation_available,
    ).order_by(Repository.id).with_for_update())).all()
    if len(repos) != len(changes):
        raise HTTPException(404, "A repository is no longer available. Sync repositories and try again.")
    for repo in repos:
        settings = by_id[repo.id]
        repo.is_active = settings.is_active
        repo.daily_request_estimate = settings.daily_request_estimate
    await session.commit()
    return Response(status_code=204)


@router.get("/{repo_id}/analyses", response_model=AnalysisPage)
async def analysis_history(
    repo_id: UUID, session: Db, user: CurrentUser,
    page: int = Query(1, ge=1, le=100_000), page_size: int = Query(20, ge=1, le=100),
    status: AnalysisStatus | None = None, high_risk: bool = False,
    search: str = Query("", max_length=120), days: int = Query(30, ge=7, le=90),
):
    repo = await owned_repository(session, user, repo_id)
    conditions = [PRAnalysis.repo_id == repo.id]
    if status:
        conditions.append(PRAnalysis.status == status)
    if high_risk:
        conditions.extend((PRAnalysis.risk_score >= HIGH_RISK, PRAnalysis.status == AnalysisStatus.COMPLETED))
    if search := search.strip():
        title = PRAnalysis.pr_title.icontains(search, autoescape=True)
        number = search.removeprefix("#")
        if number.isascii() and number.isdecimal() and len(number) <= 10 and int(number) <= 2**31 - 1:
            conditions.append(or_(title, PRAnalysis.pr_number == int(number)))
        else:
            conditions.append(title)
    rows = (await session.scalars(
        select(PRAnalysis).where(*conditions).order_by(PRAnalysis.created_at.desc(), PRAnalysis.id.desc())
        .limit(page_size).offset((page - 1) * page_size)
    )).all()
    total = await session.scalar(select(func.count()).select_from(PRAnalysis).where(*conditions))
    metrics = (await repository_metrics(session, user.id, repo.id)).get(repo.id, Metrics())
    return AnalysisPage(
        repository=RepositoryRead.model_validate(repo), items=[AnalysisRead.model_validate(row) for row in rows],
        total=total, page=page, page_size=page_size, metrics=metrics,
        trend=await repository_trend(session, repo.id, days),
    )
