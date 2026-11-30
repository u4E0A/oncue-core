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


def ensure_scope_access(
    principal: Principal,
    scope_id: str,
    *,
    is_member: bool,
    links: list[ScopeLink] | None = None,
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

    # Non-member access only allowed in read mode if a SHARED link connects an authorized scope
    if (
        not write
        and links
        and principal.allowed_scope_ids is None
        and any(link.tier == ScopeTier.SHARED for link in links)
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
