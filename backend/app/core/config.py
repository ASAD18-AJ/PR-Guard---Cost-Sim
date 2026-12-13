from decimal import Decimal
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LOCAL_JWT = "dev-only-change-this-to-a-random-32-byte-secret"
Rate = Annotated[Decimal, Field(ge=0, le=100_000, allow_inf_nan=False)]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    app_env: Literal["development", "production", "test"] = "development"
    app_origin: str = "http://localhost:3000"
    database_url: str = "postgresql+asyncpg://prguard:local-prguard@localhost:5432/prguard"
    redis_url: str = "redis://localhost:6379/0"
    jwt_secret: SecretStr = SecretStr(LOCAL_JWT)
    session_minutes: int = Field(60, ge=5, le=1440)
    github_app_id: str = ""
    github_app_slug: str = ""
    github_client_id: str = ""
    github_client_secret: SecretStr = SecretStr("")
    github_webhook_secret: SecretStr = SecretStr("")
    github_private_key: SecretStr = SecretStr("")
    github_private_key_file: str = ""
    github_callback_url: str = "http://localhost:3000/api/v1/auth/github/callback"
    github_risk_gate_enabled: bool = False
    openai_api_key: SecretStr = SecretStr("")
    openai_model: str = "gpt-4o-mini"
    model_pricing: dict[str, tuple[Rate, Rate]] = Field(default_factory=dict)
    webhook_max_bytes: int = Field(2_000_000, ge=1024, le=25_000_000)
    github_diff_max_bytes: int = Field(2_000_000, ge=1024, le=10_000_000)
    test_requests_per_minute: int = Field(5, ge=1, le=60)
    slash_commands_per_minute: int = Field(10, ge=1, le=120)
    slash_db_usd_per_million_queries: Rate = Decimal("0.20")
    slash_compute_usd_per_vcpu_hour: Rate = Decimal("0.05")
    slash_cpu_ms_per_call: Rate = Decimal("1")
    slash_db_loop_iterations: int = Field(10, ge=1, le=10_000)

    @model_validator(mode="after")
    def validate_settings(self) -> "Settings":
        origin = urlsplit(self.app_origin)
        if origin.scheme not in {"http", "https"} or not origin.hostname or (
            origin.path or origin.query or origin.fragment or origin.username
        ):
            raise ValueError("APP_ORIGIN must be an HTTP(S) origin without a trailing slash")
        if self.github_callback_url != f"{self.app_origin}/api/v1/auth/github/callback":
            raise ValueError("GITHUB_CALLBACK_URL must use APP_ORIGIN and the OAuth callback path")
        if self.app_env == "production":
            secret = self.jwt_secret.get_secret_value()
            if len(secret) < 32 or secret == LOCAL_JWT:
                raise ValueError("Production requires a unique JWT_SECRET of at least 32 characters")
            if not self.secure_cookies:
                raise ValueError("Production requires an HTTPS APP_ORIGIN")
            if not all((
                self.oauth_enabled, self.github_app_id, self.github_app_slug,
                self.github_webhook_secret.get_secret_value(), self.private_key(),
            )):
                raise ValueError("Production requires GitHub App, OAuth, and webhook credentials")
        return self

    @property
    def secure_cookies(self) -> bool:
        return self.app_origin.startswith("https://")

    @property
    def oauth_enabled(self) -> bool:
        return bool(self.github_client_id and self.github_client_secret.get_secret_value())

    def private_key(self) -> str:
        if self.github_private_key_file:
            return Path(self.github_private_key_file).read_text(encoding="utf-8")
        return self.github_private_key.get_secret_value().replace("\\n", "\n")


@lru_cache
def get_settings() -> Settings:
    return Settings()
