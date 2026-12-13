from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.entities import AnalysisStatus, Category, PlanTier, Severity


class Attributes(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserRead(Attributes):
    id: UUID
    username: str
    avatar_url: str | None
    plan_tier: PlanTier


class PublicConfig(BaseModel):
    oauth_enabled: bool
    oauth_login_url: str
    install_url: str | None
    ai_enabled: bool
    risk_gate_enabled: bool


class Metrics(BaseModel):
    scanned: int = 0
    high_risk: int = 0
    high_risk_blocked: int = 0
    estimated_monthly_cost_saved: Decimal = Decimal("0.00")
    estimated_monthly_cost_increase: Decimal = Decimal("0.00")


class RepositoryRead(Attributes):
    id: UUID
    full_name: str
    is_active: bool
    installation_available: bool
    daily_request_estimate: int
    github_created_at: datetime | None = None
    merge_gate_enabled: bool = False


class RepositoryOverview(RepositoryRead):
    metrics: Metrics
    latest_pr_at: datetime | None


class MetricsComparison(BaseModel):
    current: Metrics
    previous: Metrics


class RepositoryPage(BaseModel):
    repositories: list[RepositoryOverview]
    metrics: Metrics
    comparison: MetricsComparison


class RepositorySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_active: bool | None = None
    merge_gate_enabled: bool | None = None
    daily_request_estimate: int | None = Field(None, ge=0, le=10_000_000, strict=True)

    @model_validator(mode="after")
    def meaningful_update(self):
        if not self.model_fields_set or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Supply at least one non-null repository setting")
        return self


class OnboardingRepository(BaseModel):
    id: UUID
    is_active: bool
    daily_request_estimate: int = Field(ge=0, le=10_000_000, strict=True)


class AnalysisRead(Attributes):
    id: UUID
    repo_id: UUID
    pr_number: int
    pr_title: str
    commit_sha: str
    status: AnalysisStatus
    risk_score: int
    estimated_monthly_cost_delta: Decimal
    comment_published: bool
    created_at: datetime


class ActivityRead(AnalysisRead):
    repository_name: str


class FindingRead(Attributes):
    id: UUID
    category: Category
    severity: Severity
    file_path: str
    line_number: int | None
    explanation: str
    suggested_fix_diff: str


class AnalysisDetail(AnalysisRead):
    repository: RepositoryRead
    summary_markdown: str
    flagged_diff: str
    findings: list[FindingRead]
    test_generation_unavailable_reason: str | None = None


class TrendPoint(BaseModel):
    date: str
    risk_score: float
    cost_delta: Decimal


class AnalysisPage(BaseModel):
    repository: RepositoryRead
    items: list[AnalysisRead]
    total: int
    page: int
    page_size: int
    metrics: Metrics
    trend: list[TrendPoint]


class TestGenerationRequest(BaseModel):
    language: Literal["pytest", "jest"] = "pytest"
