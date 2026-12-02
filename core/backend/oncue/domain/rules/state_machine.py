"""Task finite state machine, substantive diff detection, and locked-field validation."""

from __future__ import annotations

import json
from typing import Any

from oncue.domain.errors import InvalidStateTransitionError, ValidationError
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_EXTENSIONS_BYTES,
    MAX_MISSING_SLOTS,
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
            f"Action '{action.value}' is not allowed while task is in state '{state.value}'.",
            meta={
                "current_state": state.value,
                "allowed_actions": sorted(a.value for a in allowed),
            },
        )


def validate_task_invariants(task: TaskCard) -> None:
    field_errors: dict[str, str] = {}
    if not task.title.strip():
        field_errors["title"] = "任务标题不能为空。"
    elif visual_width(task.title.strip()) > MAX_TITLE_VISUAL_UNITS:
        field_errors["title"] = (
            f"任务标题不能超过 {MAX_TITLE_VISUAL_UNITS} 个字符宽度（约 15 个汉字或 30 个英文字符）。"
        )

    if len(task.checklist) > MAX_CHECKLIST_ITEMS:
        field_errors["checklist"] = f"检查清单最多 {MAX_CHECKLIST_ITEMS} 条。"
    else:
        for idx, item in enumerate(task.checklist):
            if visual_width(item.strip()) > MAX_CHECKLIST_ITEM_VISUAL_UNITS:
                field_errors[f"checklist[{idx}]"] = (
                    f"单条清单不能超过 {MAX_CHECKLIST_ITEM_VISUAL_UNITS} 个字符宽度（约 25 个汉字或 50 个英文字符）。"
                )

    if len(task.missing_slots) > MAX_MISSING_SLOTS:
        field_errors["missing_slots"] = f"虚线空槽位最多 {MAX_MISSING_SLOTS} 个。"

    if task.duration_minutes <= 0 or task.duration_minutes > 24 * 60:
        field_errors["duration_minutes"] = "预计时长须在 1 至 1440 分钟之间。"

    ext_bytes = len(json.dumps(task.extensions, ensure_ascii=False).encode("utf-8"))
    if ext_bytes > MAX_EXTENSIONS_BYTES:
        field_errors["extensions"] = f"扩展字段 JSON 体积不得超过 {MAX_EXTENSIONS_BYTES} 字节。"

    if field_errors:
        raise ValidationError(
            "Task card violates canonical four-element constraints.",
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
