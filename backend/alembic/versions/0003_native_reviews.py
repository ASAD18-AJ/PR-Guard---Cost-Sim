"""Store repository review preferences and inline comments."""

import sqlalchemy as sa
from alembic import op

revision = "0003_native_reviews"
down_revision = "0002_repository_creation_date"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("repositories", sa.Column("merge_gate_enabled", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("pr_analyses", sa.Column("review_comments", sa.JSON(), server_default="[]", nullable=False))


def downgrade() -> None:
    op.drop_column("pr_analyses", "review_comments")
    op.drop_column("repositories", "merge_gate_enabled")
