"""Assignment, calendar and notification rules shared by task workflows."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta

from oncue.domain.errors import (
    ForbiddenScopeError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    Rigidity,
    TaskCard,
    TaskState,
    TimeBlock,
    TimeMode,
)
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.dag import are_all_upstream_done
from oncue.domain.rules.governance import (
    can_assign_to_member,
)
from oncue.domain.rules.time_resolver import find_overlapping_blocks


def sync_time_block(uow: UnitOfWork, task: TaskCard) -> None:
    end_at = task.end_at
    if (
        task.state in {TaskState.READY, TaskState.WAITING}
        and task.time_mode == TimeMode.EXACT
        and end_at is not None
        and task.due_at is not None
        and task.assignee_id != "UNASSIGNED"
    ):
        uow.availability.upsert_task_block(
            TimeBlock(
                block_id=f"blk_{task.task_id}",
                user_id=task.assignee_id,
                source_type="task",
                source_id=task.task_id,
                start_at=task.due_at,
                end_at=end_at,
                rigidity=task.rigidity,
            )
        )
    else:
        uow.availability.delete_blocks_by_source("task", task.task_id)


def find_hard_lock_overlaps(
    uow: UnitOfWork,
    *,
    assignee_id: str,
    start_at: datetime,
    duration_minutes: int,
    exclude_task_id: str | None = None,
) -> tuple[list[TimeBlock], list[TimeBlock]]:
    """Return ``(hard_overlaps, all_blocks_in_window)`` for an EXACT assignee slot."""
    end_at = start_at + timedelta(minutes=duration_minutes)
    blocks = uow.availability.list_blocks_for_user(
        assignee_id,
        from_at=start_at - timedelta(days=1),
        to_at=end_at + timedelta(days=1),
    )
    overlaps = find_overlapping_blocks(start_at, end_at, blocks, exclude_source_id=exclude_task_id)
    hard_overlaps = [b for b in overlaps if b.rigidity == Rigidity.HARD_LOCK]
    return hard_overlaps, blocks


def resolve_ready_or_waiting(task: TaskCard, all_tasks: Mapping[str, TaskCard]) -> TaskState:
    """Resolve active READY vs WAITING state based on upstream task completion."""
    return TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING


def ensure_can_assign(
    uow: UnitOfWork,
    *,
    actor_id: str,
    scope_id: str,
    target_user_id: str,
) -> None:
    scope = uow.scopes.get_scope(scope_id)
    members_map = {m.user_id: m for m in uow.scopes.list_members(scope_id)}
    allowed, reason = can_assign_to_member(
        scope=scope,
        actor_user_id=actor_id,
        target_user_id=target_user_id,
        members_by_user=members_map,
    )
    if not allowed:
        raise ForbiddenScopeError(reason or t("task.assign_denied"))


def event_targets(task: TaskCard) -> tuple[str, ...]:
    targets = {task.creator_id}
    if task.assignee_id != "UNASSIGNED":
        targets.add(task.assignee_id)
    if task.pending_handoff_to:
        targets.add(task.pending_handoff_to)
    return tuple(sorted(targets))
