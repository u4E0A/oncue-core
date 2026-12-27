from __future__ import annotations

from oncue.domain.errors import (
    ForbiddenScopeError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    MemberStatus,
    TaskNegotiation,
    TaskState,
)
from oncue.domain.rules.dag import are_all_upstream_done
from oncue.domain.rules.governance import can_direct_decline
from oncue.domain.rules.privacy import is_personal_scope
from oncue.domain.services.task_actions.context import ActionContext
from oncue.domain.services.task_support import ensure_can_assign


def accept(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    principal = ctx.principal
    prev_assignee = task.assignee_id
    if task.pending_handoff_to:
        if principal.user_id != task.pending_handoff_to:
            raise ForbiddenScopeError(t("task.accept_handoff_only"))
        task.assignee_id = task.pending_handoff_to
        task.pending_handoff_to = None
    elif not is_personal_scope(task.scope_id):
        if task.assignee_id == "UNASSIGNED":
            if principal.user_id:
                task.assignee_id = principal.user_id
        else:
            assignee_member = uow.scopes.get_member(task.scope_id, task.assignee_id)
            if (
                assignee_member is None or assignee_member.status != MemberStatus.SHADOW
            ) and principal.user_id != task.assignee_id:
                raise ForbiddenScopeError(t("task.accept_assignee_only"))
    all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
    task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING
    task.pending_diff = []
    ctx.save()
    if task.assignee_id != prev_assignee or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}:
        uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", ctx.now)
    if task.assignee_id != prev_assignee or task.state != TaskState.READY:
        uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", ctx.now)
    ctx.emit(
        "task.state_changed",
        {
            "task_id": task.task_id,
            "previous_state": ctx.previous_state.value,
            "new_state": task.state.value,
            "version": task.version,
        },
    )


def handoff(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    principal = ctx.principal
    data = ctx.data
    to_uid = str(data.get("to_user_id", "")).strip()
    if not to_uid:
        raise ValidationError(t("task.handoff_target_required"))
    target_member = uow.scopes.get_member(task.scope_id, to_uid)
    if target_member is None:
        raise ValidationError(t("task.assignee_not_in_scope"))
    if is_personal_scope(task.scope_id):
        raise ValidationError(t("task.handoff_personal_denied"))
    ensure_can_assign(
        uow,
        actor_id=principal.user_id or task.creator_id,
        scope_id=task.scope_id,
        target_user_id=to_uid,
    )

    if target_member.status == MemberStatus.SHADOW:
        task.assignee_id = to_uid
        task.pending_handoff_to = None
    else:
        # Keep current assignee as fallback until new assignee accepts
        task.pending_handoff_to = to_uid
        task.state = TaskState.PENDING_CONFIRM

    ctx.save()
    if target_member.status == MemberStatus.SHADOW:
        uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", ctx.now)
    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", ctx.now)
    ctx.emit(
        "task.handed_off",
        {
            "task_id": task.task_id,
            "fallback_assignee_id": task.assignee_id,
            "pending_handoff_to": task.pending_handoff_to,
            "version": task.version,
        },
        targets=(task.assignee_id, to_uid),
    )


def decline(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    principal = ctx.principal
    data = ctx.data
    now = ctx.now
    if not principal.user_id:
        raise ForbiddenScopeError(t("task.decline_user_required"))
    reason = str(data.get("reason") or "").strip()[:300]
    scope_obj = uow.scopes.get_scope(task.scope_id)
    members_map = {m.user_id: m for m in uow.scopes.list_members(task.scope_id)}
    decline_ok, decline_reason = can_direct_decline(
        scope=scope_obj,
        actor_user_id=principal.user_id,
        task=task,
        members_by_user=members_map,
    )
    if not decline_ok:
        raise ForbiddenScopeError(decline_reason or t("task.decline_denied"))

    if task.pending_handoff_to == principal.user_id:
        prev_target = task.pending_handoff_to
        task.pending_handoff_to = None
        if task.assignee_id == "UNASSIGNED":
            task.state = TaskState.CONFLICT
        else:
            all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
            task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING
        ctx.save(validate=True)
        targets = tuple(
            sorted({u for u in (task.assignee_id, task.creator_id, prev_target) if u and u != "UNASSIGNED"})
        )
        ctx.emit(
            "task.declined",
            {
                "task_id": task.task_id,
                "scope_id": task.scope_id,
                "title": task.title,
                "previous_state": ctx.previous_state.value,
                "new_state": task.state.value,
                "handoff_declined": True,
                "reason": reason,
                "summary": reason or t("task.decline_handoff_summary"),
                "version": task.version,
            },
            targets=targets,
        )
    else:
        decliner_id = principal.user_id
        task.assignee_id = "UNASSIGNED"
        task.state = TaskState.CONFLICT
        task.pending_diff = []
        ctx.save(validate=True)
        uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
        uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)

        neg_id: str | None = None
        summary_msg = reason or t("task.decline_summary")
        if task.creator_id != decliner_id:
            neg = TaskNegotiation(
                negotiation_id=ctx.id_gen.new_id("neg"),
                task_id=task.task_id,
                scope_id=task.scope_id,
                initiator_id=decliner_id,
                recipient_id=task.creator_id,
                kind="direct_decline",
                status="OPEN",
                stance="DIRECT_DECLINE",
                raw_message=reason,
                summary_for_recipient=summary_msg,
                proposed_changes={},
                impact_summary={},
                parse_source="direct_action",
                created_at=now,
                updated_at=now,
            )
            uow.negotiations.create(neg)
            neg_id = neg.negotiation_id
            ctx.extra_result["negotiation_id"] = neg_id

        targets = tuple(sorted({u for u in (task.creator_id, decliner_id) if u and u != "UNASSIGNED"}))
        ctx.emit(
            "task.declined",
            {
                "task_id": task.task_id,
                "scope_id": task.scope_id,
                "title": task.title,
                "previous_state": ctx.previous_state.value,
                "new_state": task.state.value,
                "declined_by": decliner_id,
                "reason": reason,
                "summary": summary_msg,
                "negotiation_id": neg_id,
                "version": task.version,
            },
            targets=targets,
        )
