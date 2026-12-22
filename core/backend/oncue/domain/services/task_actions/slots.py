from __future__ import annotations

from oncue.domain.errors import (
    NotFoundError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import MAX_CHECKLIST_ITEM_VISUAL_UNITS, CanonicalFact, MissingSlot
from oncue.domain.rules.text_width import truncate_visual_width
from oncue.domain.services.task_actions.context import ActionContext


def fill_slot(ctx: ActionContext) -> None:
    task = ctx.task
    uow = ctx.uow
    data = ctx.data
    now = ctx.now
    slot_id = str(data.get("slot_id", ""))
    val = str(data.get("value", "")).strip()
    if not slot_id or not val:
        raise ValidationError(t("task.slot_fields_required"))
    target_slot = next((s for s in task.missing_slots if s.slot_id == slot_id), None)
    if target_slot is None:
        raise NotFoundError(t("task.slot_not_found"))
    task.missing_slots = [s for s in task.missing_slots if s.slot_id != slot_id]
    if bool(data.get("save_as_fact", False)):
        fact = CanonicalFact(
            fact_id=ctx.id_gen.new_id("fact"),
            scope_id=task.scope_id,
            label=str(data.get("fact_label") or target_slot.label)[:40],
            definition=str(
                data.get("fact_definition")
                or t("task.slot_fact_definition", title=task.title, label=target_slot.label)
            )[:240],
            value=val,
            version=1,
            semantic_version=1,
            updated_at=now,
        )
        uow.facts.save_fact(fact)
        task.fact_refs.append(fact.fact_id)
        task.fact_ack_versions[fact.fact_id] = fact.semantic_version
        ctx.extra_result["created_fact_id"] = fact.fact_id
    else:
        pair = t("task.slot_pair", label=target_slot.label, value=val)
        if len(task.checklist) < 3:
            task.checklist.append(truncate_visual_width(pair, MAX_CHECKLIST_ITEM_VISUAL_UNITS))
        else:
            task.deliverable = f"{task.deliverable + ' | ' if task.deliverable else ''}{pair}"
    ctx.save()
    ctx.emit("task.slot_filled", {"task_id": task.task_id, "slot_id": slot_id, "version": task.version})


def request_slot_fill(ctx: ActionContext) -> None:
    task = ctx.task
    data = ctx.data
    now = ctx.now
    slot_id = str(data.get("slot_id", ""))
    updated_slots: list[MissingSlot] = []
    found = False
    for s in task.missing_slots:
        if s.slot_id == slot_id:
            found = True
            updated_slots.append(
                MissingSlot(
                    slot_id=s.slot_id,
                    label=s.label,
                    requested=True,
                    requested_at=now,
                )
            )
        else:
            updated_slots.append(s)
    if not found:
        raise NotFoundError(t("task.slot_not_found"))
    task.missing_slots = updated_slots
    ctx.save(sync_calendar=False)
    target_uid = str(data.get("target_user_id") or task.creator_id)
    ctx.emit(
        "task.slot_requested",
        {
            "task_id": task.task_id,
            "slot_id": slot_id,
            "note": str(data.get("note", "")),
            "version": task.version,
        },
        targets=(target_uid,),
    )
