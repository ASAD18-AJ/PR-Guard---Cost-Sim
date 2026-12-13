from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, DateTime, Enum, ForeignKey, Index,
    Integer, JSON, Numeric, String, Text, UniqueConstraint, false, func, true,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class PlanTier(StrEnum):
    FREE = "free"
    PRO = "pro"


class AnalysisStatus(StrEnum):
    PENDING = "pending"
    COMPLETED = "completed"
    FAILED = "failed"


class Category(StrEnum):
    SQL_N_PLUS_1 = "sql_n_plus_1"
    LLM_COST = "llm_cost"
    BREAKING_API = "breaking_api"
    SECURITY = "security"


class Severity(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


def db_enum(enum: type[StrEnum], name: str) -> Enum:
    return Enum(enum, name=name, values_callable=lambda members: [member.value for member in members])


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    github_id: Mapped[int] = mapped_column(BigInteger, unique=True)
    username: Mapped[str] = mapped_column(String(255))
    email: Mapped[str | None] = mapped_column(String(320))
    avatar_url: Mapped[str | None] = mapped_column(String(2048))
    plan_tier: Mapped[PlanTier] = mapped_column(db_enum(PlanTier, "plan_tier"), server_default="free")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Repository(Base):
    __tablename__ = "repositories"
    __table_args__ = (
        Index("ix_repositories_user_name", "user_id", "full_name"),
        Index("ix_repositories_installation", "installation_id"),
        CheckConstraint("daily_request_estimate BETWEEN 0 AND 10000000", name="ck_repo_daily_requests"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    github_repo_id: Mapped[int] = mapped_column(BigInteger, unique=True)
    full_name: Mapped[str] = mapped_column(String(255))
    installation_id: Mapped[int] = mapped_column(BigInteger)
    installation_available: Mapped[bool] = mapped_column(Boolean, server_default=true())
    owner_authorized: Mapped[bool] = mapped_column(Boolean, server_default=true())
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=true())
    merge_gate_enabled: Mapped[bool] = mapped_column(Boolean, server_default=false())
    daily_request_estimate: Mapped[int] = mapped_column(Integer, server_default="10000")
    github_created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PRAnalysis(Base):
    __tablename__ = "pr_analyses"
    __table_args__ = (
        UniqueConstraint("repo_id", "pr_number", "commit_sha", name="uq_analysis_revision"),
        Index("ix_analyses_repo_created", "repo_id", "created_at", "id"),
        CheckConstraint("risk_score BETWEEN 0 AND 100", name="ck_analysis_risk"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    repo_id: Mapped[UUID] = mapped_column(ForeignKey("repositories.id", ondelete="CASCADE"))
    pr_number: Mapped[int] = mapped_column(Integer)
    pr_title: Mapped[str] = mapped_column(String(512))
    commit_sha: Mapped[str] = mapped_column(String(64))
    status: Mapped[AnalysisStatus] = mapped_column(db_enum(AnalysisStatus, "analysis_status"), server_default="pending")
    risk_score: Mapped[int] = mapped_column(Integer, server_default="0")
    estimated_monthly_cost_delta: Mapped[Decimal] = mapped_column(Numeric(10, 2), server_default="0")
    summary_markdown: Mapped[str] = mapped_column(Text, server_default="")
    flagged_diff: Mapped[str] = mapped_column(Text, server_default="")
    review_comments: Mapped[list[dict]] = mapped_column(JSON, server_default="[]")
    comment_published: Mapped[bool] = mapped_column(Boolean, server_default=false())
    risk_gate_failed: Mapped[bool] = mapped_column(Boolean, server_default=false())
    risk_gate_published: Mapped[bool] = mapped_column(Boolean, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    findings: Mapped[list["Finding"]] = relationship(
        back_populates="analysis", lazy="raise", order_by="Finding.file_path, Finding.line_number"
    )


class Finding(Base):
    __tablename__ = "findings"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    analysis_id: Mapped[UUID] = mapped_column(ForeignKey("pr_analyses.id", ondelete="CASCADE"), index=True)
    category: Mapped[Category] = mapped_column(db_enum(Category, "finding_category"))
    severity: Mapped[Severity] = mapped_column(db_enum(Severity, "finding_severity"))
    file_path: Mapped[str] = mapped_column(String(1024))
    line_number: Mapped[int | None] = mapped_column(Integer)
    explanation: Mapped[str] = mapped_column(Text)
    suggested_fix_diff: Mapped[str] = mapped_column(Text, server_default="")
    analysis: Mapped[PRAnalysis] = relationship(back_populates="findings", lazy="raise")
