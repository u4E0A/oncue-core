"""Mandatory domain-level authorization, scope isolation, and cross-team sanitization."""

from __future__ import annotations

from oncue.domain.errors import ForbiddenScopeError
from oncue.domain.i18n import t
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


def ensure_permission(principal: Principal, perm: str, *, scope_id: str | None = None) -> None:
    if not principal.has_perm(perm, scope_id=scope_id):
        raise ForbiddenScopeError(
            t("privacy.missing_permission"),
            meta={"required_permission": perm, **({"scope_id": scope_id} if scope_id else {})},
        )


def ensure_not_non_personal_bot(principal: Principal, detail: str | None = None) -> None:
    """Reject workspace and organization Bots from `/me/*` and personal endpoints."""
    if principal.principal_type == "bot" and principal.bot_kind != "personal":
        raise ForbiddenScopeError(
            detail or t("privacy.bot_personal_endpoint_denied"),
            code="BOT_PERSONAL_ENDPOINT_DENIED",
        )


def ensure_human_or_pat(principal: Principal, detail: str | None = None, *, allow_pat: bool = True) -> None:
    """Ensure caller is an interactive user session (or optionally PAT), never a Bot or bridge."""
    allowed = {"user", "pat"} if allow_pat else {"user"}
    if principal.principal_type not in allowed or not principal.user_id:
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(
                detail or t("privacy.bot_action_denied"),
                code="BOT_PERSONAL_ENDPOINT_DENIED",
            )
        raise ForbiddenScopeError(detail or t("privacy.missing_permission"))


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
    """Enforce personal isolation, Bot explicit grants, token scope pinning, and 3-tier scope boundaries."""
    if principal.principal_type == "bridge":
        raise ForbiddenScopeError(t("privacy.bridge_endpoint_denied"))

    # Bots must have an explicit, active scope grant; empty or None fails closed.
    if principal.principal_type == "bot":
        if principal.allowed_scope_ids is None or scope_id not in principal.allowed_scope_ids:
            raise ForbiddenScopeError(
                t("privacy.token_scope_denied"),
                code="BOT_SCOPE_DENIED",
                meta={"scope_id": scope_id},
            )
        if principal.bot_scope_grants is not None and scope_id not in principal.bot_scope_grants:
            raise ForbiddenScopeError(
                t("privacy.token_scope_denied"),
                code="BOT_SCOPE_DENIED",
                meta={"scope_id": scope_id},
            )
    elif principal.allowed_scope_ids is not None and scope_id not in principal.allowed_scope_ids:
        raise ForbiddenScopeError(
            t("privacy.token_scope_denied"),
            meta={"scope_id": scope_id},
        )

    if is_personal_scope(scope_id):
        owner = personal_scope_owner(scope_id)
        if principal.principal_type == "bot":
            if principal.bot_kind != "personal" or principal.user_id != owner:
                raise ForbiddenScopeError(t("privacy.bot_personal_denied"), code="BOT_PERSONAL_DENIED")
            if write and not principal.allow_direct_write:
                raise ForbiddenScopeError(
                    t("privacy.bot_direct_write_denied"),
                    code="BOT_DIRECT_WRITE_REQUIRES_GRANT",
                )
            return
        if principal.user_id != owner:
            raise ForbiddenScopeError(t("privacy.personal_owner_only"))
        return

    # Bots with explicit scope grants operate strictly on granted scopes (never via SHARED peer expansion).
    if principal.principal_type == "bot":
        if principal.bot_kind == "personal":
            if not is_member:
                raise ForbiddenScopeError(t("privacy.scope_denied"), meta={"scope_id": scope_id})
            return
        # Workspace & organization Bots are authorized strictly by their active scope grant.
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
        t("privacy.scope_denied"),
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
            raise ForbiddenScopeError(t("privacy.bridge_other_task"))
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
    return t("privacy.sanitized_defer_reason", slot=proposed_time_str, slack_summary=slack_summary)
