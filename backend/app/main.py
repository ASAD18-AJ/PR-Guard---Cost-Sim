import json
from contextlib import asynccontextmanager

import httpx
from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.v1 import analyses, auth, repos, webhooks
from app.core.config import get_settings
from app.core.database import engine
from app.services.github import GitHub


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    app.state.redis = await create_pool(
        RedisSettings.from_dsn(settings.redis_url),
        job_serializer=lambda value: json.dumps(value).encode(), job_deserializer=json.loads,
    )
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=False) as client:
            app.state.github = GitHub(client, settings)
            yield
    finally:
        await app.state.redis.aclose()
        await engine.dispose()


def create_app() -> FastAPI:
    app = FastAPI(title="PR-Guard & Cost-Sim", version="1.0.0", lifespan=lifespan)
    for module in (auth, webhooks, repos, analyses):
        app.include_router(module.router, prefix="/api/v1")

    @app.middleware("http")
    async def private_responses(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.get("/healthz", include_in_schema=False)
    async def health(request: Request):
        try:
            async with engine.connect() as connection:
                await connection.execute(text("select 1"))
            await request.app.state.redis.ping()
        except (SQLAlchemyError, RedisError, OSError, TimeoutError):
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ok"}

    return app


app = create_app()
