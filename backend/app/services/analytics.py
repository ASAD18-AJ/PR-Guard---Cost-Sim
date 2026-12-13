from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import case, cast, Date, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import PRAnalysis, Repository
from app.models.entities import AnalysisStatus
from app.schemas.dashboard import Metrics, TrendPoint
from app.services.analyzer_service import HIGH_RISK


async def repository_metrics(
    session: AsyncSession, owner_id: UUID, repo_id: UUID | None = None,
    *, period: tuple[datetime, datetime] | None = None,
) -> dict[UUID, Metrics]:
    statement = (
        select(
            PRAnalysis.repo_id, PRAnalysis.risk_score, PRAnalysis.estimated_monthly_cost_delta,
            PRAnalysis.risk_gate_failed,
            func.row_number().over(
                partition_by=(PRAnalysis.repo_id, PRAnalysis.pr_number),
                order_by=(PRAnalysis.created_at.desc(), PRAnalysis.id.desc()),
            ).label("revision_rank"),
        )
        .join(Repository, PRAnalysis.repo_id == Repository.id)
        .where(Repository.user_id == owner_id, Repository.owner_authorized, PRAnalysis.status == AnalysisStatus.COMPLETED)
    )
    if repo_id is not None:
        statement = statement.where(PRAnalysis.repo_id == repo_id)
    if period is not None:
        start, end = period
        statement = statement.where(PRAnalysis.created_at >= start, PRAnalysis.created_at < end)
    latest = statement.subquery()
    rows = await session.execute(
        select(
            latest.c.repo_id, func.count(),
            func.count().filter(latest.c.risk_score >= HIGH_RISK),
            func.count().filter(latest.c.risk_gate_failed),
            func.coalesce(func.sum(case((latest.c.estimated_monthly_cost_delta < 0,
                                       -latest.c.estimated_monthly_cost_delta), else_=0)), 0),
            func.coalesce(func.sum(case((latest.c.estimated_monthly_cost_delta > 0,
                                       latest.c.estimated_monthly_cost_delta), else_=0)), 0),
        )
        .where(latest.c.revision_rank == 1)
        .group_by(latest.c.repo_id)
    )
    return {
        id_: Metrics(scanned=count, high_risk=high, high_risk_blocked=blocked,
                     estimated_monthly_cost_saved=saved, estimated_monthly_cost_increase=increase)
        for id_, count, high, blocked, saved, increase in rows
    }


async def repository_trend(session: AsyncSession, repo_id: UUID, days: int) -> list[TrendPoint]:
    start = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=days - 1)
    date = cast(func.timezone("UTC", PRAnalysis.created_at), Date)
    revisions = (
        select(
            date.label("day"), PRAnalysis.risk_score, PRAnalysis.estimated_monthly_cost_delta,
            func.row_number().over(
                partition_by=(date, PRAnalysis.pr_number),
                order_by=(PRAnalysis.created_at.desc(), PRAnalysis.id.desc()),
            ).label("revision_rank"),
        )
        .where(PRAnalysis.repo_id == repo_id, PRAnalysis.status == AnalysisStatus.COMPLETED,
               PRAnalysis.created_at >= start)
        .subquery()
    )
    rows = await session.execute(
        select(revisions.c.day, func.avg(revisions.c.risk_score), func.sum(revisions.c.estimated_monthly_cost_delta))
        .where(revisions.c.revision_rank == 1)
        .group_by(revisions.c.day)
        .order_by(revisions.c.day)
    )
    return [TrendPoint(date=day.isoformat(), risk_score=round(float(risk), 1), cost_delta=cost)
            for day, risk, cost in rows]
