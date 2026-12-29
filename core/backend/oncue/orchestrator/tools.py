"""Controlled read-only domain tool wrappers exposed to LangGraph nodes."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any

from oncue.domain.models import Principal, TaskCard
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.privacy import is_personal_scope, sanitize_time_blocks
from oncue.domain.rules.time_resolver import find_overlapping_blocks, suggest_free_slots


class DomainTools:
    def __init__(self, uow_factory: Callable[[], UnitOfWork]) -> None:
        self._uow_factory = uow_factory

    def search_archive_tasks(
        self,
        principal: Principal,
        scope_id: str,
        query: str,
        *,
        limit: int = 8,
    ) -> list[dict[str, Any]]:
        with self._uow_factory() as uow:
            if is_personal_scope(scope_id) and scope_id != f"personal/{principal.user_id}":
                return []
            tasks = uow.tasks.search_tasks(query, [scope_id], include_archive=True, limit=limit)
            return [
                {
                    "task_id": t.task_id,
                    "title": t.title,
                    "state": t.state.value,
                    "assignee_id": t.assignee_id,
                    "due_at": t.due_at.isoformat() if t.due_at else None,
                    "deliverable": t.deliverable,
                }
                for t in tasks
            ]

    def lookup_fact(self, scope_id: str, keyword: str) -> list[dict[str, Any]]:
        with self._uow_factory() as uow:
            facts = uow.facts.list_facts_in_scope(scope_id)
            kw = keyword.strip().lower()
            matched = [
                f
                for f in facts
                if not kw or kw in f.label.lower() or kw in f.definition.lower() or kw in f.value.lower()
            ]
            return [
                {
                    "fact_id": f.fact_id,
                    "label": f.label,
                    "definition": f.definition,
                    "value": f.value,
                }
                for f in matched[:10]
            ]

    def get_member_radar(
        self,
        scope_id: str,
        member_uid: str,
        *,
        from_at: datetime,
        to_at: datetime,
        duration_minutes: int = 60,
    ) -> dict[str, Any]:
        from datetime import timedelta

        with self._uow_factory() as uow:
            scope = uow.scopes.get_scope(scope_id)
            blocks = uow.availability.list_blocks_for_user(member_uid, from_at=from_at, to_at=to_at)
            sanitized = sanitize_time_blocks(blocks)
            slot_end = max(to_at, from_at + timedelta(days=8))
            slot_blocks = (
                blocks
                if slot_end <= to_at
                else uow.availability.list_blocks_for_user(
                    member_uid, from_at=from_at - timedelta(days=1), to_at=slot_end
                )
            )
            prefs = uow.users.get_preferences(member_uid)
            suggestions = suggest_free_slots(
                search_from=from_at,
                duration_minutes=duration_minutes,
                blocks=slot_blocks,
                prefs=prefs,
                scope=scope,
            )
            return {
                "user_id": member_uid,
                "blocks": [
                    {
                        "start_at": b.start_at.isoformat(),
                        "end_at": b.end_at.isoformat(),
                        "rigidity": b.rigidity.value,
                    }
                    for b in sanitized
                ],
                "suggested_slots": [
                    {"start_at": s.start_at.isoformat(), "end_at": s.end_at.isoformat()} for s in suggestions
                ],
            }

    def check_conflicts(
        self,
        scope_id: str,
        proposals: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Deterministic conflict check across candidate proposals without writing DB."""
        conflicts: list[dict[str, Any]] = []
        with self._uow_factory() as uow:
            scope = uow.scopes.get_scope(scope_id)
            for item in proposals:
                uid = str(item.get("assignee_id", "UNASSIGNED"))
                due_iso = item.get("exact_datetime")
                dur = int(item.get("duration_minutes", 60))
                if uid == "UNASSIGNED" or not due_iso:
                    continue
                due_dt = datetime.fromisoformat(str(due_iso))
                from datetime import timedelta

                end_dt = due_dt + timedelta(minutes=dur)
                blocks = uow.availability.list_blocks_for_user(
                    uid,
                    from_at=due_dt - timedelta(days=1),
                    to_at=max(end_dt + timedelta(days=1), due_dt + timedelta(days=8)),
                )
                overlaps = find_overlapping_blocks(due_dt, end_dt, blocks)
                hard = [b for b in overlaps if b.rigidity.value == "HARD_LOCK"]
                if hard:
                    prefs = uow.users.get_preferences(uid)
                    sug = suggest_free_slots(
                        search_from=due_dt,
                        duration_minutes=dur,
                        blocks=blocks,
                        prefs=prefs,
                        scope=scope,
                    )
                    conflicts.append(
                        {
                            "draft_id": item.get("draft_id"),
                            "assignee_id": uid,
                            "reason": "HARD_LOCK_CONFLICT",
                            "suggested_slots": [
                                {"start_at": s.start_at.isoformat(), "end_at": s.end_at.isoformat()} for s in sug
                            ],
                        }
                    )
        return conflicts

    def simulate_ripple_for_task(
        self,
        task_id: str,
        proposed_due_at: datetime,
    ) -> dict[str, Any] | None:
        with self._uow_factory() as uow:
            task: TaskCard | None = uow.tasks.get_task(task_id)
            if task is None:
                return None
            from datetime import timedelta

            all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
            blocks = uow.availability.list_blocks_for_user(
                task.assignee_id,
                from_at=proposed_due_at - timedelta(days=1),
                to_at=proposed_due_at + timedelta(days=7),
            )
            impact = simulate_ripple(
                root_task=task,
                proposed_due_at=proposed_due_at,
                proposed_duration_minutes=task.duration_minutes,
                tasks_by_id=all_tasks,
                assignee_blocks=blocks,
            )
            return {
                "has_hard_conflict": impact.has_hard_conflict,
                "causes_cascade": impact.causes_cascade,
                "downstream_count": len(impact.downstream_impacts),
                "shift_count": sum(1 for d in impact.downstream_impacts if d.requires_shift),
            }
