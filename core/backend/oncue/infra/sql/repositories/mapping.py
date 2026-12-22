"""Value conversions shared by multiple SQL repositories."""

from __future__ import annotations

import json
from datetime import datetime

from oncue.domain.models import PlanTier, User
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import row_get


def encode_datetime(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt is not None else None


def decode_datetime(val: str | None) -> datetime | None:
    if val is None:
        return None
    return datetime.fromisoformat(str(val))


def decode_required_datetime(val: object) -> datetime:
    """Parse a required ISO-8601 database timestamp column."""
    return datetime.fromisoformat(str(val))


def user_from_row(row: RowMapping) -> User:
    cols = set(row.keys())
    raw_tier = str(row_get(row, cols, "plan_tier", "free") or "free")
    plan_tier: PlanTier = "pro" if raw_tier == "pro" else ("unlimited" if raw_tier == "unlimited" else "free")
    return User(
        user_id=str(row["user_id"]),
        username=str(row["username"]),
        email=str(row["email"]) if row["email"] is not None else None,
        display_name=str(row["display_name"]),
        password_hash=str(row["password_hash"]),
        platform_uids=json.loads(row["platform_uids_json"]),
        created_at=decode_datetime(row["created_at"]),
        is_instance_admin=bool(row_get(row, cols, "is_instance_admin", False)),
        is_disabled=bool(row_get(row, cols, "is_disabled", False)),
        email_verified_at=decode_datetime(row_get(row, cols, "email_verified_at")),
        plan_tier=plan_tier,
    )
