"""Deterministic task creation, edits, actions and ripple previews."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from oncue.domain.errors import (
    HardLockConflictError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.models import (
    DomainEvent,
    MemberStatus,
    MissingSlot,
    Principal,
    Rigidity,
    RippleImpact,
    SourceSpan,
    TaskAction,
    TaskAuditEntry,
    TaskCard,
    TaskState,
    TimeMode,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.dag import (
    are_all_upstream_done,
    detect_dependency_cycle,
    simulate_ripple,
)
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    ensure_task_readable,
    is_personal_scope,
    sanitize_time_blocks,
)
from oncue.domain.rules.state_machine import (
    compute_substantive_diff,
    validate_action_allowed,
    validate_task_invariants,
)
from oncue.domain.rules.time_resolver import find_overlapping_blocks, suggest_free_slots
from oncue.domain.services.common import emit_domain_event, member_scope_ids_for_shared_links
from oncue.domain.services.task_actions import ACTION_HANDLERS
from oncue.domain.services.task_actions.context import ActionContext
from oncue.domain.services.task_support import ensure_can_assign, event_targets, sync_time_block


class TaskService:
    def __init__(self, uow_factory: object, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def get_task(self, principal: Principal, task_id: str) -> TaskCard:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(task.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_task_readable(
                principal, task, is_scope_member=is_member, links=links, member_scope_ids=member_scope_ids
            )
            return task

    def get_by_external_ref(self, principal: Principal, system: str, external_id: str) -> TaskCard:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            if not principal.user_id and not principal.allowed_scope_ids:
                raise NotFoundError("未找到匹配的外部关联任务。")
            scope_ids: list[str] = []
            if principal.user_id:
                scope_ids.append(f"personal/{principal.user_id}")
                scope_ids.extend(s.scope_id for s in uow.scopes.list_scopes_for_user(principal.user_id))
            if principal.allowed_scope_ids is not None:
                scope_ids = [s for s in scope_ids if s in principal.allowed_scope_ids] or list(
                    principal.allowed_scope_ids
                )
            task = uow.tasks.get_by_external_ref(system, external_id, scope_ids)
            if task is None:
                raise NotFoundError("未找到匹配的外部关联任务。")
            return task

    def list_history(self, principal: Principal, task_id: str) -> list[TaskAuditEntry]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(task.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_task_readable(
                principal, task, is_scope_member=is_member, links=links, member_scope_ids=member_scope_ids
            )
            return uow.tasks.list_audits(task_id)

    def create_task(
        self,
        principal: Principal,
        scope_id: str,
        *,
        title: str,
        checklist: list[str] | None = None,
        deliverable: str | None = None,
        assignee_id: str | None = None,
        due_at: datetime | None = None,
        duration_minutes: int = 60,
        time_mode: TimeMode = TimeMode.TBD,
        flex_window_end: datetime | None = None,
        rigidity: Rigidity = Rigidity.NEGOTIABLE,
        depends_on: list[str] | None = None,
        fact_refs: list[str] | None = None,
        missing_slots: list[str] | None = None,
        source_spans: list[SourceSpan] | None = None,
        source_text: str | None = None,
        external_refs: dict[str, str] | None = None,
        extensions: dict[str, dict[str, Any]] | None = None,
        mark_conflict_on_hard_lock: bool = False,
    ) -> tuple[TaskCard, list[DomainEvent]]:
        ensure_permission(principal, "tasks:write")
        actor_id = principal.user_id or "bot"
        now = self._clock.now()

        with self._uow() as uow:
            if uow.scopes.get_scope(scope_id) is None:
                raise NotFoundError("工作区不存在。")
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

            target_assignee = assignee_id or (
                principal.user_id if is_personal_scope(scope_id) and principal.user_id else "UNASSIGNED"
            )
            assignee_member = None
            if target_assignee != "UNASSIGNED":
                assignee_member = uow.scopes.get_member(scope_id, target_assignee)
                if assignee_member is None:
                    raise ValidationError("目标成员不在当前工作区内。")

            task_id = self._id_gen.new_id("task")
            dep_ids = list(dict.fromkeys(depends_on or []))
            all_scope_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(scope_id, include_done=True)}
            for dep_id in dep_ids:
                if dep_id not in all_scope_tasks:
                    raise NotFoundError(f"前置任务 '{dep_id}' 不存在。")
            if dep_ids:
                detect_dependency_cycle(task_id, dep_ids, all_scope_tasks)

            # Determine initial state cleanly
            is_shadow = assignee_member is not None and assignee_member.status == MemberStatus.SHADOW
            is_self_or_personal = is_personal_scope(scope_id) or (
                target_assignee == actor_id and target_assignee != "UNASSIGNED"
            )
            all_deps_done = all(all_scope_tasks[d].state == TaskState.DONE for d in dep_ids)

            if is_self_or_personal or is_shadow:
                initial_state = TaskState.READY if all_deps_done else TaskState.WAITING
            else:
                initial_state = TaskState.PENDING_CONFIRM

            # Check hard lock conflict when assigning exact slot to a real user
            if time_mode == TimeMode.EXACT and due_at is not None and target_assignee != "UNASSIGNED" and not is_shadow:
                if due_at.tzinfo is None:
                    due_at = due_at.replace(tzinfo=now.tzinfo)
                end_at = due_at + timedelta(minutes=duration_minutes)
                blocks = uow.availability.list_blocks_for_user(
                    target_assignee,
                    from_at=due_at - timedelta(days=1),
                    to_at=end_at + timedelta(days=1),
                )
                overlaps = find_overlapping_blocks(due_at, end_at, blocks)
                hard_overlaps = [b for b in overlaps if b.rigidity == Rigidity.HARD_LOCK]
                if hard_overlaps:
                    if mark_conflict_on_hard_lock:
                        initial_state = TaskState.CONFLICT
                    else:
                        prefs = uow.users.get_preferences(target_assignee)
                        scope = uow.scopes.get_scope(scope_id)
                        suggestions = suggest_free_slots(
                            search_from=due_at,
                            duration_minutes=duration_minutes,
                            blocks=blocks,
                            prefs=prefs,
                            scope=scope,
                        )
                        raise HardLockConflictError(
                            "目标时段已有锁定日程，无法直接排入。",
                            meta={
                                "conflicting_blocks": [
                                    {
                                        "start_at": b.start_at.isoformat(),
                                        "end_at": b.end_at.isoformat(),
                                        "rigidity": b.rigidity.value,
                                    }
                                    for b in sanitize_time_blocks(hard_overlaps)
                                ],
                                "suggested_slots": [
                                    {
                                        "start_at": s.start_at.isoformat(),
                                        "end_at": s.end_at.isoformat(),
                                    }
                                    for s in suggestions
                                ],
                            },
                        )

            clean_fact_refs = list(dict.fromkeys(fact_refs or []))
            fact_ack_versions: dict[str, int] = {}
            for fid in clean_fact_refs:
                f_obj = uow.facts.get_fact(fid)
                if f_obj is not None:
                    fact_ack_versions[fid] = f_obj.semantic_version

            slots = [
                MissingSlot(slot_id=self._id_gen.new_id("ms"), label=lbl.strip()[:24])
                for lbl in (missing_slots or [])
                if lbl.strip()
            ]
            task = TaskCard(
                task_id=task_id,
                scope_id=scope_id,
                creator_id=actor_id,
                assignee_id=target_assignee,
                state=initial_state,
                title=title.strip(),
                checklist=[c.strip() for c in (checklist or []) if c.strip()],
                deliverable=deliverable.strip() if deliverable else None,
                due_at=due_at,
                duration_minutes=duration_minutes,
                time_mode=time_mode,
                flex_window_end=flex_window_end,
                rigidity=rigidity,
                depends_on=dep_ids,
                fact_refs=clean_fact_refs,
                fact_ack_versions=fact_ack_versions,
                missing_slots=slots,
                source_spans=list(source_spans or []),
                source_text=source_text,
                external_refs=dict(external_refs or {}),
                extensions=dict(extensions or {}),
                version=1,
                created_at=now,
                updated_at=now,
            )
            ensure_can_assign(
                uow,
                actor_id=actor_id,
                scope_id=scope_id,
                target_user_id=target_assignee,
            )
            validate_task_invariants(task)
            uow.tasks.create_task(task)
            sync_time_block(uow, task)
            uow.tasks.append_audit(
                TaskAuditEntry(
                    audit_id=self._id_gen.new_id("aud"),
                    task_id=task.task_id,
                    actor_id=actor_id,
                    action="create",
                    diff={"state": task.state.value, "assignee_id": task.assignee_id},
                    created_at=now,
                )
            )
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="task.created",
                scope_id=task.scope_id,
                actor_id=actor_id,
                target_user_ids=event_targets(task),
                payload={
                    "task_id": task.task_id,
                    "scope_id": task.scope_id,
                    "state": task.state.value,
                    "version": task.version,
                },
            )
            uow.commit()
            return task, [evt]

    def update_task(
        self,
        principal: Principal,
        task_id: str,
        *,
        expected_version: int | None = None,
        title: str | None = None,
        checklist: list[str] | None = None,
        deliverable: str | None = None,
        clear_deliverable: bool = False,
        due_at: datetime | None = None,
        clear_due_at: bool = False,
        duration_minutes: int | None = None,
        time_mode: TimeMode | None = None,
        flex_window_end: datetime | None = None,
        depends_on: list[str] | None = None,
        fact_refs: list[str] | None = None,
        unlock_fields: list[str] | None = None,
        extensions: dict[str, dict[str, Any]] | None = None,
        external_refs: dict[str, str] | None = None,
        assignee_id: str | None = None,
    ) -> tuple[TaskCard, list[DomainEvent]]:
        ensure_permission(principal, "tasks:write")
        now = self._clock.now()
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            ensure_scope_access(principal, task.scope_id, is_member=is_member, write=True)
            if task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
                raise InvalidStateTransitionError("已完成或已取消的任务不支持直接修改。")

            prev_version = task.version
            before_snapshot = {
                "title": task.title,
                "checklist": list(task.checklist),
                "deliverable": task.deliverable,
                "due_at": task.due_at.isoformat() if task.due_at else None,
                "depends_on": list(task.depends_on),
            }

            if title is not None:
                task.title = title.strip()
                task.locked_fields.add("title")
            if checklist is not None:
                task.checklist = [c.strip() for c in checklist if c.strip()]
                task.locked_fields.add("checklist")
            if clear_deliverable:
                task.deliverable = None
                task.locked_fields.add("deliverable")
            elif deliverable is not None:
                task.deliverable = deliverable.strip() or None
                task.locked_fields.add("deliverable")
            if time_mode is not None:
                task.time_mode = time_mode
                task.locked_fields.add("time_mode")
            if clear_due_at:
                task.due_at = None
                task.locked_fields.add("due_at")
            elif due_at is not None:
                if due_at.tzinfo is None:
                    due_at = due_at.replace(tzinfo=now.tzinfo)
                task.due_at = due_at
                if task.time_mode == TimeMode.TBD:
                    task.time_mode = TimeMode.EXACT
                task.locked_fields.add("due_at")
            if duration_minutes is not None:
                task.duration_minutes = duration_minutes
                task.locked_fields.add("duration_minutes")
            if flex_window_end is not None:
                task.flex_window_end = flex_window_end
            if depends_on is not None:
                all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
                for dep_id in depends_on:
                    if dep_id not in all_tasks:
                        raise NotFoundError(f"前置任务 '{dep_id}' 不存在。")
                detect_dependency_cycle(task.task_id, depends_on, all_tasks)
                task.depends_on = list(dict.fromkeys(depends_on))
                task.locked_fields.add("depends_on")
            if fact_refs is not None:
                clean_refs = list(dict.fromkeys(fact_refs))
                for fid in clean_refs:
                    if fid not in task.fact_ack_versions:
                        f_obj = uow.facts.get_fact(fid)
                        if f_obj is not None:
                            task.fact_ack_versions[fid] = f_obj.semantic_version
                task.fact_refs = clean_refs
            if extensions is not None:
                task.extensions = extensions
            if external_refs is not None:
                task.external_refs = external_refs
            if unlock_fields:
                for uf in unlock_fields:
                    task.locked_fields.discard(uf)

            # Check hard lock conflict when changing scheduled time or restoring EXACT schedule
            schedule_edited = (
                due_at is not None or clear_due_at or time_mode is not None or duration_minutes is not None
            )
            if (
                schedule_edited
                and task.time_mode == TimeMode.EXACT
                and task.due_at is not None
                and task.assignee_id != "UNASSIGNED"
            ):
                end_at = task.due_at + timedelta(minutes=task.duration_minutes)
                blocks = uow.availability.list_blocks_for_user(
                    task.assignee_id,
                    from_at=task.due_at - timedelta(days=1),
                    to_at=end_at + timedelta(days=1),
                )
                overlaps = find_overlapping_blocks(task.due_at, end_at, blocks, exclude_source_id=task.task_id)
                hard_overlaps = [b for b in overlaps if b.rigidity == Rigidity.HARD_LOCK]
                if hard_overlaps:
                    raise HardLockConflictError(
                        "目标时段已有锁定日程，无法改期到此时间。",
                        meta={
                            "conflicting_blocks": [
                                {
                                    "start_at": b.start_at.isoformat(),
                                    "end_at": b.end_at.isoformat(),
                                    "rigidity": b.rigidity.value,
                                }
                                for b in sanitize_time_blocks(hard_overlaps)
                            ]
                        },
                    )

            after_snapshot = {
                "title": task.title,
                "checklist": list(task.checklist),
                "deliverable": task.deliverable,
                "due_at": task.due_at.isoformat() if task.due_at else None,
                "depends_on": list(task.depends_on),
            }
            diffs = compute_substantive_diff(before_snapshot, after_snapshot)
            previous_state = task.state

            # READY substantive changes by non-assignee trigger re-confirmation with Diff
            if (
                task.state == TaskState.READY
                and diffs
                and principal.user_id != task.assignee_id
                and not is_personal_scope(task.scope_id)
                and task.assignee_id != "UNASSIGNED"
            ):
                member = uow.scopes.get_member(task.scope_id, task.assignee_id)
                if member is None or member.status != MemberStatus.SHADOW:
                    task.state = TaskState.PENDING_CONFIRM
                    task.pending_diff = diffs

            # Recover from CONFLICT when schedule fields were updated cleanly past hard-lock checks
            if task.state == TaskState.CONFLICT and schedule_edited:
                is_self_or_shadow = (
                    is_personal_scope(task.scope_id)
                    or principal.user_id == task.assignee_id
                    or task.assignee_id == "UNASSIGNED"
                )
                if not is_self_or_shadow:
                    member = uow.scopes.get_member(task.scope_id, task.assignee_id)
                    is_self_or_shadow = member is not None and member.status == MemberStatus.SHADOW
                if not is_self_or_shadow and diffs:
                    task.state = TaskState.PENDING_CONFIRM
                    task.pending_diff = diffs
                else:
                    all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
                    task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING

            # Recompute READY vs WAITING if deps changed while active
            elif task.state in {TaskState.READY, TaskState.WAITING}:
                all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
                if not are_all_upstream_done(task, all_tasks):
                    task.state = TaskState.WAITING
                elif previous_state == TaskState.WAITING:
                    task.state = TaskState.READY

            if assignee_id is not None:
                clean_assignee = assignee_id.strip() or "UNASSIGNED"
                ensure_can_assign(
                    uow,
                    actor_id=principal.user_id or task.creator_id,
                    scope_id=task.scope_id,
                    target_user_id=clean_assignee,
                )
                target_member = None
                if clean_assignee != "UNASSIGNED":
                    target_member = uow.scopes.get_member(task.scope_id, clean_assignee)
                    if target_member is None:
                        raise NotFoundError("指派对象不在当前工作区内。")
                if clean_assignee != task.assignee_id:
                    task.assignee_id = clean_assignee
                    task.pending_handoff_to = None
                    if clean_assignee == "UNASSIGNED":
                        task.state = TaskState.CONFLICT
                    elif clean_assignee == principal.user_id or (
                        target_member is not None and target_member.status == MemberStatus.SHADOW
                    ):
                        all_tasks = {
                            t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
                        }
                        task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING
                    else:
                        task.state = TaskState.PENDING_CONFIRM
                    uow.negotiations.close_open_for_task(
                        task.task_id,
                        status="ACCEPTED",
                        decision="reassign",
                        actor_id=principal.user_id,
                        decided_at=now,
                        kinds=("direct_decline",),
                    )

            validate_task_invariants(task)
            task.version += 1
            task.updated_at = now
            uow.tasks.update_task(task, expected_version=expected_version or prev_version)
            sync_time_block(uow, task)
            if schedule_edited:
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)

            uow.tasks.append_audit(
                TaskAuditEntry(
                    audit_id=self._id_gen.new_id("aud"),
                    task_id=task.task_id,
                    actor_id=principal.user_id,
                    action="patch",
                    diff={
                        "diffs": [{"field": d.field_name, "before": d.before, "after": d.after} for d in diffs],
                        "previous_state": previous_state.value,
                        "new_state": task.state.value,
                    },
                    created_at=now,
                )
            )
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="task.updated",
                scope_id=task.scope_id,
                actor_id=principal.user_id,
                target_user_ids=event_targets(task),
                payload={
                    "task_id": task.task_id,
                    "scope_id": task.scope_id,
                    "state": task.state.value,
                    "version": task.version,
                    "has_pending_diff": bool(task.pending_diff),
                },
            )
            uow.commit()
            return task, [evt]

    def perform_action(
        self,
        principal: Principal,
        task_id: str,
        action: TaskAction | str,
        payload: dict[str, Any] | None = None,
        *,
        expected_version: int | None = None,
    ) -> tuple[TaskCard, list[DomainEvent], dict[str, Any]]:
        ensure_permission(principal, "tasks:act")
        action = TaskAction(action)
        data = payload or {}
        now = self._clock.now()

        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            ensure_scope_access(principal, task.scope_id, is_member=is_member, write=True)
            validate_action_allowed(task.state, action)

            ctx = ActionContext(
                uow=uow,
                task=task,
                principal=principal,
                data=data,
                now=now,
                clock=self._clock,
                id_gen=self._id_gen,
                previous_state=task.state,
                expected_version=expected_version or task.version,
            )
            ACTION_HANDLERS[action](ctx)

            if action in {TaskAction.ACCEPT, TaskAction.COMPLETE} and principal.user_id:
                uow.negotiations.close_open_for_task(
                    task.task_id,
                    status="WITHDRAWN",
                    decision="accept",
                    actor_id=principal.user_id,
                    decided_at=now,
                    kinds=("counter_proposal",),
                    initiator_id=principal.user_id,
                )

            uow.tasks.append_audit(
                TaskAuditEntry(
                    audit_id=self._id_gen.new_id("aud"),
                    task_id=task.task_id,
                    actor_id=principal.user_id,
                    action=action.value,
                    diff={
                        "previous_state": ctx.previous_state.value,
                        "new_state": task.state.value,
                        "payload": data,
                    },
                    created_at=now,
                )
            )
            uow.commit()
            return task, ctx.events, ctx.extra_result

    def preview_ripple(
        self,
        principal: Principal,
        task_id: str,
        *,
        proposed_due_at: datetime,
        proposed_duration_minutes: int | None = None,
    ) -> RippleImpact:
        ensure_permission(principal, "tasks:read")
        now = self._clock.now()
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError("任务不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(task.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_task_readable(
                principal, task, is_scope_member=is_member, links=links, member_scope_ids=member_scope_ids
            )

            if proposed_due_at.tzinfo is None:
                proposed_due_at = proposed_due_at.replace(tzinfo=now.tzinfo)
            dur = proposed_duration_minutes or task.duration_minutes
            all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
            blocks = (
                uow.availability.list_blocks_for_user(
                    task.assignee_id,
                    from_at=proposed_due_at - timedelta(days=2),
                    to_at=proposed_due_at + timedelta(days=7),
                )
                if task.assignee_id != "UNASSIGNED"
                else []
            )
            return simulate_ripple(
                root_task=task,
                proposed_due_at=proposed_due_at,
                proposed_duration_minutes=dur,
                tasks_by_id=all_tasks,
                assignee_blocks=blocks,
            )
