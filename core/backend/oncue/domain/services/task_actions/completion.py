from __future__ import annotations

from datetime import datetime, timedelta

from oncue.domain.errors import ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_TASK_DURATION_MINUTES,
    UNDO_GRACE_SECONDS,
    MemberStatus,
    TaskCard,
    TaskState,
    TimeMode,
)
from oncue.domain.rules.dag import are_all_upstream_done
from oncue.domain.rules.notifications import build_notification_if_eligible
from oncue.domain.rules.state_machine import validate_task_invariants
from oncue.domain.rules.text_width import visual_width
from oncue.domain.services.common import emit_domain_event, normalize_utc_or_aware
from oncue.domain.services.task_actions.context import ActionContext
from oncue.domain.services.task_support import (
    ensure_can_assign,
    find_hard_lock_overlaps,
    resolve_ready_or_waiting,
    sync_time_block,
)


def complete(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    now = ctx.now
    task.state = TaskState.DONE
    ctx.save()
    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
    uow.negotiations.close_open_for_task(
        task.task_id,
        status="WITHDRAWN",
        decision="reject",
        actor_id=ctx.principal.user_id,
        decided_at=now,
    )

    unlocked_ids = _unlock_downstream_tasks(ctx)
    ctx.extra_result["unlocked_task_ids"] = unlocked_ids
    ctx.extra_result["undo_deadline_at"] = (now + timedelta(seconds=UNDO_GRACE_SECONDS)).isoformat()
    ctx.emit(
        "task.completed",
        {
            "task_id": task.task_id,
            "unlocked_task_ids": unlocked_ids,
            "version": task.version,
        },
    )


def undo_complete(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    now = ctx.now
    if ctx.previous_state != TaskState.DONE:
        raise ValidationError(t("task.edit_closed"))
    audits = uow.tasks.list_audits(task.task_id)
    if audits and audits[-1].action in {"cancel", "ack_cancel"}:
        raise ValidationError(t("task.edit_closed"))
    all_tasks = {t_item.task_id: t_item for t_item in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
    restored_state = resolve_ready_or_waiting(task, all_tasks)
    if (
        restored_state == TaskState.READY
        and task.time_mode == TimeMode.EXACT
        and task.due_at is not None
        and task.assignee_id != "UNASSIGNED"
    ):
        hard_overlaps, _ = find_hard_lock_overlaps(
            uow,
            assignee_id=task.assignee_id,
            start_at=task.due_at,
            duration_minutes=task.duration_minutes,
            exclude_task_id=task.task_id,
        )
        if hard_overlaps:
            restored_state = TaskState.CONFLICT
    task.state = restored_state
    ctx.save()

    # Roll back downstream tasks that became READY from this task and cancel grace notifications
    reverted_ids: list[str] = []
    for child in uow.tasks.list_downstream_tasks(task.task_id, include_done=False):
        uow.notifications.cancel_pending_for_task(child.task_id, "UNLOCKED", now)
        if child.state == TaskState.READY:
            c_prev = child.version
            child.state = TaskState.WAITING
            child.version += 1
            child.updated_at = now
            uow.tasks.update_task(child, expected_version=c_prev)
            uow.notifications.cancel_pending_for_task(child.task_id, "DUE_SOON", now)
            reverted_ids.append(child.task_id)
    ctx.extra_result["reverted_task_ids"] = reverted_ids
    ctx.emit(
        "task.completion_undone", {"task_id": task.task_id, "reverted_task_ids": reverted_ids, "version": task.version}
    )


def complete_and_relay(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    principal = ctx.principal
    data = ctx.data
    now = ctx.now
    next_uid = str(data.get("next_assignee_id", "")).strip()
    next_title = str(data.get("next_title", "")).strip()
    if not next_uid or not next_title:
        raise ValidationError(t("task.relay_fields_required"))
    ensure_can_assign(
        uow,
        actor_id=principal.user_id or task.creator_id,
        scope_id=task.scope_id,
        target_user_id=next_uid,
    )
    next_member = uow.scopes.get_member(task.scope_id, next_uid)
    if next_member is None:
        raise ValidationError(t("task.relay_target_not_in_scope"))

    # Capture original non-done downstream tasks before completing
    downstream_before = uow.tasks.list_downstream_tasks(task.task_id, include_done=False)

    task.state = TaskState.DONE
    ctx.save()
    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
    uow.negotiations.close_open_for_task(
        task.task_id,
        status="WITHDRAWN",
        decision="reject",
        actor_id=principal.user_id,
        decided_at=now,
    )

    try:
        next_dur = int(data.get("next_duration_minutes", 60))
    except (TypeError, ValueError) as exc:
        raise ValidationError(t("task.relay_duration_int")) from exc
    if next_dur < 1 or next_dur > MAX_TASK_DURATION_MINUTES:
        raise ValidationError(t("task.relay_duration_range"))

    next_due: datetime | None = None
    if data.get("next_due_at"):
        try:
            next_due = normalize_utc_or_aware(
                datetime.fromisoformat(str(data["next_due_at"]).replace("Z", "+00:00")),
                now,
            )
        except ValueError as exc:
            raise ValidationError(t("task.val.summary")) from exc

    raw_checklist = data.get("next_checklist", [])
    if not isinstance(raw_checklist, list):
        raise ValidationError(t("task.val.summary"))
    clean_checklist = [str(c).strip() for c in raw_checklist if str(c).strip()]
    if len(clean_checklist) > 3 or any(
        visual_width(item) > MAX_CHECKLIST_ITEM_VISUAL_UNITS for item in clean_checklist
    ):
        raise ValidationError(t("task.val.summary"))

    relay_fact_refs = list(task.fact_refs)
    loaded_facts = uow.facts.get_facts_by_ids(relay_fact_refs)
    relay_fact_acks: dict[str, int] = {}
    for fid in relay_fact_refs:
        f_obj = loaded_facts.get(fid)
        if f_obj is not None:
            relay_fact_acks[fid] = f_obj.semantic_version
        elif fid in task.fact_ack_versions:
            relay_fact_acks[fid] = task.fact_ack_versions[fid]

    relay_state = (
        TaskState.READY
        if next_uid == principal.user_id or next_member.status == MemberStatus.SHADOW
        else TaskState.PENDING_CONFIRM
    )
    if relay_state == TaskState.READY and next_due is not None and next_uid != "UNASSIGNED":
        relay_overlaps, _ = find_hard_lock_overlaps(
            uow,
            assignee_id=next_uid,
            start_at=next_due,
            duration_minutes=next_dur,
        )
        if relay_overlaps:
            relay_state = TaskState.CONFLICT

    relay_task = TaskCard(
        task_id=ctx.id_gen.new_id("task"),
        scope_id=task.scope_id,
        creator_id=principal.user_id or task.creator_id,
        assignee_id=next_uid,
        state=relay_state,
        title=next_title,
        checklist=clean_checklist,
        due_at=next_due,
        duration_minutes=next_dur,
        time_mode=TimeMode.EXACT if next_due else TimeMode.TBD,
        depends_on=[task.task_id],
        fact_refs=relay_fact_refs,
        fact_ack_versions=relay_fact_acks,
        version=1,
        created_at=now,
        updated_at=now,
    )
    validate_task_invariants(relay_task)
    uow.tasks.create_task(relay_task)
    sync_time_block(uow, relay_task)

    # Re-wire existing downstream tasks from original task to relay task
    rewired_ids: list[str] = []
    for child in downstream_before:
        c_prev = child.version
        child.depends_on = [relay_task.task_id if d == task.task_id else d for d in child.depends_on]
        reverted_to_waiting = child.state == TaskState.READY
        if reverted_to_waiting:
            child.state = TaskState.WAITING
        child.version += 1
        child.updated_at = now
        uow.tasks.update_task(child, expected_version=c_prev)
        if reverted_to_waiting:
            uow.notifications.cancel_pending_for_task(child.task_id, "DUE_SOON", now)
            uow.notifications.cancel_pending_for_task(child.task_id, "UNLOCKED", now)
        rewired_ids.append(child.task_id)

    ctx.extra_result["relay_task_id"] = relay_task.task_id
    ctx.extra_result["rewired_downstream_ids"] = rewired_ids
    ctx.emit(
        "task.relayed",
        {
            "completed_task_id": task.task_id,
            "relay_task_id": relay_task.task_id,
            "rewired_downstream_ids": rewired_ids,
        },
        targets=(task.assignee_id, next_uid),
    )


def _unlock_downstream_tasks(ctx: ActionContext) -> list[str]:
    uow = ctx.uow
    completed_task = ctx.task
    now = ctx.now
    all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(completed_task.scope_id, include_done=True)}
    all_tasks[completed_task.task_id] = completed_task
    unlocked: list[str] = []
    for child in uow.tasks.list_downstream_tasks(completed_task.task_id, include_done=False):
        if child.state != TaskState.WAITING:
            continue
        if are_all_upstream_done(child, all_tasks):
            c_prev = child.version
            child.state = TaskState.READY
            child.version += 1
            child.updated_at = now
            uow.tasks.update_task(child, expected_version=c_prev)
            sync_time_block(uow, child)
            unlocked.append(child.task_id)

            if child.assignee_id != "UNASSIGNED":
                prefs = uow.users.get_preferences(child.assignee_id)
                scope = uow.scopes.get_scope(child.scope_id)
                rec_loc = prefs.locale if (prefs and prefs.locale) else uow.admin.get_settings().default_locale
                notif = build_notification_if_eligible(
                    notif_id=ctx.id_gen.new_id("ntf"),
                    task=child,
                    trigger_kind="UNLOCKED",
                    title=t("notif.unlocked.title", locale=rec_loc, title=child.title),
                    body=t("notif.unlocked.body", locale=rec_loc, completed_title=completed_task.title),
                    now=now,
                    prefs=prefs,
                    scope=scope,
                    use_undo_grace=True,
                )
                if notif:
                    uow.notifications.enqueue(notif)

            ctx.events.append(
                emit_domain_event(
                    uow,
                    ctx.id_gen,
                    ctx.clock,
                    event_type="task.unlocked",
                    scope_id=child.scope_id,
                    actor_id=ctx.principal.user_id,
                    target_user_ids=(child.assignee_id,),
                    payload={
                        "task_id": child.task_id,
                        "previous_state": TaskState.WAITING.value,
                        "new_state": TaskState.READY.value,
                        "unlocked_by_task_id": completed_task.task_id,
                        "unlocked_by_title": completed_task.title,
                        "version": child.version,
                    },
                )
            )
    return unlocked
