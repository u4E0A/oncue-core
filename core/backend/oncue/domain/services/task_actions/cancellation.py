from __future__ import annotations

from oncue.domain.errors import ForbiddenScopeError
from oncue.domain.i18n import t
from oncue.domain.models import TaskState
from oncue.domain.rules.governance import can_cancel_task
from oncue.domain.rules.notifications import build_notification_if_eligible
from oncue.domain.services.task_actions.context import ActionContext


def cancel(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    principal = ctx.principal
    data = ctx.data
    now = ctx.now
    if principal.user_id:
        scope_obj = uow.scopes.get_scope(task.scope_id)
        members_map = {m.user_id: m for m in uow.scopes.list_members(task.scope_id)}
        cancel_ok, cancel_reason = can_cancel_task(
            scope=scope_obj,
            actor_user_id=principal.user_id,
            task=task,
            members_by_user=members_map,
        )
        if not cancel_ok:
            raise ForbiddenScopeError(cancel_reason or t("task.cancel_denied"))
    if ctx.previous_state in {TaskState.PENDING_CONFIRM, TaskState.WAITING, TaskState.CONFLICT}:
        # Silent archive if not yet READY
        task.state = TaskState.DONE
    else:  # TaskState.READY -> CANCELLED_NOTICE high-priority alert
        task.state = TaskState.CANCELLED_NOTICE
    ctx.save()
    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
    uow.negotiations.close_open_for_task(
        task.task_id,
        status="WITHDRAWN",
        decision="cancel_task",
        actor_id=principal.user_id,
        decided_at=now,
    )
    if task.state == TaskState.CANCELLED_NOTICE and task.assignee_id != "UNASSIGNED":
        prefs = uow.users.get_preferences(task.assignee_id)
        scope = uow.scopes.get_scope(task.scope_id)
        rec_loc = prefs.locale if (prefs and prefs.locale) else uow.admin.get_settings().default_locale
        notif = build_notification_if_eligible(
            notif_id=ctx.id_gen.new_id("ntf"),
            task=task,
            trigger_kind="CANCELLED",
            title=t("notif.cancelled.title", locale=rec_loc, title=task.title),
            body=t("notif.cancelled.body", locale=rec_loc),
            now=now,
            prefs=prefs,
            scope=scope,
            bypass_cooldown=True,
        )
        if notif:
            uow.notifications.enqueue(notif)
    ctx.emit(
        "task.cancelled",
        {
            "task_id": task.task_id,
            "state": task.state.value,
            "reason": str(data.get("reason", "")),
            "version": task.version,
        },
    )


def ack_cancel(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    now = ctx.now
    task.state = TaskState.DONE
    ctx.save()
    uow.notifications.cancel_pending_for_task(task.task_id, "CANCELLED", now)
    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
    for child in uow.tasks.list_downstream_tasks(task.task_id, include_done=False):
        c_prev = child.version
        child.upstream_cancelled = True
        child.version += 1
        child.updated_at = now
        uow.tasks.update_task(child, expected_version=c_prev)
    ctx.emit("task.cancel_acked", {"task_id": task.task_id, "version": task.version})
