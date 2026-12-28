"""Deterministic DAG operations: cycle detection, hard-AND unlock, relay, and ripple simulation."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta

from oncue.domain.errors import CycleDetectedError
from oncue.domain.models import (
    RippleDownstreamItem,
    RippleImpact,
    SanitizedRadarBlock,
    TaskCard,
    TaskState,
    TimeBlock,
    TimeMode,
)
from oncue.domain.rules.time_resolver import find_overlapping_blocks


def detect_dependency_cycle(
    task_id: str,
    new_depends_on: list[str],
    all_tasks: dict[str, TaskCard],
) -> None:
    """Verify adding edges `dep -> task_id` introduces no directed cycle."""
    if task_id in new_depends_on:
        raise CycleDetectedError(
            f"Task '{task_id}' cannot depend on itself.",
            meta={"cycle_path": [task_id, task_id]},
        )

    # Search upward through existing dependencies starting from each proposed dependency.
    visited: set[str] = set()

    def dfs(current_id: str, path: list[str]) -> None:
        if current_id == task_id:
            raise CycleDetectedError(
                "Adding these dependencies would introduce a cycle in the task DAG.",
                meta={"cycle_path": [task_id, *path]},
            )
        if current_id in visited:
            return
        visited.add(current_id)
        node = all_tasks.get(current_id)
        if node is None:
            return
        for parent_id in node.depends_on:
            dfs(parent_id, [*path, parent_id])

    for dep_id in new_depends_on:
        dfs(dep_id, [dep_id])


def are_all_upstream_done(task: TaskCard, tasks_by_id: Mapping[str, TaskCard]) -> bool:
    if not task.depends_on:
        return True
    for dep_id in task.depends_on:
        dep = tasks_by_id.get(dep_id)
        if dep is None or dep.state != TaskState.DONE:
            return False
    return True


def waiting_progress(task: TaskCard, tasks_by_id: dict[str, TaskCard]) -> tuple[int, int, list[str]]:
    if not task.depends_on:
        return 0, 0, []
    done_count = 0
    pending_assignees: list[str] = []
    for dep_id in task.depends_on:
        dep = tasks_by_id.get(dep_id)
        if dep is not None and dep.state == TaskState.DONE:
            done_count += 1
        elif dep is not None:
            pending_assignees.append(dep.assignee_id)
        else:
            pending_assignees.append("UNASSIGNED")
    return done_count, len(task.depends_on), pending_assignees


def simulate_ripple(
    *,
    root_task: TaskCard,
    proposed_due_at: datetime,
    proposed_duration_minutes: int,
    tasks_by_id: dict[str, TaskCard],
    assignee_blocks: list[TimeBlock],
) -> RippleImpact:
    """Zero-LLM pure ripple simulation for downstream tasks and personal block conflicts."""
    proposed_end = proposed_due_at + timedelta(minutes=proposed_duration_minutes)
    overlapping = find_overlapping_blocks(
        proposed_due_at,
        proposed_end,
        assignee_blocks,
        exclude_source_id=root_task.task_id,
    )
    sanitized = tuple(
        SanitizedRadarBlock(start_at=b.start_at, end_at=b.end_at, rigidity=b.rigidity) for b in overlapping
    )
    has_hard = any(b.rigidity.value == "HARD_LOCK" for b in overlapping)
    has_neg = any(b.rigidity.value == "NEGOTIABLE" for b in overlapping)

    # Collect reachable subgraph from root_task and traverse in topological order
    # so diamond dependencies (e.g. A -> D and A -> B -> D) see all shifted parents first.
    children_map: dict[str, list[TaskCard]] = {}
    for t in tasks_by_id.values():
        if t.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
            continue
        for dep_id in t.depends_on:
            children_map.setdefault(dep_id, []).append(t)

    reachable: dict[str, TaskCard] = {}
    bfs_queue: list[TaskCard] = list(children_map.get(root_task.task_id, []))
    while bfs_queue:
        node = bfs_queue.pop(0)
        if node.task_id == root_task.task_id or node.task_id in reachable:
            continue
        reachable[node.task_id] = node
        bfs_queue.extend(children_map.get(node.task_id, []))

    in_degree: dict[str, int] = {
        tid: sum(1 for dep_id in t.depends_on if dep_id in reachable)
        for tid, t in reachable.items()
    }
    topo_queue: list[TaskCard] = [reachable[tid] for tid, deg in in_degree.items() if deg == 0]
    ordered_nodes: list[TaskCard] = []
    visited_topo: set[str] = set()
    while topo_queue:
        cur = topo_queue.pop(0)
        if cur.task_id in visited_topo:
            continue
        visited_topo.add(cur.task_id)
        ordered_nodes.append(cur)
        for ch in children_map.get(cur.task_id, []):
            if ch.task_id in in_degree:
                in_degree[ch.task_id] -= 1
                if in_degree[ch.task_id] <= 0 and ch.task_id not in visited_topo:
                    topo_queue.append(ch)
    # Fallback append for any anomalous cyclic nodes
    for tid, node in reachable.items():
        if tid not in visited_topo:
            ordered_nodes.append(node)

    projected_end_by_id: dict[str, datetime] = {root_task.task_id: proposed_end}
    downstream_items: list[RippleDownstreamItem] = []

    for child in ordered_nodes:
        earliest_dep_end: datetime | None = None
        for dep_id in child.depends_on:
            dep_end = projected_end_by_id.get(dep_id)
            if dep_end is None:
                dep_task = tasks_by_id.get(dep_id)
                if dep_task and dep_task.due_at is not None and dep_task.state != TaskState.DONE:
                    dep_end = dep_task.end_at or (
                        dep_task.due_at + timedelta(minutes=dep_task.duration_minutes)
                    )
            if dep_end is not None and (earliest_dep_end is None or dep_end > earliest_dep_end):
                earliest_dep_end = dep_end

        if child.time_mode == TimeMode.EXACT and child.due_at is not None and earliest_dep_end is not None:
            slack = int((child.due_at - earliest_dep_end).total_seconds() // 60)
            requires_shift = slack < 0
            proj_due: datetime | None = earliest_dep_end if requires_shift else child.due_at
            proj_end: datetime | None = proj_due + timedelta(minutes=child.duration_minutes) if proj_due else None
        else:
            slack = None
            requires_shift = False
            proj_due = child.due_at
            proj_end = (
                (child.due_at + timedelta(minutes=child.duration_minutes))
                if child.due_at is not None
                else earliest_dep_end
            )

        if proj_end is not None:
            projected_end_by_id[child.task_id] = proj_end

        downstream_items.append(
            RippleDownstreamItem(
                task_id=child.task_id,
                title=child.title,
                assignee_id=child.assignee_id,
                original_due_at=child.due_at,
                projected_due_at=proj_due,
                slack_minutes=slack,
                requires_shift=requires_shift,
            )
        )

    causes_cascade = any(item.requires_shift for item in downstream_items)
    return RippleImpact(
        task_id=root_task.task_id,
        proposed_due_at=proposed_due_at,
        proposed_duration_minutes=proposed_duration_minutes,
        has_hard_conflict=has_hard,
        has_negotiable_conflict=has_neg,
        conflicting_blocks=sanitized,
        downstream_impacts=tuple(downstream_items),
        causes_cascade=causes_cascade,
    )
