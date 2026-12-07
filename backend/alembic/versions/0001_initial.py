"""Create accounts, installations, PR analyses, and findings."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None

plan = postgresql.ENUM("free", "pro", name="plan_tier", create_type=False)
status = postgresql.ENUM("pending", "completed", "failed", name="analysis_status", create_type=False)
category = postgresql.ENUM("sql_n_plus_1", "llm_cost", "breaking_api", "security",
                           name="finding_category", create_type=False)
severity = postgresql.ENUM("low", "medium", "high", name="finding_severity", create_type=False)


def upgrade():
    for enum in (plan, status, category, severity):
        enum.create(op.get_bind(), checkfirst=False)
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("github_id", sa.BigInteger(), nullable=False, unique=True),
        sa.Column("username", sa.String(255), nullable=False),
        sa.Column("email", sa.String(320)),
        sa.Column("avatar_url", sa.String(2048)),
        sa.Column("plan_tier", plan, nullable=False, server_default="free"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "repositories",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("github_repo_id", sa.BigInteger(), nullable=False, unique=True),
        sa.Column("full_name", sa.String(255), nullable=False),
        sa.Column("installation_id", sa.BigInteger(), nullable=False),
        sa.Column("installation_available", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("owner_authorized", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("daily_request_estimate", sa.Integer(), nullable=False, server_default="10000"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("daily_request_estimate BETWEEN 0 AND 10000000", name="ck_repo_daily_requests"),
    )
    op.create_index("ix_repositories_user_name", "repositories", ["user_id", "full_name"])
    op.create_index("ix_repositories_installation", "repositories", ["installation_id"])
    op.create_table(
        "pr_analyses",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("repo_id", sa.Uuid(), sa.ForeignKey("repositories.id", ondelete="CASCADE"), nullable=False),
        sa.Column("pr_number", sa.Integer(), nullable=False),
        sa.Column("pr_title", sa.String(512), nullable=False),
        sa.Column("commit_sha", sa.String(64), nullable=False),
        sa.Column("status", status, nullable=False, server_default="pending"),
        sa.Column("risk_score", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("estimated_monthly_cost_delta", sa.Numeric(10, 2), nullable=False, server_default="0"),
        sa.Column("summary_markdown", sa.Text(), nullable=False, server_default=""),
        sa.Column("flagged_diff", sa.Text(), nullable=False, server_default=""),
        sa.Column("comment_published", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("risk_gate_failed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("risk_gate_published", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("repo_id", "pr_number", "commit_sha", name="uq_analysis_revision"),
        sa.CheckConstraint("risk_score BETWEEN 0 AND 100", name="ck_analysis_risk"),
    )
    op.create_index("ix_analyses_repo_created", "pr_analyses", ["repo_id", "created_at", "id"])
    op.create_table(
        "findings",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("analysis_id", sa.Uuid(), sa.ForeignKey("pr_analyses.id", ondelete="CASCADE"), nullable=False),
        sa.Column("category", category, nullable=False),
        sa.Column("severity", severity, nullable=False),
        sa.Column("file_path", sa.String(1024), nullable=False),
        sa.Column("line_number", sa.Integer()),
        sa.Column("explanation", sa.Text(), nullable=False),
        sa.Column("suggested_fix_diff", sa.Text(), nullable=False, server_default=""),
    )
    op.create_index("ix_findings_analysis_id", "findings", ["analysis_id"])


def downgrade():
    for table in ("findings", "pr_analyses", "repositories", "users"):
        op.drop_table(table)
    for enum in (severity, category, status, plan):
        enum.drop(op.get_bind(), checkfirst=False)
