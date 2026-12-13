"""Store GitHub repository creation dates."""

import sqlalchemy as sa
from alembic import op

revision = "0002_repository_creation_date"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("repositories", sa.Column("github_created_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("repositories", "github_created_at")
