"""Assignment, calendar and notification rules shared by task workflows."""

from __future__ import annotations

from datetime import timedelta

from oncue.domain.errors import (
    ForbiddenScopeError,
)
from oncue.domain.models import (
    TaskCard,
    TaskState,
    TimeBlock,
    TimeMode,
)
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.governance import (
    can_assign_to_member,
)


def sync_time_block(uow: UnitOfWork, task: TaskCard) -> None:
    if (
        task.state in {TaskState.READY, TaskState.WAITING}
        and task.time_mode == TimeMode.EXACT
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
                end_at=task.due_at + timedelta(minutes=task.duration_minutes),
                rigidity=task.rigidity,
            )
        )
    else:
        uow.availability.delete_blocks_by_source("task", task.task_id)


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
        raise ForbiddenScopeError(reason or "当前权限设置不允许将任务指派给他人。")


def event_targets(task: TaskCard) -> tuple[str, ...]:
    targets = {task.creator_id}
    if task.assignee_id != "UNASSIGNED":
        targets.add(task.assignee_id)
    if task.pending_handoff_to:
        targets.add(task.pending_handoff_to)
    return tuple(sorted(targets))
