"""Pure workspace governance & role permission evaluation rules (zero external deps)."""

from __future__ import annotations

from oncue.domain.i18n import t
from oncue.domain.models import (
    Scope,
    ScopeGovernanceMode,
    ScopeGovernancePolicy,
    ScopeMember,
    ScopeRole,
    TaskCard,
    TaskState,
)

ROLE_RANK: dict[str, int] = {
    "OWNER": 3,
    "ADMIN": 2,
    "MEMBER": 1,
}


def is_personal_scope(scope: Scope | None) -> bool:
    return scope is not None and scope.scope_id.startswith("scope_personal_")


def governance_preset_policy(mode: ScopeGovernanceMode) -> ScopeGovernancePolicy:
    """Return canonical default switches for FLAT vs HIERARCHICAL governance."""
    if mode == "HIERARCHICAL":
        return ScopeGovernancePolicy(
            mode="HIERARCHICAL",
            allow_subordinate_direct_decline=False,
            allow_member_assign_others=False,
            allow_subordinate_cancel_superior_task=False,
        )
    return ScopeGovernancePolicy(
        mode="FLAT",
        allow_subordinate_direct_decline=True,
        allow_member_assign_others=True,
        allow_subordinate_cancel_superior_task=True,
    )


def apply_governance_patch(
    current: ScopeGovernancePolicy,
    *,
    mode: ScopeGovernanceMode | None = None,
    allow_subordinate_direct_decline: bool | None = None,
    allow_member_assign_others: bool | None = None,
    allow_subordinate_cancel_superior_task: bool | None = None,
) -> ScopeGovernancePolicy:
    """Apply governance mode preset (when switching modes) plus optional flag overrides."""
    base = governance_preset_policy(mode) if (mode is not None and mode != current.mode) else current
    return ScopeGovernancePolicy(
        mode=mode if mode is not None else base.mode,
        allow_subordinate_direct_decline=(
            allow_subordinate_direct_decline
            if allow_subordinate_direct_decline is not None
            else base.allow_subordinate_direct_decline
        ),
        allow_member_assign_others=(
            allow_member_assign_others
            if allow_member_assign_others is not None
            else base.allow_member_assign_others
        ),
        allow_subordinate_cancel_superior_task=(
            allow_subordinate_cancel_superior_task
            if allow_subordinate_cancel_superior_task is not None
            else base.allow_subordinate_cancel_superior_task
        ),
    )


def member_role_rank(member: ScopeMember | None) -> int:
    if member is None:
        return 0
    return ROLE_RANK.get(member.role, 1)


def can_manage_scope_governance(actor_member: ScopeMember | None) -> bool:
    return actor_member is not None and actor_member.role in ("OWNER", "ADMIN")


def evaluate_member_role_change(
    *,
    actor_member: ScopeMember | None,
    target_member: ScopeMember,
    new_role: ScopeRole,
    owner_count: int,
) -> tuple[bool, str | None, str | None]:
    """Enforce OWNER > ADMIN > MEMBER role boundaries and sole-owner safety.

    Returns ``(allowed, error_kind, reason)`` where ``error_kind`` is
    ``"forbidden"`` or ``"sole_owner"`` when disallowed.
    """
    if actor_member is None or actor_member.role not in ("OWNER", "ADMIN"):
        return False, "forbidden", t("gov.role_owner_admin_only")

    if actor_member.role == "ADMIN":
        if target_member.role == "OWNER" or new_role == "OWNER":
            return False, "forbidden", t("gov.role_owner_only")
        if target_member.role == "ADMIN" and target_member.user_id != actor_member.user_id:
            return False, "forbidden", t("gov.role_admin_other_admin")

    if target_member.role == "OWNER" and new_role != "OWNER" and owner_count <= 1:
        return (
            False,
            "sole_owner",
            t("gov.role_sole_owner"),
        )

    return True, None, None


def can_change_member_role(
    *,
    actor_member: ScopeMember | None,
    target_member: ScopeMember,
    new_role: ScopeRole,
    owner_count: int,
) -> tuple[bool, str | None]:
    """Enforce OWNER > ADMIN > MEMBER role modification boundaries and sole-owner safety."""
    allowed, _kind, reason = evaluate_member_role_change(
        actor_member=actor_member,
        target_member=target_member,
        new_role=new_role,
        owner_count=owner_count,
    )
    return allowed, reason


def can_assign_to_member(
    *,
    scope: Scope | None,
    actor_user_id: str,
    target_user_id: str,
    members_by_user: dict[str, ScopeMember],
) -> tuple[bool, str | None]:
    """Validate whether actor may assign or hand off a task to target_user_id in scope."""
    if scope is None or is_personal_scope(scope):
        return True, None
    if target_user_id in (actor_user_id, "UNASSIGNED"):
        return True, None

    actor_member = members_by_user.get(actor_user_id)
    if actor_member is None:
        return False, t("gov.assign_members_only")

    target_member = members_by_user.get(target_user_id)
    actor_rank = member_role_rank(actor_member)
    target_rank = member_role_rank(target_member)

    if not scope.governance.allow_member_assign_others and actor_member.role == "MEMBER":
        return False, t("gov.assign_disabled_member")

    if scope.governance.mode == "HIERARCHICAL" and target_member is not None and target_rank > actor_rank:
        return False, t("gov.assign_hierarchy_blocked")

    return True, None


def can_direct_decline(
    *,
    scope: Scope | None,
    actor_user_id: str,
    task: TaskCard,
    members_by_user: dict[str, ScopeMember],
) -> tuple[bool, str | None]:
    """Evaluate direct rejection permission (separate from natural-language bargaining)."""
    if task.pending_handoff_to == actor_user_id:
        return True, None
    if task.assignee_id != actor_user_id:
        return False, t("gov.decline_owner_only")
    if scope is None or is_personal_scope(scope) or task.creator_id == actor_user_id:
        return True, None
    if scope.governance.allow_subordinate_direct_decline:
        return True, None

    actor_rank = member_role_rank(members_by_user.get(actor_user_id))
    creator_rank = member_role_rank(members_by_user.get(task.creator_id))
    if creator_rank > actor_rank:
        return False, t("gov.decline_hierarchy_blocked")
    return True, None


def can_cancel_task(
    *,
    scope: Scope | None,
    actor_user_id: str,
    task: TaskCard,
    members_by_user: dict[str, ScopeMember],
) -> tuple[bool, str | None]:
    """Evaluate whether actor may directly cancel the task under current governance policy."""
    if scope is None or is_personal_scope(scope) or task.creator_id == actor_user_id:
        return True, None
    if scope.governance.allow_subordinate_cancel_superior_task:
        return True, None

    actor_rank = member_role_rank(members_by_user.get(actor_user_id))
    creator_rank = member_role_rank(members_by_user.get(task.creator_id))
    if creator_rank > actor_rank:
        return False, t("gov.cancel_hierarchy_blocked")
    return True, None


def can_negotiate_task(*, actor_user_id: str, task: TaskCard) -> tuple[bool, str | None]:
    """Allow active assignees or pending handoff targets to initiate bargaining on live tasks."""
    if task.state in (TaskState.DONE, TaskState.CANCELLED_NOTICE):
        return False, t("gov.negotiate_closed_task")
    if actor_user_id not in (task.assignee_id, task.pending_handoff_to):
        return False, t("gov.negotiate_owner_only")
    if task.creator_id == actor_user_id and task.pending_handoff_to != actor_user_id:
        return False, t("gov.negotiate_self_task")
    return True, None


def compute_task_permissions(
    *,
    scope: Scope | None,
    actor_user_id: str,
    task: TaskCard,
    members_by_user: dict[str, ScopeMember],
) -> dict[str, object]:
    """Return UI-ready permission flags and localized block reasons for a TaskCard."""
    decline_ok, decline_reason = can_direct_decline(
        scope=scope,
        actor_user_id=actor_user_id,
        task=task,
        members_by_user=members_by_user,
    )
    cancel_ok, cancel_reason = can_cancel_task(
        scope=scope,
        actor_user_id=actor_user_id,
        task=task,
        members_by_user=members_by_user,
    )
    bargain_ok, bargain_reason = can_negotiate_task(actor_user_id=actor_user_id, task=task)
    assign_probe_ok, assign_reason = can_assign_to_member(
        scope=scope,
        actor_user_id=actor_user_id,
        target_user_id="__OTHER_MEMBER__",
        members_by_user=members_by_user,
    )
    return {
        "can_direct_decline": decline_ok and task.state in (TaskState.PENDING_CONFIRM, TaskState.CONFLICT),
        "decline_block_reason": decline_reason,
        "can_negotiate": bargain_ok,
        "negotiate_block_reason": bargain_reason,
        "can_cancel": cancel_ok and task.state != TaskState.DONE,
        "cancel_block_reason": cancel_reason,
        "can_assign_others": assign_probe_ok,
        "assign_block_reason": assign_reason,
    }
