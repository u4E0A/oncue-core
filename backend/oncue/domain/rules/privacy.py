"""Mandatory domain-level authorization, scope isolation, and cross-team sanitization."""

from __future__ import annotations

from oncue.domain.errors import ForbiddenScopeError
from oncue.domain.models import (
    Principal,
    SanitizedRadarBlock,
    ScopeLink,
    ScopeTier,
    TaskCard,
    TimeBlock,
)


def is_personal_scope(scope_id: str) -> bool:
    return scope_id.startswith("personal/")


def personal_scope_owner(scope_id: str) -> str | None:
    if not is_personal_scope(scope_id):
        return None
    return scope_id.split("/", 1)[1]


def ensure_permission(principal: Principal, perm: str) -> None:
    if not principal.has_perm(perm):
        raise ForbiddenScopeError(
            f"Principal lacks required permission '{perm}'.",
            meta={"required_permission": perm},
        )


def _has_shared_peer_access(
    scope_id: str,
    links: list[ScopeLink] | None,
    member_scope_ids: set[str] | None,
) -> bool:
    """Return True only if the principal belongs to a peer scope linked as SHARED."""
    if not links or not member_scope_ids:
        return False
    for link in links:
        if link.tier != ScopeTier.SHARED:
            continue
        peer_id = link.target_scope_id if link.source_scope_id == scope_id else link.source_scope_id
        if peer_id in member_scope_ids:
            return True
    return False


def ensure_scope_access(
    principal: Principal,
    scope_id: str,
    *,
    is_member: bool,
    links: list[ScopeLink] | None = None,
    member_scope_ids: set[str] | None = None,
    write: bool = False,
) -> None:
    """Enforce personal isolation, token scope pinning, and 3-tier scope boundaries."""
    if principal.principal_type == "bridge":
        raise ForbiddenScopeError("Bridge principals can only access their bound bridge endpoint.")

    if principal.allowed_scope_ids is not None and scope_id not in principal.allowed_scope_ids:
        raise ForbiddenScopeError(
            f"Token is not authorized for scope '{scope_id}'.",
            meta={"scope_id": scope_id},
        )

    if is_personal_scope(scope_id):
        owner = personal_scope_owner(scope_id)
        if principal.principal_type == "bot":
            raise ForbiddenScopeError("Bot tokens are strictly forbidden from accessing personal scopes.")
        if principal.user_id != owner:
            raise ForbiddenScopeError("Personal scope is strictly private to its owner.")
        return

    if is_member:
        return

    # Non-member access only allowed in read mode when principal is a member of a SHARED-linked peer scope
    if (
        not write
        and principal.allowed_scope_ids is None
        and _has_shared_peer_access(scope_id, links, member_scope_ids)
    ):
        return

    raise ForbiddenScopeError(
        f"Principal has no access to scope '{scope_id}'.",
        meta={"scope_id": scope_id},
    )


def ensure_task_readable(
    principal: Principal,
    task: TaskCard,
    *,
    is_scope_member: bool,
    links: list[ScopeLink] | None = None,
    member_scope_ids: set[str] | None = None,
) -> None:
    if principal.principal_type == "bridge":
        if task.contract_bridge_id != principal.bridge_id:
            raise ForbiddenScopeError("Bridge token cannot read unrelated tasks.")
        return
    ensure_scope_access(
        principal,
        task.scope_id,
        is_member=is_scope_member,
        links=links,
        member_scope_ids=member_scope_ids,
        write=False,
    )


def sanitize_time_blocks(blocks: list[TimeBlock]) -> tuple[SanitizedRadarBlock, ...]:
    """Strip all source_id / source_type / title / team context from radar responses."""
    return tuple(
        SanitizedRadarBlock(start_at=b.start_at, end_at=b.end_at, rigidity=b.rigidity)
        for b in sorted(blocks, key=lambda item: item.start_at)
    )


def sanitized_team_a_defer_reason(proposed_time_str: str, slack_summary: str) -> str:
    """Generate Team-A approval copy that strictly never reveals Team B identity or task details."""
    return f"因突发高优排期冲突，申请将原任务顺延至 {proposed_time_str}（{slack_summary}）。"
