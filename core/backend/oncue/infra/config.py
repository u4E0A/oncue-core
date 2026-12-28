"""Application settings, system clock, and sortable ID generator."""

from __future__ import annotations

import contextlib
import os
import secrets
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from urllib.parse import unquote, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="ONCUE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    data_dir: Path = Path(".data")
    sqlite_filename: str = "oncue.db"
    checkpoints_filename: str = "langgraph_checkpoints.db"
    host: str = "127.0.0.1"
    port: int = 8000
    secret_key: str = ""
    cors_origins: str = "http://127.0.0.1:5173,http://localhost:5173"

    # Optional global fallback BYOK LLM settings (users can override per-user in DB)
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_planning_model: str = ""
    llm_negotiation_model: str = ""

    # Runtime timezone and locale defaults
    default_timezone: str = Field(default="Asia/Shanghai")
    default_locale: str = Field(default="en")

    # Isolated instance administration console
    admin_enabled: bool = Field(default=True)
    admin_session_ttl_minutes: int = Field(default=30, ge=5, le=480)

    # Commercial extension & optional multi-instance Redis coordination
    commercial_extensions_enabled: bool = Field(default=True)
    require_commercial_extension: bool = Field(default=False)
    redis_url: str = Field(default="")
    redis_key_prefix: str = Field(default="oncue")
    node_id: str = Field(default="")
    ai_run_timeout_seconds: int = Field(default=900, ge=30, le=86400)

    # Optional explicit SPA static bundle path (useful in container deployments)
    static_dist_dir: str = Field(default="")

    # Database connection settings (default: local SQLite under data_dir)
    # Supports sqlite:///..., postgresql://... (postgres://...), mysql://... (mariadb://...)
    database_url: str = Field(default="")
    database_pool_size: int = Field(default=10, ge=1, le=200)
    database_pool_timeout: float = Field(default=30.0, ge=1.0, le=300.0)

    # Task attachment blob storage (`local` filesystem or `s3` for AWS S3 / RustFS / R2 / OSS)
    blob_backend: Literal["local", "s3"] = Field(default="local")
    blob_local_dir: str = Field(default="")
    attachment_max_bytes: int = Field(default=20 * 1024 * 1024, ge=1024, le=512 * 1024 * 1024)
    attachment_max_per_task: int = Field(default=20, ge=1, le=200)

    s3_endpoint_url: str = Field(default="")
    s3_public_endpoint_url: str = Field(default="")
    s3_bucket: str = Field(default="")
    s3_region: str = Field(default="us-east-1")
    s3_access_key_id: str = Field(default="")
    s3_secret_access_key: str = Field(default="")
    s3_key_prefix: str = Field(default="oncue")
    s3_force_path_style: bool = Field(default=True)
    s3_presign_download: bool = Field(default=False)
    s3_presign_ttl_seconds: int = Field(default=300, ge=30, le=3600)
    s3_auto_create_bucket: bool = Field(default=False)

    # Security, input-size, concurrency, rate-limiting & SSRF guards
    ingest_max_chars: int = Field(default=30_000, ge=500, le=200_000)
    plan_max_chars: int = Field(default=4_000, ge=200, le=50_000)
    ingest_chunk_size: int = Field(default=1_600, ge=400, le=8_000)
    ingest_max_chunks: int = Field(default=10, ge=1, le=50)
    parser_upload_max_bytes: int = Field(default=2 * 1024 * 1024, ge=1024, le=20 * 1024 * 1024)
    max_json_body_bytes: int = Field(default=1 * 1024 * 1024, ge=4096, le=20 * 1024 * 1024)
    max_idempotency_body_bytes: int = Field(default=256 * 1024, ge=4096, le=4 * 1024 * 1024)
    llm_max_output_tokens: int = Field(default=4096, ge=256, le=32768)
    ai_max_concurrency_per_user: int = Field(default=2, ge=1, le=20)
    max_cached_runs: int = Field(default=500, ge=20, le=10_000)
    rate_limit_enabled: bool = Field(default=True)
    auth_rate_limit_per_min: int = Field(default=30, ge=1, le=600)
    email_rate_limit_per_min: int = Field(default=5, ge=1, le=120)
    ai_rate_limit_per_min: int = Field(default=20, ge=1, le=600)
    trust_proxy_headers: bool = Field(default=False)
    sse_max_connections_per_user: int = Field(default=10, ge=1, le=200)
    allow_private_outbound_urls: bool = Field(default=False)

    @property
    def storage_backend(self) -> Literal["sqlite", "postgresql", "mysql"]:
        raw = self.database_url.strip()
        if not raw:
            return "sqlite"
        if "://" not in raw:
            raise ValueError(
                f"Invalid ONCUE_DATABASE_URL '{raw}'. Expected URL scheme such as "
                "'sqlite:///', 'postgresql://', or 'mysql://'."
            )
        scheme = raw.split("://", 1)[0].lower()
        if scheme == "sqlite":
            return "sqlite"
        if scheme in {"postgresql", "postgres", "postgresql+psycopg"}:
            return "postgresql"
        if scheme in {"mysql", "mysql+pymysql", "mariadb"}:
            return "mysql"
        raise ValueError(
            f"Unsupported ONCUE_DATABASE_URL scheme '{scheme}'. "
            "Supported backends: sqlite://, postgresql:// (postgres://), mysql:// (mariadb://)."
        )

    @property
    def normalized_database_url(self) -> str:
        raw = self.database_url.strip()
        if not raw:
            return ""
        backend = self.storage_backend
        if backend == "postgresql":
            scheme, rest = raw.split("://", 1)
            if scheme.lower() in {"postgres", "postgresql+psycopg"}:
                return f"postgresql://{rest}"
        elif backend == "mysql":
            scheme, rest = raw.split("://", 1)
            if scheme.lower() in {"mysql+pymysql", "mariadb"}:
                return f"mysql://{rest}"
        return raw

    @property
    def sanitized_database_url(self) -> str:
        raw = self.database_url.strip()
        if not raw:
            return f"sqlite:///{self.resolved_sqlite_path}"
        parsed = urlsplit(raw)
        if parsed.password is None:
            return raw
        user = parsed.username or ""
        host = parsed.hostname or ""
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        port = f":{parsed.port}" if parsed.port is not None else ""
        netloc = f"{user}:***@{host}{port}"
        return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment))

    @property
    def resolved_sqlite_path(self) -> Path:
        raw = self.database_url.strip()
        if not raw or self.storage_backend != "sqlite":
            return self.sqlite_path
        after_scheme = raw[len("sqlite:") :]
        if after_scheme.startswith("///"):
            fs_path = unquote(after_scheme[3:])
            if os.name == "nt" and fs_path.startswith("/") and len(fs_path) >= 3 and fs_path[2] == ":":
                fs_path = fs_path[1:]
            return Path(fs_path) if fs_path else self.sqlite_path
        if after_scheme.startswith("//"):
            fs_path = unquote(after_scheme[2:])
            return Path(fs_path) if fs_path else self.sqlite_path
        return Path(unquote(after_scheme)) if after_scheme else self.sqlite_path

    @property
    def sqlite_path(self) -> Path:
        return self.data_dir / self.sqlite_filename

    @property
    def checkpoints_path(self) -> Path:
        return self.data_dir / self.checkpoints_filename

    @property
    def resolved_blob_local_dir(self) -> Path:
        raw = self.blob_local_dir.strip()
        if raw:
            return Path(raw)
        return self.data_dir / "blobs"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    def resolve_secret_key(self) -> str:
        if self.secret_key.strip():
            return self.secret_key.strip()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        key_file = self.data_dir / ".secret_key"
        if key_file.exists():
            return key_file.read_text(encoding="utf-8").strip()
        from cryptography.fernet import Fernet

        generated = Fernet.generate_key().decode("ascii")
        key_file.write_text(generated, encoding="utf-8")
        with contextlib.suppress(OSError):
            os.chmod(key_file, 0o600)
        return generated


class SystemClock:
    def __init__(self, tz_name: str = "Asia/Shanghai") -> None:
        self._tz = ZoneInfo(tz_name)

    def now(self) -> datetime:
        return datetime.now(UTC).astimezone(self._tz)


class SortableIdGenerator:
    def new_id(self, prefix: str) -> str:
        ms = int(time.time() * 1000)
        rnd = secrets.token_hex(4)
        return f"{prefix}_{ms:x}_{rnd}"
