from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Repository


async def find_repository(session: AsyncSession, github_id: int, installation_id: int) -> Repository | None:
    return await session.scalar(select(Repository).where(
        Repository.github_repo_id == github_id, Repository.installation_id == installation_id,
    ))


def is_monitored(repo: Repository | None) -> bool:
    return bool(repo and repo.is_active and repo.installation_available and repo.owner_authorized)


def github_creation_date(repo: dict) -> datetime | None:
    value = repo.get("created_at")
    if not isinstance(value, str):
        return None
    try:
        timestamp = datetime.fromisoformat(value)
    except ValueError:
        return None
    return timestamp if timestamp.utcoffset() is not None else None


async def upsert_repositories(
    session: AsyncSession, owner: UUID, installation_id: int, repositories: Iterable[dict],
) -> set[int]:
    repo_ids: set[int] = set()
    for repo in sorted(repositories, key=lambda item: item["id"]):
        github_id = repo["id"]
        statement = insert(Repository).values(
            user_id=owner, github_repo_id=github_id, full_name=repo["full_name"],
            installation_id=installation_id, installation_available=True, owner_authorized=True, is_active=False,
            github_created_at=github_creation_date(repo),
        )
        await session.execute(statement.on_conflict_do_update(
            index_elements=[Repository.github_repo_id],
            set_={
                "full_name": statement.excluded.full_name,
                "installation_id": statement.excluded.installation_id,
                "installation_available": True,
                "owner_authorized": True,
                "github_created_at": func.coalesce(statement.excluded.github_created_at, Repository.github_created_at),
            },
            where=Repository.user_id == owner,
        ))
        repo_ids.add(github_id)
    return repo_ids


async def revoke_missing_repositories(session: AsyncSession, owner: UUID, github_ids: set[int]) -> None:
    await session.execute(
        update(Repository)
        .where(Repository.user_id == owner, Repository.github_repo_id.not_in(github_ids))
        .values(owner_authorized=False)
    )
