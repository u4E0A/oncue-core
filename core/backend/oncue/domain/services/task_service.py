"""Deterministic TaskService covering zero-LLM creation, edits, 11 FSM actions, and ripple preview."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from oncue.domain.errors import (
    ForbiddenScopeError,
    HardLockConflictError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.models import (
    UNDO_GRACE_SECONDS,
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
    TaskNegotiation,
    TaskState,
    TimeBlock,
    TimeMode,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.dag import (
    are_all_upstream_done,
    detect_dependency_cycle,
    simulate_ripple,
)
from oncue.domain.rules.governance import (
    can_assign_to_member,
    can_cancel_task,
    can_direct_decline,
)
from oncue.domain.rules.notifications import build_notification_if_eligible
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
                raise NotFoundError(f"空间 '{scope_id}' 不存在。")
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

            target_assignee = assignee_id or (
                principal.user_id if is_personal_scope(scope_id) and principal.user_id else "UNASSIGNED"
            )
            assignee_member = None
            if target_assignee != "UNASSIGNED":
                assignee_member = uow.scopes.get_member(scope_id, target_assignee)
                if assignee_member is None:
                    raise ValidationError(f"成员 '{target_assignee}' 不属于空间 '{scope_id}'。")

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
                            "目标时段已有刚性锁定安排，无法直接排入。",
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
            self._ensure_can_assign(
                uow,
                actor_id=actor_id,
                scope_id=scope_id,
                target_user_id=target_assignee,
            )
            validate_task_invariants(task)
            uow.tasks.create_task(task)
            self._sync_time_block(uow, task)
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
                target_user_ids=self._event_targets(task),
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
                raise InvalidStateTransitionError("已完结或已取消的任务不允许直接编辑四要素。")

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
                        "目标时段已有刚性锁定安排，无法改期到此时间。",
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
                self._ensure_can_assign(
                    uow,
                    actor_id=principal.user_id or task.creator_id,
                    scope_id=task.scope_id,
                    target_user_id=clean_assignee,
                )
                target_member = None
                if clean_assignee != "UNASSIGNED":
                    target_member = uow.scopes.get_member(task.scope_id, clean_assignee)
                    if target_member is None:
                        raise NotFoundError("指派对象不在当前工作空间中。")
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
            self._sync_time_block(uow, task)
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
                target_user_ids=self._event_targets(task),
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

            prev_version = task.version
            prev_state = task.state
            events: list[DomainEvent] = []
            extra_result: dict[str, Any] = {}

            if action == TaskAction.ACCEPT:
                if task.pending_handoff_to:
                    if principal.user_id != task.pending_handoff_to:
                        raise ForbiddenScopeError("仅目标接手人可确认接受此转派任务。")
                    task.assignee_id = task.pending_handoff_to
                    task.pending_handoff_to = None
                elif not is_personal_scope(task.scope_id):
                    if task.assignee_id == "UNASSIGNED":
                        if principal.user_id:
                            task.assignee_id = principal.user_id
                    else:
                        assignee_member = uow.scopes.get_member(task.scope_id, task.assignee_id)
                        if (
                            (assignee_member is None or assignee_member.status != MemberStatus.SHADOW)
                            and principal.user_id != task.assignee_id
                        ):
                            raise ForbiddenScopeError("仅任务负责人本人可确认接受该安排。")
                all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
                task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING
                task.pending_diff = []
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.state_changed",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={
                            "task_id": task.task_id,
                            "previous_state": prev_state.value,
                            "new_state": task.state.value,
                            "version": task.version,
                        },
                    )
                )

            elif action == TaskAction.REQUEST_RESCHEDULE:
                task.state = TaskState.CONFLICT
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.state_changed",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={
                            "task_id": task.task_id,
                            "previous_state": prev_state.value,
                            "new_state": task.state.value,
                            "reason": str(data.get("reason", "")),
                            "proposed_due_at": data.get("proposed_due_at"),
                            "version": task.version,
                        },
                    )
                )

            elif action == TaskAction.COMPLETE:
                task.state = TaskState.DONE
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)

                unlocked_ids = self._unlock_downstream_tasks(
                    uow, task, actor_id=principal.user_id, now=now, events=events
                )
                extra_result["unlocked_task_ids"] = unlocked_ids
                extra_result["undo_deadline_at"] = (now + timedelta(seconds=UNDO_GRACE_SECONDS)).isoformat()
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.completed",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={
                            "task_id": task.task_id,
                            "unlocked_task_ids": unlocked_ids,
                            "version": task.version,
                        },
                    )
                )

            elif action == TaskAction.UNDO_COMPLETE:
                task.state = TaskState.READY
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)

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
                        reverted_ids.append(child.task_id)
                extra_result["reverted_task_ids"] = reverted_ids
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.completion_undone",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={"task_id": task.task_id, "reverted_task_ids": reverted_ids, "version": task.version},
                    )
                )

            elif action == TaskAction.HANDOFF:
                to_uid = str(data.get("to_user_id", "")).strip()
                if not to_uid:
                    raise ValidationError("转派必须指定目标成员 to_user_id。")
                target_member = uow.scopes.get_member(task.scope_id, to_uid)
                if target_member is None:
                    raise ValidationError("目标成员不在当前工作空间内。")
                if is_personal_scope(task.scope_id):
                    raise ValidationError("个人私事不允许转派给他人。")
                self._ensure_can_assign(
                    uow,
                    actor_id=principal.user_id or task.creator_id,
                    scope_id=task.scope_id,
                    target_user_id=to_uid,
                )

                if target_member.status == MemberStatus.SHADOW:
                    task.assignee_id = to_uid
                    task.pending_handoff_to = None
                else:
                    # Keep current assignee as fallback until new assignee accepts
                    task.pending_handoff_to = to_uid
                    task.state = TaskState.PENDING_CONFIRM

                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.handed_off",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=(task.assignee_id, to_uid),
                        payload={
                            "task_id": task.task_id,
                            "fallback_assignee_id": task.assignee_id,
                            "pending_handoff_to": task.pending_handoff_to,
                            "version": task.version,
                        },
                    )
                )

            elif action == TaskAction.COMPLETE_AND_RELAY:
                next_uid = str(data.get("next_assignee_id", "")).strip()
                next_title = str(data.get("next_title", "")).strip()
                if not next_uid or not next_title:
                    raise ValidationError("完结并接力必须提供 next_assignee_id 与 next_title。")
                self._ensure_can_assign(
                    uow,
                    actor_id=principal.user_id or task.creator_id,
                    scope_id=task.scope_id,
                    target_user_id=next_uid,
                )
                next_member = uow.scopes.get_member(task.scope_id, next_uid)
                if next_member is None:
                    raise ValidationError("接力成员不在当前空间。")

                # Capture original non-done downstream tasks before completing
                downstream_before = uow.tasks.list_downstream_tasks(task.task_id, include_done=False)

                task.state = TaskState.DONE
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)

                try:
                    next_dur = int(data.get("next_duration_minutes", 60))
                except (TypeError, ValueError) as exc:
                    raise ValidationError("接力任务时长必须为整数分钟。") from exc
                if next_dur < 1 or next_dur > 1440:
                    raise ValidationError("接力任务时长需在 1 至 1440 分钟之间。")

                next_due: datetime | None = None
                if data.get("next_due_at"):
                    next_due = datetime.fromisoformat(str(data["next_due_at"]))
                    if next_due.tzinfo is None:
                        next_due = next_due.replace(tzinfo=now.tzinfo)

                relay_fact_refs = list(task.fact_refs)
                relay_fact_acks: dict[str, int] = {}
                for fid in relay_fact_refs:
                    f_obj = uow.facts.get_fact(fid)
                    if f_obj is not None:
                        relay_fact_acks[fid] = f_obj.semantic_version
                    elif fid in task.fact_ack_versions:
                        relay_fact_acks[fid] = task.fact_ack_versions[fid]

                relay_task = TaskCard(
                    task_id=self._id_gen.new_id("task"),
                    scope_id=task.scope_id,
                    creator_id=principal.user_id or task.creator_id,
                    assignee_id=next_uid,
                    state=(
                        TaskState.READY
                        if next_uid == principal.user_id or next_member.status == MemberStatus.SHADOW
                        else TaskState.PENDING_CONFIRM
                    ),
                    title=next_title,
                    checklist=[str(c).strip() for c in data.get("next_checklist", []) if str(c).strip()],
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
                self._sync_time_block(uow, relay_task)

                # Re-wire existing downstream tasks from original task to relay task
                rewired_ids: list[str] = []
                for child in downstream_before:
                    c_prev = child.version
                    child.depends_on = [relay_task.task_id if d == task.task_id else d for d in child.depends_on]
                    if child.state == TaskState.READY:
                        child.state = TaskState.WAITING
                    child.version += 1
                    child.updated_at = now
                    uow.tasks.update_task(child, expected_version=c_prev)
                    rewired_ids.append(child.task_id)

                extra_result["relay_task_id"] = relay_task.task_id
                extra_result["rewired_downstream_ids"] = rewired_ids
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.relayed",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=(task.assignee_id, next_uid),
                        payload={
                            "completed_task_id": task.task_id,
                            "relay_task_id": relay_task.task_id,
                            "rewired_downstream_ids": rewired_ids,
                        },
                    )
                )

            elif action == TaskAction.TOGGLE_RIGIDITY:
                if principal.user_id != task.assignee_id and not is_personal_scope(task.scope_id):
                    raise ValidationError("仅任务本人可上锁或解锁个人排期刚性。")
                raw_rig = data.get("rigidity")
                if raw_rig in {Rigidity.HARD_LOCK.value, Rigidity.NEGOTIABLE.value}:
                    task.rigidity = Rigidity(raw_rig)
                else:
                    task.rigidity = Rigidity.HARD_LOCK if task.rigidity == Rigidity.NEGOTIABLE else Rigidity.NEGOTIABLE
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.rigidity_changed",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=(task.assignee_id,),
                        payload={"task_id": task.task_id, "rigidity": task.rigidity.value, "version": task.version},
                    )
                )

            elif action == TaskAction.DECLINE:
                if not principal.user_id:
                    raise ForbiddenScopeError("直接拒绝任务需要明确的用户身份。")
                reason = str(data.get("reason") or "").strip()[:300]
                scope_obj = uow.scopes.get_scope(task.scope_id)
                members_map = {m.user_id: m for m in uow.scopes.list_members(task.scope_id)}
                decline_ok, decline_reason = can_direct_decline(
                    scope=scope_obj,
                    actor_user_id=principal.user_id,
                    task=task,
                    members_by_user=members_map,
                )
                if not decline_ok:
                    raise ForbiddenScopeError(decline_reason or "当前权限设置不允许直接拒绝该任务。")

                if task.pending_handoff_to == principal.user_id:
                    prev_target = task.pending_handoff_to
                    task.pending_handoff_to = None
                    if task.assignee_id == "UNASSIGNED":
                        task.state = TaskState.CONFLICT
                    else:
                        all_tasks = {
                            t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
                        }
                        task.state = TaskState.READY if are_all_upstream_done(task, all_tasks) else TaskState.WAITING
                    task.version += 1
                    task.updated_at = now
                    validate_task_invariants(task)
                    uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                    self._sync_time_block(uow, task)
                    targets = tuple(
                        sorted({u for u in (task.assignee_id, task.creator_id, prev_target) if u and u != "UNASSIGNED"})
                    )
                    events.append(
                        emit_domain_event(
                            uow,
                            self._id_gen,
                            self._clock,
                            event_type="task.declined",
                            scope_id=task.scope_id,
                            actor_id=principal.user_id,
                            target_user_ids=targets,
                            payload={
                                "task_id": task.task_id,
                                "scope_id": task.scope_id,
                                "title": task.title,
                                "previous_state": prev_state.value,
                                "new_state": task.state.value,
                                "handoff_declined": True,
                                "reason": reason,
                                "summary": reason or "接力转交已被对方拒绝，任务已退回给你处理。",
                                "version": task.version,
                            },
                        )
                    )
                else:
                    decliner_id = principal.user_id
                    task.assignee_id = "UNASSIGNED"
                    task.state = TaskState.CONFLICT
                    task.pending_diff = []
                    task.version += 1
                    task.updated_at = now
                    validate_task_invariants(task)
                    uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                    self._sync_time_block(uow, task)
                    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)

                    neg_id: str | None = None
                    summary_msg = reason or "执行人已直接拒绝该任务，当前已退回未分配状态，请重新指派或调整。"
                    if task.creator_id != decliner_id:
                        neg = TaskNegotiation(
                            negotiation_id=self._id_gen.new_id("neg"),
                            task_id=task.task_id,
                            scope_id=task.scope_id,
                            initiator_id=decliner_id,
                            recipient_id=task.creator_id,
                            kind="direct_decline",
                            status="OPEN",
                            stance="DIRECT_DECLINE",
                            raw_message=reason,
                            summary_for_recipient=summary_msg,
                            proposed_changes={},
                            impact_summary={},
                            parse_source="direct_action",
                            created_at=now,
                            updated_at=now,
                        )
                        uow.negotiations.create(neg)
                        neg_id = neg.negotiation_id
                        extra_result["negotiation_id"] = neg_id

                    targets = tuple(sorted({u for u in (task.creator_id, decliner_id) if u and u != "UNASSIGNED"}))
                    events.append(
                        emit_domain_event(
                            uow,
                            self._id_gen,
                            self._clock,
                            event_type="task.declined",
                            scope_id=task.scope_id,
                            actor_id=decliner_id,
                            target_user_ids=targets,
                            payload={
                                "task_id": task.task_id,
                                "scope_id": task.scope_id,
                                "title": task.title,
                                "previous_state": prev_state.value,
                                "new_state": task.state.value,
                                "declined_by": decliner_id,
                                "reason": reason,
                                "summary": summary_msg,
                                "negotiation_id": neg_id,
                                "version": task.version,
                            },
                        )
                    )

            elif action == TaskAction.CANCEL:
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
                        raise ForbiddenScopeError(cancel_reason or "当前权限设置不允许直接取消上级发起的任务。")
                if prev_state in {TaskState.PENDING_CONFIRM, TaskState.WAITING, TaskState.CONFLICT}:
                    # Silent archive if not yet READY
                    task.state = TaskState.DONE
                else:  # TaskState.READY -> CANCELLED_NOTICE high-priority alert
                    task.state = TaskState.CANCELLED_NOTICE
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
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
                    notif = build_notification_if_eligible(
                        notif_id=self._id_gen.new_id("ntf"),
                        task=task,
                        trigger_kind="CANCELLED",
                        title=f"任务已取消：{task.title}",
                        body="发起人已取消该可执行任务，请停止推进并确认知晓。",
                        now=now,
                        prefs=prefs,
                        scope=scope,
                        bypass_cooldown=True,
                    )
                    if notif:
                        uow.notifications.enqueue(notif)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.cancelled",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={
                            "task_id": task.task_id,
                            "state": task.state.value,
                            "reason": str(data.get("reason", "")),
                            "version": task.version,
                        },
                    )
                )

            elif action == TaskAction.ACK_CANCEL:
                task.state = TaskState.DONE
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                uow.availability.delete_blocks_by_source("task", task.task_id)
                for child in uow.tasks.list_downstream_tasks(task.task_id, include_done=False):
                    c_prev = child.version
                    child.upstream_cancelled = True
                    child.version += 1
                    child.updated_at = now
                    uow.tasks.update_task(child, expected_version=c_prev)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.cancel_acked",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={"task_id": task.task_id, "version": task.version},
                    )
                )

            elif action == TaskAction.FILL_SLOT:
                slot_id = str(data.get("slot_id", ""))
                val = str(data.get("value", "")).strip()
                if not slot_id or not val:
                    raise ValidationError("回填槽位必须提供 slot_id 与 value。")
                target_slot = next((s for s in task.missing_slots if s.slot_id == slot_id), None)
                if target_slot is None:
                    raise NotFoundError("指定空槽位不存在。")
                task.missing_slots = [s for s in task.missing_slots if s.slot_id != slot_id]
                if bool(data.get("save_as_fact", False)):
                    from oncue.domain.models import CanonicalFact

                    fact = CanonicalFact(
                        fact_id=self._id_gen.new_id("fact"),
                        scope_id=task.scope_id,
                        label=str(data.get("fact_label") or target_slot.label)[:40],
                        definition=str(data.get("fact_definition") or f"{task.title} 关联的{target_slot.label}")[:240],
                        value=val,
                        version=1,
                        semantic_version=1,
                        updated_at=now,
                    )
                    uow.facts.save_fact(fact)
                    task.fact_refs.append(fact.fact_id)
                    task.fact_ack_versions[fact.fact_id] = fact.semantic_version
                    extra_result["created_fact_id"] = fact.fact_id
                else:
                    if len(task.checklist) < 3:
                        task.checklist.append(f"{target_slot.label}：{val}"[:25])
                    else:
                        task.deliverable = (
                            f"{task.deliverable + ' | ' if task.deliverable else ''}{target_slot.label}：{val}"
                        )
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                self._sync_time_block(uow, task)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.slot_filled",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=self._event_targets(task),
                        payload={"task_id": task.task_id, "slot_id": slot_id, "version": task.version},
                    )
                )

            elif action == TaskAction.REQUEST_SLOT_FILL:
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
                    raise NotFoundError("指定空槽位不存在。")
                task.missing_slots = updated_slots
                task.version += 1
                task.updated_at = now
                uow.tasks.update_task(task, expected_version=expected_version or prev_version)
                target_uid = str(data.get("target_user_id") or task.creator_id)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.slot_requested",
                        scope_id=task.scope_id,
                        actor_id=principal.user_id,
                        target_user_ids=(target_uid,),
                        payload={
                            "task_id": task.task_id,
                            "slot_id": slot_id,
                            "note": str(data.get("note", "")),
                            "version": task.version,
                        },
                    )
                )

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
                        "previous_state": prev_state.value,
                        "new_state": task.state.value,
                        "payload": data,
                    },
                    created_at=now,
                )
            )
            uow.commit()
            return task, events, extra_result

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

    def _unlock_downstream_tasks(
        self,
        uow: UnitOfWork,
        completed_task: TaskCard,
        *,
        actor_id: str | None,
        now: datetime,
        events: list[DomainEvent],
    ) -> list[str]:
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
                self._sync_time_block(uow, child)
                unlocked.append(child.task_id)

                if child.assignee_id != "UNASSIGNED":
                    prefs = uow.users.get_preferences(child.assignee_id)
                    scope = uow.scopes.get_scope(child.scope_id)
                    notif = build_notification_if_eligible(
                        notif_id=self._id_gen.new_id("ntf"),
                        task=child,
                        trigger_kind="UNLOCKED",
                        title=f"前置已就绪：{child.title}",
                        body=f"上游「{completed_task.title}」已完成，可以开始推进。",
                        now=now,
                        prefs=prefs,
                        scope=scope,
                        use_undo_grace=True,
                    )
                    if notif:
                        uow.notifications.enqueue(notif)

                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="task.unlocked",
                        scope_id=child.scope_id,
                        actor_id=actor_id,
                        target_user_ids=(child.assignee_id,),
                        payload={
                            "task_id": child.task_id,
                            "previous_state": TaskState.WAITING.value,
                            "new_state": TaskState.READY.value,
                            "unlocked_by_task_id": completed_task.task_id,
                            "version": child.version,
                        },
                    )
                )
        return unlocked

    @staticmethod
    def _sync_time_block(uow: UnitOfWork, task: TaskCard) -> None:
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

    @staticmethod
    def _ensure_can_assign(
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

    @staticmethod
    def _event_targets(task: TaskCard) -> tuple[str, ...]:
        targets = {task.creator_id}
        if task.assignee_id != "UNASSIGNED":
            targets.add(task.assignee_id)
        if task.pending_handoff_to:
            targets.add(task.pending_handoff_to)
        return tuple(sorted(targets))
