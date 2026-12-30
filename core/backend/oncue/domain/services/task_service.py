"""Deterministic task creation, edits, actions and ripple previews."""
from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any, NoReturn

from oncue.domain.errors import (
    HardLockConflictError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_TASK_DURATION_MINUTES,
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
    TimeBlock,
    TimeMode,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.dag import (
    detect_dependency_cycle,
    simulate_ripple,
)
from oncue.domain.rules.privacy import (
    ensure_permission,
    is_personal_scope,
    sanitize_time_blocks,
)
from oncue.domain.rules.state_machine import (
    compute_substantive_diff,
    validate_action_allowed,
    validate_task_invariants,
)
from oncue.domain.rules.time_resolver import suggest_free_slots
from oncue.domain.services.common import (
    emit_domain_event,
    load_readable_task,
    normalize_utc_or_aware,
    require_scope_access,
)
from oncue.domain.services.task_actions import ACTION_HANDLERS
from oncue.domain.services.task_actions.context import ActionContext
from oncue.domain.services.task_support import (
    ensure_can_assign,
    event_targets,
    find_hard_lock_overlaps,
    resolve_ready_or_waiting,
    sync_time_block,
)


class TaskService:
    def __init__(self, uow_factory: UoWFactory, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def get_task(self, principal: Principal, task_id: str) -> TaskCard:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            return load_readable_task(uow, principal, task_id)

    def get_by_external_ref(self, principal: Principal, system: str, external_id: str) -> TaskCard:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            if principal.principal_type == "bot":
                scope_ids = []
                for sid in sorted(principal.allowed_scope_ids or ()):
                    if not principal.has_perm("tasks:read", scope_id=sid):
                        continue
                    if is_personal_scope(sid):
                        if principal.bot_kind != "personal" or sid != f"personal/{principal.user_id}":
                            continue
                    elif principal.bot_kind == "personal" and (
                        not principal.user_id
                        or uow.scopes.get_member(sid, principal.user_id) is None
                    ):
                        continue
                    scope_ids.append(sid)
            else:
                if not principal.user_id:
                    raise NotFoundError(t("task.bridge_not_found"))
                scope_ids = [f"personal/{principal.user_id}"]
                scope_ids.extend(s.scope_id for s in uow.scopes.list_scopes_for_user(principal.user_id))
                if principal.allowed_scope_ids is not None:
                    scope_ids = [s for s in scope_ids if s in principal.allowed_scope_ids]
            if not scope_ids:
                raise NotFoundError(t("task.bridge_not_found"))
            task = uow.tasks.get_by_external_ref(system, external_id, scope_ids)
            if task is None:
                raise NotFoundError(t("task.bridge_not_found"))
            return task

    def list_history(self, principal: Principal, task_id: str) -> list[TaskAuditEntry]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            load_readable_task(uow, principal, task_id)
            return uow.tasks.list_audits(task_id)

    @staticmethod
    def _validate_scope_dependencies(
        uow: UnitOfWork,
        *,
        task_id: str,
        scope_id: str,
        depends_on: list[str],
    ) -> dict[str, TaskCard]:
        dep_ids = list(dict.fromkeys(depends_on))
        all_scope_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(scope_id, include_done=True)}
        for dep_id in dep_ids:
            if dep_id not in all_scope_tasks:
                raise NotFoundError(t("task.dep_not_found", dep_id=dep_id))
        if dep_ids:
            detect_dependency_cycle(task_id, dep_ids, all_scope_tasks)
        return all_scope_tasks

    @staticmethod
    def _acknowledge_fact_versions(
        uow: UnitOfWork,
        fact_refs: list[str],
        *,
        existing: dict[str, int] | None = None,
    ) -> dict[str, int]:
        ack_versions = existing if existing is not None else {}
        missing_ids = [fid for fid in fact_refs if fid not in ack_versions]
        if missing_ids:
            loaded = uow.facts.get_facts_by_ids(missing_ids)
            for fid in missing_ids:
                f_obj = loaded.get(fid)
                if f_obj is not None:
                    ack_versions[fid] = f_obj.semantic_version
        return ack_versions

    @staticmethod
    def _substantive_snapshot(task: TaskCard) -> dict[str, Any]:
        return {
            "title": task.title,
            "checklist": list(task.checklist),
            "deliverable": task.deliverable,
            "due_at": task.due_at.isoformat() if task.due_at else None,
            "duration_minutes": task.duration_minutes,
            "depends_on": list(task.depends_on),
        }

    @staticmethod
    def _raise_hard_lock_conflict(
        hard_overlaps: Sequence[TimeBlock],
        *,
        message: str,
        suggestions: Sequence[Any] = (),
    ) -> NoReturn:
        meta: dict[str, Any] = {
            "conflicting_blocks": [
                {
                    "start_at": b.start_at.isoformat(),
                    "end_at": b.end_at.isoformat(),
                    "rigidity": b.rigidity.value,
                }
                for b in sanitize_time_blocks(list(hard_overlaps))
            ]
        }
        if suggestions:
            meta["suggested_slots"] = [
                {"start_at": s.start_at.isoformat(), "end_at": s.end_at.isoformat()}
                for s in suggestions
            ]
        raise HardLockConflictError(message, meta=meta)

    @staticmethod
    def _ensure_create_schedule_slot(
        uow: UnitOfWork,
        *,
        scope_id: str,
        assignee_id: str,
        due_at: datetime,
        duration_minutes: int,
        mark_conflict_on_hard_lock: bool,
        fallback_state: TaskState,
    ) -> TaskState:
        hard_overlaps, _ = find_hard_lock_overlaps(
            uow,
            assignee_id=assignee_id,
            start_at=due_at,
            duration_minutes=duration_minutes,
        )
        if not hard_overlaps:
            return fallback_state
        if mark_conflict_on_hard_lock:
            return TaskState.CONFLICT
        slot_blocks = uow.availability.list_blocks_for_user(
            assignee_id,
            from_at=due_at - timedelta(days=1),
            to_at=due_at + timedelta(days=8),
        )
        prefs = uow.users.get_preferences(assignee_id)
        scope = uow.scopes.get_scope(scope_id)
        suggestions = suggest_free_slots(
            search_from=due_at,
            duration_minutes=duration_minutes,
            blocks=slot_blocks,
            prefs=prefs,
            scope=scope,
        )
        TaskService._raise_hard_lock_conflict(
            hard_overlaps,
            message=t("task.hard_lock_create"),
            suggestions=suggestions,
        )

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
        ensure_permission(principal, "tasks:write", scope_id=scope_id)
        actor_id = principal.user_id or "bot"
        now = self._clock.now()

        with self._uow() as uow:
            scope_obj, _, _, _ = require_scope_access(
                uow, principal, scope_id, write=True, not_found_message=t("scope.not_found_plain")
            )
            if scope_obj is not None and scope_obj.organization_id:
                org_obj = uow.organizations.get(scope_obj.organization_id)
                if org_obj is None or org_obj.status != "active":
                    raise ValidationError(t("org.archived_readonly"))

            if is_personal_scope(scope_id):
                owner_uid = scope_id.split("/", 1)[1]
                target_assignee = assignee_id or owner_uid
                if target_assignee != owner_uid:
                    raise ValidationError(t("scope.personal_no_external_member"))
            else:
                target_assignee = assignee_id or "UNASSIGNED"
            assignee_member = None
            if target_assignee != "UNASSIGNED":
                assignee_member = uow.scopes.get_member(scope_id, target_assignee)
                if assignee_member is None:
                    raise ValidationError(t("task.assignee_not_in_scope"))

            task_id = self._id_gen.new_id("task")
            dep_ids = list(dict.fromkeys(depends_on or []))
            all_scope_tasks = self._validate_scope_dependencies(
                uow, task_id=task_id, scope_id=scope_id, depends_on=dep_ids
            )

            is_shadow = assignee_member is not None and assignee_member.status == MemberStatus.SHADOW
            is_self_or_personal = is_personal_scope(scope_id) or (
                target_assignee == actor_id and target_assignee != "UNASSIGNED"
            )
            all_deps_done = all(all_scope_tasks[d].state == TaskState.DONE for d in dep_ids)
            initial_state = (
                (TaskState.READY if all_deps_done else TaskState.WAITING)
                if (is_self_or_personal or is_shadow)
                else TaskState.PENDING_CONFIRM
            )

            if duration_minutes <= 0 or duration_minutes > MAX_TASK_DURATION_MINUTES:
                raise ValidationError(
                    t("task.val.summary"),
                    meta={"fields": {"duration_minutes": t("task.val.duration_range")}},
                )
            if time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD} and due_at is not None:
                raise ValidationError(t("task.val.summary"))
            if time_mode != TimeMode.FLEXIBLE:
                flex_window_end = None
            if flex_window_end is not None:
                flex_window_end = normalize_utc_or_aware(flex_window_end, now)
            if due_at is not None:
                due_at = normalize_utc_or_aware(due_at, now)
            if time_mode == TimeMode.EXACT and due_at is not None and target_assignee != "UNASSIGNED" and not is_shadow:
                initial_state = self._ensure_create_schedule_slot(
                    uow,
                    scope_id=scope_id,
                    assignee_id=target_assignee,
                    due_at=due_at,
                    duration_minutes=duration_minutes,
                    mark_conflict_on_hard_lock=mark_conflict_on_hard_lock,
                    fallback_state=initial_state,
                )

            clean_fact_refs = list(dict.fromkeys(fact_refs or []))
            fact_ack_versions = self._acknowledge_fact_versions(uow, clean_fact_refs)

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

    def _apply_update_fields(
        self,
        uow: UnitOfWork,
        task: TaskCard,
        now: datetime,
        *,
        title: str | None,
        checklist: list[str] | None,
        deliverable: str | None,
        clear_deliverable: bool,
        due_at: datetime | None,
        clear_due_at: bool,
        duration_minutes: int | None,
        time_mode: TimeMode | None,
        flex_window_end: datetime | None,
        clear_flex_window_end: bool,
        depends_on: list[str] | None,
        fact_refs: list[str] | None,
        unlock_fields: list[str] | None,
        extensions: dict[str, dict[str, Any]] | None,
        external_refs: dict[str, str] | None,
    ) -> dict[str, Any] | None:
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
            if time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD}:
                if due_at is not None:
                    raise ValidationError(t("task.val.summary"))
                task.due_at = None
            task.locked_fields.add("time_mode")
        if clear_due_at:
            task.due_at = None
            task.locked_fields.add("due_at")
        elif due_at is not None:
            if task.time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD} and time_mode is not None:
                raise ValidationError(t("task.val.summary"))
            task.due_at = normalize_utc_or_aware(due_at, now)
            if task.time_mode == TimeMode.TBD:
                task.time_mode = TimeMode.EXACT
            task.locked_fields.add("due_at")
        if duration_minutes is not None:
            if duration_minutes <= 0 or duration_minutes > MAX_TASK_DURATION_MINUTES:
                raise ValidationError(
                    t("task.val.summary"),
                    meta={"fields": {"duration_minutes": t("task.val.duration_range")}},
                )
            task.duration_minutes = duration_minutes
            task.locked_fields.add("duration_minutes")
        if clear_flex_window_end or task.time_mode != TimeMode.FLEXIBLE:
            task.flex_window_end = None
        elif flex_window_end is not None:
            task.flex_window_end = normalize_utc_or_aware(flex_window_end, now)
        cached_all_tasks: dict[str, TaskCard] | None = None
        if depends_on is not None:
            cached_all_tasks = self._validate_scope_dependencies(
                uow, task_id=task.task_id, scope_id=task.scope_id, depends_on=depends_on
            )
            task.depends_on = list(dict.fromkeys(depends_on))
            task.locked_fields.add("depends_on")
        if fact_refs is not None:
            clean_refs = list(dict.fromkeys(fact_refs))
            self._acknowledge_fact_versions(uow, clean_refs, existing=task.fact_ack_versions)
            task.fact_refs = clean_refs
        if extensions is not None:
            task.extensions = extensions
        if external_refs is not None:
            task.external_refs = external_refs
        if unlock_fields:
            for uf in unlock_fields:
                task.locked_fields.discard(uf)
        return cached_all_tasks

    @staticmethod
    def _recompute_post_update_state(
        uow: UnitOfWork,
        task: TaskCard,
        actor_user_id: str | None,
        *,
        previous_state: TaskState,
        schedule_edited: bool,
        diffs: list[Any],
        all_tasks: dict[str, TaskCard] | None,
    ) -> dict[str, TaskCard] | None:
        if (
            task.state == TaskState.READY
            and diffs
            and actor_user_id != task.assignee_id
            and not is_personal_scope(task.scope_id)
            and task.assignee_id != "UNASSIGNED"
        ):
            member = uow.scopes.get_member(task.scope_id, task.assignee_id)
            if member is None or member.status != MemberStatus.SHADOW:
                task.state = TaskState.PENDING_CONFIRM
                task.pending_diff = diffs

        if task.state == TaskState.CONFLICT and schedule_edited:
            is_self_or_shadow = (
                is_personal_scope(task.scope_id)
                or actor_user_id == task.assignee_id
                or task.assignee_id == "UNASSIGNED"
            )
            if not is_self_or_shadow:
                member = uow.scopes.get_member(task.scope_id, task.assignee_id)
                is_self_or_shadow = member is not None and member.status == MemberStatus.SHADOW
            if not is_self_or_shadow and diffs:
                task.state = TaskState.PENDING_CONFIRM
                task.pending_diff = diffs
            else:
                all_tasks = all_tasks or {
                    t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
                }
                task.state = resolve_ready_or_waiting(task, all_tasks)
        elif task.state in {TaskState.READY, TaskState.WAITING}:
            all_tasks = all_tasks or {
                t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
            }
            resolved_state = resolve_ready_or_waiting(task, all_tasks)
            if resolved_state == TaskState.WAITING or previous_state == TaskState.WAITING:
                task.state = resolved_state
        return all_tasks

    @staticmethod
    def _apply_task_reassignment(
        uow: UnitOfWork,
        task: TaskCard,
        principal: Principal,
        *,
        assignee_id: str,
        now: datetime,
        all_tasks: dict[str, TaskCard] | None,
    ) -> None:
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
                raise NotFoundError(t("task.assignee_not_in_scope"))
        if clean_assignee == task.assignee_id:
            return
        task.assignee_id = clean_assignee
        task.pending_handoff_to = None
        task.pending_diff = []
        if clean_assignee == "UNASSIGNED":
            task.state = TaskState.CONFLICT
        elif clean_assignee == principal.user_id or (
            target_member is not None and target_member.status == MemberStatus.SHADOW
        ):
            scope_tasks = all_tasks or {
                t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
            }
            task.state = resolve_ready_or_waiting(task, scope_tasks)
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
        clear_flex_window_end: bool = False,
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
                raise NotFoundError(t("task.not_found"))
            ensure_permission(principal, "tasks:write", scope_id=task.scope_id)
            require_scope_access(uow, principal, task.scope_id, write=True, require_exists=False)
            scope_obj = uow.scopes.get_scope(task.scope_id)
            if scope_obj is not None and scope_obj.organization_id:
                org_obj = uow.organizations.get(scope_obj.organization_id)
                if org_obj is None or org_obj.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            if task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
                raise InvalidStateTransitionError(t("task.edit_closed"))

            prev_version = task.version
            before_snapshot = self._substantive_snapshot(task)
            all_tasks = self._apply_update_fields(
                uow,
                task,
                now,
                title=title,
                checklist=checklist,
                deliverable=deliverable,
                clear_deliverable=clear_deliverable,
                due_at=due_at,
                clear_due_at=clear_due_at,
                duration_minutes=duration_minutes,
                time_mode=time_mode,
                flex_window_end=flex_window_end,
                clear_flex_window_end=clear_flex_window_end,
                depends_on=depends_on,
                fact_refs=fact_refs,
                unlock_fields=unlock_fields,
                extensions=extensions,
                external_refs=external_refs,
            )

            effective_assignee_id = (
                (assignee_id.strip() or "UNASSIGNED") if assignee_id is not None else task.assignee_id
            )
            schedule_edited = (
                due_at is not None or clear_due_at or time_mode is not None or duration_minutes is not None
            )
            if (
                schedule_edited
                and task.time_mode == TimeMode.EXACT
                and task.due_at is not None
                and effective_assignee_id != "UNASSIGNED"
            ):
                hard_overlaps, _ = find_hard_lock_overlaps(
                    uow,
                    assignee_id=effective_assignee_id,
                    start_at=task.due_at,
                    duration_minutes=task.duration_minutes,
                    exclude_task_id=task.task_id,
                )
                if hard_overlaps:
                    self._raise_hard_lock_conflict(
                        hard_overlaps,
                        message=t("task.hard_lock_reschedule"),
                    )

            after_snapshot = self._substantive_snapshot(task)
            diffs = compute_substantive_diff(before_snapshot, after_snapshot)
            previous_state = task.state
            prev_assignee_id = task.assignee_id
            all_tasks = self._recompute_post_update_state(
                uow,
                task,
                principal.user_id,
                previous_state=previous_state,
                schedule_edited=schedule_edited,
                diffs=diffs,
                all_tasks=all_tasks,
            )
            if assignee_id is not None:
                self._apply_task_reassignment(
                    uow, task, principal, assignee_id=assignee_id, now=now, all_tasks=all_tasks
                )
                if (
                    task.assignee_id != prev_assignee_id
                    and task.state == TaskState.READY
                    and task.time_mode == TimeMode.EXACT
                    and task.due_at is not None
                    and task.assignee_id != "UNASSIGNED"
                ):
                    reassign_overlaps, _ = find_hard_lock_overlaps(
                        uow,
                        assignee_id=task.assignee_id,
                        start_at=task.due_at,
                        duration_minutes=task.duration_minutes,
                        exclude_task_id=task.task_id,
                    )
                    if reassign_overlaps:
                        task.state = TaskState.CONFLICT

            validate_task_invariants(task)
            task.version += 1
            task.updated_at = now
            uow.tasks.update_task(task, expected_version=expected_version or prev_version)
            sync_time_block(uow, task)
            if (
                schedule_edited
                or task.assignee_id != prev_assignee_id
                or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}
            ):
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
            if task.assignee_id != prev_assignee_id or task.state != TaskState.READY:
                uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)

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
                raise NotFoundError(t("task.not_found"))
            ensure_permission(principal, "tasks:act", scope_id=task.scope_id)
            require_scope_access(uow, principal, task.scope_id, write=True, require_exists=False)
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
            task = load_readable_task(uow, principal, task_id)

            proposed_due_at = normalize_utc_or_aware(proposed_due_at, now)
            dur = task.duration_minutes if proposed_duration_minutes is None else proposed_duration_minutes
            if dur <= 0 or dur > MAX_TASK_DURATION_MINUTES:
                raise ValidationError(
                    t("task.val.summary"),
                    meta={"fields": {"duration_minutes": t("task.val.duration_range")}},
                )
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
