from __future__ import annotations

from oncue.domain.errors import ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    Rigidity,
    TaskState,
)
from oncue.domain.rules.privacy import is_personal_scope
from oncue.domain.services.task_actions.context import ActionContext


def request_reschedule(ctx: ActionContext) -> None:
    task = ctx.task
    data = ctx.data
    task.state = TaskState.CONFLICT
    ctx.save()
    ctx.uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", ctx.now)
    ctx.uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", ctx.now)
    ctx.emit(
        "task.state_changed",
        {
            "task_id": task.task_id,
            "previous_state": ctx.previous_state.value,
            "new_state": task.state.value,
            "reason": str(data.get("reason", "")),
            "proposed_due_at": data.get("proposed_due_at"),
            "version": task.version,
        },
    )


def toggle_rigidity(ctx: ActionContext) -> None:
    task = ctx.task
    principal = ctx.principal
    data = ctx.data
    if principal.user_id != task.assignee_id and not is_personal_scope(task.scope_id):
        raise ValidationError(t("task.rigidity_assignee_only"))
    raw_rig = data.get("rigidity")
    if raw_rig in {Rigidity.HARD_LOCK.value, Rigidity.NEGOTIABLE.value}:
        task.rigidity = Rigidity(raw_rig)
    else:
        task.rigidity = Rigidity.HARD_LOCK if task.rigidity == Rigidity.NEGOTIABLE else Rigidity.NEGOTIABLE
    ctx.save()
    ctx.emit(
        "task.rigidity_changed",
        {"task_id": task.task_id, "rigidity": task.rigidity.value, "version": task.version},
        targets=(task.assignee_id,),
    )
