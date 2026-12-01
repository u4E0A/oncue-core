"""Shared service helper utilities for pure-Python domain services."""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime
from typing import Any

from oncue.domain.models import DomainEvent, Principal, ScopeLink, ScopeTier, User
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork


def hash_token_sha256(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_raw_token(prefix: str) -> str:
    return f"{prefix}{secrets.token_urlsafe(24)}"


def emit_domain_event(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    clock: Clock,
    *,
    event_type: str,
    scope_id: str | None,
    actor_id: str | None,
    target_user_ids: tuple[str, ...],
    payload: dict[str, Any],
) -> DomainEvent:
    return uow.events.append_event(
        event_uid=id_gen.new_id("evt"),
        event_type=event_type,
        occurred_at=clock.now(),
        scope_id=scope_id,
        actor_id=actor_id,
        target_user_ids=target_user_ids,
        payload=payload,
    )


def list_accessible_scope_ids(uow: UnitOfWork, user: User) -> list[str]:
    scopes = uow.scopes.list_scopes_for_user(user.user_id)
    scope_ids = [user.personal_scope_id, *(s.scope_id for s in scopes)]
    # Add SHARED linked scopes for read visibility
    seen = set(scope_ids)
    for s in scopes:
        for link in uow.scopes.list_links(s.scope_id):
            if link.tier == ScopeTier.SHARED:
                peer = link.target_scope_id if link.source_scope_id == s.scope_id else link.source_scope_id
                if peer not in seen:
                    seen.add(peer)
                    scope_ids.append(peer)
    return scope_ids


def get_parent_scope_chain(uow: UnitOfWork, scope_id: str) -> list[str]:
    chain: list[str] = []
    visited: set[str] = {scope_id}
    scope = uow.scopes.get_scope(scope_id)
    cursor = scope.parent_scope_id if scope else None
    while cursor and cursor not in visited:
        visited.add(cursor)
        chain.append(cursor)
        p = uow.scopes.get_scope(cursor)
        cursor = p.parent_scope_id if p else None
    return chain


def is_scope_readable_via_links(links: list[ScopeLink]) -> bool:
    return any(link.tier == ScopeTier.SHARED for link in links)


def member_scope_ids_for_shared_links(
    uow: UnitOfWork,
    principal: Principal,
    *,
    is_member: bool,
    links: list[ScopeLink],
) -> set[str] | None:
    """Resolve principal's joined scopes only when checking non-member SHARED link reads."""
    if is_member or not links or not principal.user_id:
        return None
    if not any(link.tier == ScopeTier.SHARED for link in links):
        return None
    return {s.scope_id for s in uow.scopes.list_scopes_for_user(principal.user_id)}


def normalize_utc_or_aware(dt: datetime | None, default_tz_dt: datetime) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=default_tz_dt.tzinfo)
    return dt
