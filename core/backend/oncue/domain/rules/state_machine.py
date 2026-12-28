"""Task finite state machine, substantive diff detection, and locked-field validation."""

from __future__ import annotations

import json
from typing import Any

from oncue.domain.errors import InvalidStateTransitionError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_EXTENSIONS_BYTES,
    MAX_MISSING_SLOTS,
    MAX_TASK_DURATION_MINUTES,
    MAX_TITLE_VISUAL_UNITS,
    SUBSTANTIVE_FIELDS,
    SubstantiveFieldDiff,
    TaskAction,
    TaskCard,
    TaskState,
)
from oncue.domain.rules.text_width import visual_width

ALLOWED_ACTIONS_BY_STATE: dict[TaskState, frozenset[TaskAction]] = {
    TaskState.PENDING_CONFIRM: frozenset(
        {
            TaskAction.ACCEPT,
            TaskAction.DECLINE,
            TaskAction.REQUEST_RESCHEDULE,
            TaskAction.HANDOFF,
            TaskAction.TOGGLE_RIGIDITY,
            TaskAction.CANCEL,
            TaskAction.FILL_SLOT,
            TaskAction.REQUEST_SLOT_FILL,
        }
    ),
    TaskState.WAITING: frozenset(
        {
            TaskAction.REQUEST_RESCHEDULE,
            TaskAction.HANDOFF,
            TaskAction.TOGGLE_RIGIDITY,
            TaskAction.CANCEL,
            TaskAction.FILL_SLOT,
            TaskAction.REQUEST_SLOT_FILL,
        }
    ),
    TaskState.READY: frozenset(
        {
            TaskAction.REQUEST_RESCHEDULE,
            TaskAction.COMPLETE,
            TaskAction.HANDOFF,
            TaskAction.COMPLETE_AND_RELAY,
            TaskAction.TOGGLE_RIGIDITY,
            TaskAction.CANCEL,
            TaskAction.FILL_SLOT,
            TaskAction.REQUEST_SLOT_FILL,
        }
    ),
    TaskState.CONFLICT: frozenset(
        {
            TaskAction.ACCEPT,
            TaskAction.DECLINE,
            TaskAction.HANDOFF,
            TaskAction.CANCEL,
            TaskAction.FILL_SLOT,
            TaskAction.REQUEST_SLOT_FILL,
        }
    ),
    TaskState.DONE: frozenset({TaskAction.UNDO_COMPLETE}),
    TaskState.CANCELLED_NOTICE: frozenset({TaskAction.ACK_CANCEL}),
}


def validate_action_allowed(state: TaskState, action: TaskAction) -> None:
    allowed = ALLOWED_ACTIONS_BY_STATE.get(state, frozenset())
    if action not in allowed:
        raise InvalidStateTransitionError(
            t("task.invalid_action_state"),
            meta={
                "current_state": state.value,
                "allowed_actions": sorted(a.value for a in allowed),
            },
        )


def validate_task_invariants(task: TaskCard) -> None:
    field_errors: dict[str, str] = {}
    if not task.title.strip():
        field_errors["title"] = t("task.val.title_required")
    elif visual_width(task.title.strip()) > MAX_TITLE_VISUAL_UNITS:
        field_errors["title"] = t("task.val.title_too_long", max_units=MAX_TITLE_VISUAL_UNITS)

    if len(task.checklist) > MAX_CHECKLIST_ITEMS:
        field_errors["checklist"] = t("task.val.checklist_too_many", max_items=MAX_CHECKLIST_ITEMS)
    else:
        for idx, item in enumerate(task.checklist):
            if visual_width(item.strip()) > MAX_CHECKLIST_ITEM_VISUAL_UNITS:
                field_errors[f"checklist[{idx}]"] = t(
                    "task.val.checklist_item_too_long",
                    max_units=MAX_CHECKLIST_ITEM_VISUAL_UNITS,
                )

    if len(task.missing_slots) > MAX_MISSING_SLOTS:
        field_errors["missing_slots"] = t("task.val.missing_slots_too_many", max_slots=MAX_MISSING_SLOTS)

    if task.duration_minutes <= 0 or task.duration_minutes > MAX_TASK_DURATION_MINUTES:
        field_errors["duration_minutes"] = t("task.val.duration_range")

    ext_bytes = len(json.dumps(task.extensions, ensure_ascii=False).encode("utf-8"))
    if ext_bytes > MAX_EXTENSIONS_BYTES:
        field_errors["extensions"] = t("task.val.extensions_too_large", max_bytes=MAX_EXTENSIONS_BYTES)

    if field_errors:
        raise ValidationError(
            t("task.val.summary"),
            meta={"fields": field_errors},
        )


def compute_substantive_diff(before: dict[str, Any], after: dict[str, Any]) -> list[SubstantiveFieldDiff]:
    diffs: list[SubstantiveFieldDiff] = []
    for field_name in sorted(SUBSTANTIVE_FIELDS):
        prev_val = before.get(field_name)
        next_val = after.get(field_name)
        if prev_val != next_val:
            diffs.append(
                SubstantiveFieldDiff(
                    field_name=field_name,
                    before=prev_val,
                    after=next_val,
                )
            )
    return diffs
