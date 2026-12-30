"""Pure-Python service for natural-language task negotiation & leader decision workflow."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from oncue.domain.errors import ForbiddenScopeError, InvalidStateTransitionError, NotFoundError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    MAX_TASK_DURATION_MINUTES,
    DomainEvent,
    MemberStatus,
    Principal,
    TaskAuditEntry,
    TaskCard,
    TaskNegotiation,
    TaskNegotiationLeaderDecision,
    TaskNegotiationParseSource,
    TaskState,
    TimeMode,
    UserPreferences,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.governance import can_assign_to_member, can_negotiate_task
from oncue.domain.rules.negotiation_reconcile import reconcile_negotiation_proposal
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access
from oncue.domain.rules.state_machine import validate_task_invariants
from oncue.domain.rules.suggestions import (
    build_deterministic_negotiation_suggestions,
    default_decline_reasons,
    format_slot_label,
)
from oncue.domain.rules.time_resolver import resolve_work_window, suggest_free_slots
from oncue.domain.services.common import (
    emit_domain_event,
    load_readable_task,
    normalize_utc_or_aware,
    resolve_user_locale,
)
from oncue.domain.services.task_support import (
    find_hard_lock_overlaps,
    resolve_ready_or_waiting,
    sync_time_block,
)


class TaskNegotiationService:
    def __init__(self, uow_factory: UoWFactory, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    @staticmethod
    def _load_negotiable_task(
        uow: UnitOfWork,
        principal: Principal,
        task_id: str,
    ) -> tuple[TaskCard, Any, list[Any]]:
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.user_required"))
        task = uow.tasks.get_task(task_id)
        if task is None:
            raise NotFoundError(t("task.not_found"))
        ensure_permission(principal, "tasks:act", scope_id=task.scope_id)
        scope = uow.scopes.get_scope(task.scope_id)
        members = uow.scopes.list_members(task.scope_id)
        is_member = any(m.user_id == principal.user_id for m in members)
        ensure_scope_access(principal, task.scope_id, is_member=is_member, write=True)
        allowed, reason = can_negotiate_task(actor_user_id=principal.user_id, task=task)
        if not allowed:
            raise ForbiddenScopeError(reason or t("neg.unavailable"))
        return task, scope, members

    def build_parse_context(self, principal: Principal, task_id: str) -> dict[str, Any]:
        ensure_permission(principal, "tasks:act")
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.user_required"))
        now = self._clock.now()
        with self._uow() as uow:
            task, scope, members = self._load_negotiable_task(uow, principal, task_id)

            prefs = uow.users.get_preferences(principal.user_id)
            work_start, work_end, tz_name = resolve_work_window(prefs, scope)
            work_window_str = (
                f"{work_start // 60:02d}:{work_start % 60:02d}-"
                f"{work_end // 60:02d}:{work_end % 60:02d}"
            )
            return {
                "task": task,
                "scope": scope,
                "scope_members": members,
                "now": now,
                "timezone": tz_name,
                "work_window": work_window_str,
                "calendar_ref": (
                    f"Current datetime: {now.isoformat()} ({tz_name}); Work hours: {work_window_str}."
                ),
            }

    def preview_proposal(
        self,
        principal: Principal,
        task_id: str,
        *,
        raw_message: str,
        stance: str | None = None,
        proposed_due_at: str | datetime | None = None,
        proposed_anchor_date: str | None = None,
        proposed_anchor: str | None = None,
        proposed_duration_minutes: int | None = None,
        proposed_time_mode: str | None = None,
        proposed_deliverable: str | None = None,
        proposed_checklist: list[str] | None = None,
        suggested_assignee_id: str | None = None,
        summary_for_recipient: str | None = None,
    ) -> dict[str, Any]:
        ensure_permission(principal, "tasks:act")
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.user_required"))
        with self._uow() as uow:
            task, scope, members = self._load_negotiable_task(uow, principal, task_id)

            prefs_by_user = self._load_member_prefs(uow, members)
            clean_stance, clean_summary, changes = reconcile_negotiation_proposal(
                task=task,
                scope=scope,
                scope_members=members,
                prefs_by_user=prefs_by_user,
                raw_message=raw_message,
                stance=stance,
                proposed_due_at=proposed_due_at,
                proposed_anchor_date=proposed_anchor_date,
                proposed_anchor=proposed_anchor,
                proposed_duration_minutes=proposed_duration_minutes,
                proposed_time_mode=proposed_time_mode,
                proposed_deliverable=proposed_deliverable,
                proposed_checklist=proposed_checklist,
                suggested_assignee_id=suggested_assignee_id,
                summary_for_recipient=summary_for_recipient,
            )
            impact = self._compute_impact(uow, task=task, changes=changes)
            return {
                "stance": clean_stance,
                "summary_for_recipient": clean_summary,
                "proposed_changes": changes,
                "impact_summary": impact,
            }

    def submit_negotiation(
        self,
        principal: Principal,
        task_id: str,
        *,
        raw_message: str,
        stance: str | None = None,
        summary_for_recipient: str | None = None,
        proposed_changes: dict[str, Any] | None = None,
        parse_source: TaskNegotiationParseSource = "manual",
    ) -> tuple[TaskNegotiation, list[DomainEvent]]:
        ensure_permission(principal, "tasks:act")
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.user_required"))
        now = self._clock.now()
        pc = proposed_changes or {}

        with self._uow() as uow:
            task, scope, members = self._load_negotiable_task(uow, principal, task_id)

            prefs_by_user = self._load_member_prefs(uow, members)
            clean_stance, clean_summary, clean_changes = reconcile_negotiation_proposal(
                task=task,
                scope=scope,
                scope_members=members,
                prefs_by_user=prefs_by_user,
                raw_message=raw_message,
                stance=stance,
                proposed_due_at=pc.get("due_at"),
                proposed_duration_minutes=pc.get("duration_minutes"),
                proposed_time_mode=pc.get("time_mode"),
                proposed_deliverable=pc.get("deliverable"),
                proposed_checklist=pc.get("checklist"),
                suggested_assignee_id=pc.get("suggested_assignee_id"),
                summary_for_recipient=summary_for_recipient,
            )

            if not raw_message.strip() and not summary_for_recipient and not clean_changes:
                raise ValidationError(t("neg.fields_required"))

            impact = self._compute_impact(uow, task=task, changes=clean_changes)
            recipient_id = task.assignee_id if task.pending_handoff_to == principal.user_id else task.creator_id

            item = TaskNegotiation(
                negotiation_id=self._id_gen.new_id("neg"),
                task_id=task.task_id,
                scope_id=task.scope_id,
                initiator_id=principal.user_id,
                recipient_id=recipient_id,
                kind="counter_proposal",
                status="OPEN",
                stance=clean_stance,
                raw_message=raw_message.strip()[:800],
                summary_for_recipient=clean_summary,
                proposed_changes=clean_changes,
                impact_summary=impact,
                parse_source=parse_source,
                created_at=now,
                updated_at=now,
            )
            uow.negotiations.create(item)
            uow.tasks.append_audit(
                TaskAuditEntry(
                    audit_id=self._id_gen.new_id("aud"),
                    task_id=task.task_id,
                    actor_id=principal.user_id,
                    action="negotiation_submitted",
                    diff={
                        "negotiation_id": item.negotiation_id,
                        "stance": item.stance,
                        "proposed_changes": clean_changes,
                    },
                    created_at=now,
                )
            )
            targets = tuple(sorted({uid for uid in (recipient_id, principal.user_id) if uid and uid != "UNASSIGNED"}))
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="task.negotiation_submitted",
                scope_id=task.scope_id,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "task_id": task.task_id,
                    "scope_id": task.scope_id,
                    "title": task.title,
                    "negotiation_id": item.negotiation_id,
                    "stance": item.stance,
                    "summary": item.summary_for_recipient,
                },
            )
            uow.commit()
            return item, [ev]

    def list_negotiations(self, principal: Principal, task_id: str) -> list[TaskNegotiation]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            task = load_readable_task(uow, principal, task_id)
            ensure_permission(principal, "tasks:read", scope_id=task.scope_id)
            return uow.negotiations.list_for_task(task_id)

    def resolve_negotiation(
        self,
        principal: Principal,
        task_id: str,
        negotiation_id: str,
        *,
        decision: TaskNegotiationLeaderDecision,
        reply: str = "",
        assignee_id: str | None = None,
        due_at: datetime | None = None,
        clear_due_at: bool = False,
        duration_minutes: int | None = None,
        time_mode: TimeMode | None = None,
        flex_window_end: datetime | None = None,
        clear_flex_window_end: bool = False,
        deliverable: str | None = None,
        checklist: list[str] | None = None,
    ) -> tuple[TaskNegotiation, TaskCard, list[DomainEvent]]:
        ensure_permission(principal, "tasks:act")
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.resolve_user_required"))
        now = self._clock.now()
        clean_reply = reply.strip()[:400]

        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            if task is None:
                raise NotFoundError(t("task.not_found"))
            neg = uow.negotiations.get(negotiation_id)
            if neg is None or neg.task_id != task_id:
                raise NotFoundError(t("neg.not_found"))
            if neg.status != "OPEN":
                raise InvalidStateTransitionError(t("neg.already_resolved"))
            if task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
                raise ValidationError(t("task.edit_closed"))

            scope = uow.scopes.get_scope(task.scope_id)
            ensure_permission(principal, "tasks:act", scope_id=task.scope_id)
            members = uow.scopes.list_members(task.scope_id)
            members_map = {m.user_id: m for m in members}
            actor_member = members_map.get(principal.user_id)
            ensure_scope_access(principal, task.scope_id, is_member=actor_member is not None, write=True)

            is_supervisor = actor_member is not None and actor_member.role in ("OWNER", "ADMIN")
            if principal.user_id != neg.recipient_id and not is_supervisor:
                raise ForbiddenScopeError(t("neg.resolve_owner_only"))

            prev_version = task.version
            prev_assignee_id = task.assignee_id
            prev_due_at = task.due_at
            prev_time_mode = task.time_mode
            all_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}

            if decision == "accept":
                self._apply_proposal_to_task(
                    uow,
                    task=task,
                    changes=neg.proposed_changes,
                    actor_id=principal.user_id,
                    scope=scope,
                    members_map=members_map,
                    all_tasks=all_tasks,
                    now=now,
                    explicit_assignee_id=assignee_id,
                )
                neg.status = "ACCEPTED"
            elif decision == "counter":
                self._apply_counter_terms(
                    task,
                    neg,
                    members_map=members_map,
                    now=now,
                    deliverable=deliverable,
                    checklist=checklist,
                    duration_minutes=duration_minutes,
                    time_mode=time_mode,
                    due_at=due_at,
                    clear_due_at=clear_due_at,
                    flex_window_end=flex_window_end,
                    clear_flex_window_end=clear_flex_window_end,
                )
            elif decision == "reject":
                neg.status = "REJECTED"
            elif decision == "reassign":
                self._apply_negotiation_reassignment(
                    task,
                    neg,
                    actor_id=principal.user_id,
                    scope=scope,
                    members_map=members_map,
                    all_tasks=all_tasks,
                    assignee_id=assignee_id,
                )
            elif decision == "release_unassigned":
                task.assignee_id = "UNASSIGNED"
                task.pending_handoff_to = None
                task.state = TaskState.CONFLICT
                neg.status = "ACCEPTED"
            elif decision == "cancel_task":
                task.state = (
                    TaskState.DONE
                    if task.state in {TaskState.PENDING_CONFIRM, TaskState.WAITING, TaskState.CONFLICT}
                    else TaskState.CANCELLED_NOTICE
                )
                task.pending_handoff_to = None
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
                neg.status = "ACCEPTED"

            task.version += 1
            task.updated_at = now
            validate_task_invariants(task)
            uow.tasks.update_task(task, expected_version=prev_version)
            sync_time_block(uow, task)
            if (
                task.assignee_id != prev_assignee_id
                or task.due_at != prev_due_at
                or task.time_mode != prev_time_mode
                or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}
            ):
                uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
            if task.assignee_id != prev_assignee_id or task.state != TaskState.READY:
                uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)

            neg.leader_decision = decision
            neg.leader_reply = clean_reply
            neg.decided_by = principal.user_id
            neg.decided_at = now
            neg.updated_at = now
            uow.negotiations.update(neg)

            ev = self._record_negotiation_resolution(
                uow,
                task=task,
                neg=neg,
                actor_id=principal.user_id,
                decision=decision,
                clean_reply=clean_reply,
                now=now,
            )
            uow.commit()
            return neg, task, [ev]

    @staticmethod
    def _apply_counter_terms(
        task: TaskCard,
        neg: TaskNegotiation,
        *,
        members_map: dict[str, Any],
        now: datetime,
        deliverable: str | None,
        checklist: list[str] | None,
        duration_minutes: int | None,
        time_mode: TimeMode | None,
        due_at: datetime | None,
        clear_due_at: bool = False,
        flex_window_end: datetime | None = None,
        clear_flex_window_end: bool = False,
    ) -> None:
        if deliverable is not None:
            task.deliverable = deliverable.strip() or None
        if checklist is not None:
            task.checklist = [c.strip() for c in checklist if c.strip()]
        if duration_minutes is not None:
            task.duration_minutes = max(1, min(MAX_TASK_DURATION_MINUTES, duration_minutes))
        if time_mode is not None:
            task.time_mode = time_mode
            if time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD}:
                if due_at is not None:
                    raise ValidationError(t("task.val.summary"))
                task.due_at = None
        if clear_due_at:
            task.due_at = None
            if time_mode is None and task.time_mode == TimeMode.EXACT:
                task.time_mode = TimeMode.TBD
        if due_at is not None:
            if task.time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD} and time_mode is not None:
                raise ValidationError(t("task.val.summary"))
            task.due_at = normalize_utc_or_aware(due_at, now)
            if time_mode is None:
                task.time_mode = TimeMode.EXACT
        if clear_flex_window_end or task.time_mode != TimeMode.FLEXIBLE:
            task.flex_window_end = None
        elif flex_window_end is not None:
            task.flex_window_end = normalize_utc_or_aware(flex_window_end, now)
        if task.assignee_id == "UNASSIGNED" and neg.initiator_id in members_map:
            task.assignee_id = neg.initiator_id
        task.state = TaskState.PENDING_CONFIRM
        neg.status = "COUNTERED"

    @staticmethod
    def _apply_negotiation_reassignment(
        task: TaskCard,
        neg: TaskNegotiation,
        *,
        actor_id: str,
        scope: Any,
        members_map: dict[str, Any],
        all_tasks: dict[str, TaskCard],
        assignee_id: str | None,
    ) -> None:
        target_uid = (assignee_id or str(neg.proposed_changes.get("suggested_assignee_id") or "")).strip()
        if not target_uid or target_uid == "UNASSIGNED":
            raise ValidationError(t("neg.reassign_required"))
        if target_uid not in members_map:
            raise NotFoundError(t("neg.reassign_not_in_scope"))
        ok, block_reason = can_assign_to_member(
            scope=scope,
            actor_user_id=actor_id,
            target_user_id=target_uid,
            members_by_user=members_map,
        )
        if not ok:
            raise ForbiddenScopeError(block_reason or t("neg.reassign_denied"))
        task.assignee_id = target_uid
        task.pending_handoff_to = None
        task.state = (
            resolve_ready_or_waiting(task, all_tasks) if target_uid == actor_id else TaskState.PENDING_CONFIRM
        )
        neg.status = "ACCEPTED"

    def _record_negotiation_resolution(
        self,
        uow: UnitOfWork,
        *,
        task: TaskCard,
        neg: TaskNegotiation,
        actor_id: str,
        decision: TaskNegotiationLeaderDecision,
        clean_reply: str,
        now: datetime,
    ) -> DomainEvent:
        uow.tasks.append_audit(
            TaskAuditEntry(
                audit_id=self._id_gen.new_id("aud"),
                task_id=task.task_id,
                actor_id=actor_id,
                action=f"negotiation_{decision}",
                diff={
                    "negotiation_id": neg.negotiation_id,
                    "decision": decision,
                    "reply": clean_reply,
                    "new_state": task.state.value,
                    "assignee_id": task.assignee_id,
                },
                created_at=now,
            )
        )
        recipient_loc = resolve_user_locale(uow, neg.initiator_id)
        decision_label = t(f"neg.decision.{decision}", locale=recipient_loc)
        sep = "：" if recipient_loc == "zh-CN" else ": "
        summary = f"{decision_label}{(sep + clean_reply) if clean_reply else ''}"
        targets = tuple(
            sorted(
                {
                    uid
                    for uid in (task.creator_id, task.assignee_id, neg.initiator_id, neg.recipient_id)
                    if uid and uid != "UNASSIGNED"
                }
            )
        )
        return emit_domain_event(
            uow,
            self._id_gen,
            self._clock,
            event_type="task.negotiation_resolved",
            scope_id=task.scope_id,
            actor_id=actor_id,
            target_user_ids=targets,
            payload={
                "task_id": task.task_id,
                "scope_id": task.scope_id,
                "title": task.title,
                "negotiation_id": neg.negotiation_id,
                "decision": decision,
                "reply": clean_reply,
                "summary": summary,
                "version": task.version,
            },
        )

    def _apply_proposal_to_task(
        self,
        uow: UnitOfWork,
        *,
        task: TaskCard,
        changes: dict[str, Any],
        actor_id: str,
        scope: Any,
        members_map: dict[str, Any],
        all_tasks: dict[str, TaskCard],
        now: datetime,
        explicit_assignee_id: str | None = None,
    ) -> None:
        if "deliverable" in changes:
            val = str(changes["deliverable"] or "").strip()
            task.deliverable = val or None
        if "checklist" in changes and isinstance(changes["checklist"], list):
            task.checklist = [str(c).strip() for c in changes["checklist"] if str(c).strip()]
        if "duration_minutes" in changes and changes["duration_minutes"] is not None:
            task.duration_minutes = max(1, min(MAX_TASK_DURATION_MINUTES, int(changes["duration_minutes"])))
        if "time_mode" in changes and changes["time_mode"]:
            task.time_mode = TimeMode(str(changes["time_mode"]))
            if task.time_mode in {TimeMode.FLEXIBLE, TimeMode.TBD}:
                task.due_at = None
            if task.time_mode != TimeMode.FLEXIBLE:
                task.flex_window_end = None
        if "due_at" in changes and changes["due_at"] and task.time_mode not in {TimeMode.FLEXIBLE, TimeMode.TBD}:
            parsed = datetime.fromisoformat(str(changes["due_at"]))
            task.due_at = normalize_utc_or_aware(parsed, now)
            if "time_mode" not in changes:
                task.time_mode = TimeMode.EXACT
        if "flex_window_end" in changes:
            raw_fwe = changes["flex_window_end"]
            if not raw_fwe or task.time_mode != TimeMode.FLEXIBLE:
                task.flex_window_end = None
            else:
                task.flex_window_end = normalize_utc_or_aware(datetime.fromisoformat(str(raw_fwe)), now)
        elif task.time_mode != TimeMode.FLEXIBLE:
            task.flex_window_end = None

        next_assignee = explicit_assignee_id or changes.get("suggested_assignee_id")
        assignee_changed = False
        if next_assignee is not None:
            clean_next = str(next_assignee).strip()
            if clean_next and clean_next != task.assignee_id:
                if clean_next != "UNASSIGNED":
                    if clean_next not in members_map:
                        raise NotFoundError(t("neg.reassign_not_in_scope"))
                    ok, reason = can_assign_to_member(
                        scope=scope,
                        actor_user_id=actor_id,
                        target_user_id=clean_next,
                        members_by_user=members_map,
                    )
                    if not ok:
                        raise ForbiddenScopeError(reason or t("neg.reassign_denied"))
                task.assignee_id = clean_next
                task.pending_handoff_to = None
                assignee_changed = True

        if task.assignee_id == "UNASSIGNED":
            task.state = TaskState.CONFLICT
        elif task.pending_handoff_to:
            task.assignee_id = task.pending_handoff_to
            task.pending_handoff_to = None
            task.state = resolve_ready_or_waiting(task, all_tasks)
        elif assignee_changed and task.assignee_id != actor_id:
            m = members_map.get(task.assignee_id)
            if m is not None and m.status == MemberStatus.SHADOW:
                task.state = resolve_ready_or_waiting(task, all_tasks)
            else:
                task.state = TaskState.PENDING_CONFIRM
        else:
            task.state = resolve_ready_or_waiting(task, all_tasks)

        # Check hard conflict if EXACT slot is assigned to a user
        if (
            task.state in {TaskState.READY, TaskState.WAITING}
            and task.time_mode == TimeMode.EXACT
            and task.due_at is not None
            and task.assignee_id != "UNASSIGNED"
        ):
            hard_overlaps, _ = find_hard_lock_overlaps(
                uow,
                assignee_id=task.assignee_id,
                start_at=task.due_at,
                duration_minutes=task.duration_minutes,
                exclude_task_id=task.task_id,
            )
            if hard_overlaps:
                task.state = TaskState.CONFLICT

    @staticmethod
    def _load_member_prefs(uow: UnitOfWork, members: list[Any]) -> dict[str, UserPreferences]:
        prefs_by_user: dict[str, UserPreferences] = {}
        for m in members:
            p = uow.users.get_preferences(m.user_id)
            if p is not None:
                prefs_by_user[m.user_id] = p
        return prefs_by_user

    @staticmethod
    def _compute_impact(
        uow: UnitOfWork,
        *,
        task: TaskCard,
        changes: dict[str, Any],
        all_tasks: dict[str, TaskCard] | None = None,
    ) -> dict[str, Any]:
        due_raw = changes.get("due_at")
        proposed_due: datetime | None = task.due_at
        if due_raw:
            proposed_due = datetime.fromisoformat(str(due_raw))
        proposed_dur = int(changes.get("duration_minutes") or task.duration_minutes)
        target_uid = str(changes.get("suggested_assignee_id") or task.assignee_id)

        if proposed_due is None or target_uid == "UNASSIGNED":
            return {
                "has_hard_conflict": False,
                "has_negotiable_conflict": False,
                "causes_cascade": False,
                "downstream_shift_count": 0,
                "downstream_titles": [],
            }

        tasks_map = (
            all_tasks
            if all_tasks is not None
            else {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}
        )
        blocks = uow.availability.list_blocks_for_user(
            target_uid,
            from_at=proposed_due - timedelta(days=2),
            to_at=proposed_due + timedelta(days=7),
        )
        ripple = simulate_ripple(
            root_task=task,
            proposed_due_at=proposed_due,
            proposed_duration_minutes=proposed_dur,
            tasks_by_id=tasks_map,
            assignee_blocks=blocks,
        )
        shifted = [item for item in ripple.downstream_impacts if item.requires_shift]
        return {
            "has_hard_conflict": ripple.has_hard_conflict,
            "has_negotiable_conflict": ripple.has_negotiable_conflict,
            "causes_cascade": ripple.causes_cascade,
            "downstream_shift_count": len(shifted),
            "downstream_titles": [item.title for item in shifted[:5]],
        }

    def get_deterministic_suggestions(self, principal: Principal, task_id: str) -> dict[str, Any]:
        ensure_permission(principal, "tasks:read")
        now = self._clock.now()
        with self._uow() as uow:
            task = load_readable_task(uow, principal, task_id)
            ensure_permission(principal, "tasks:read", scope_id=task.scope_id)
            members = uow.scopes.list_members(task.scope_id)
            scope = uow.scopes.get_scope(task.scope_id)
            target_uid = (
                task.pending_handoff_to
                if task.pending_handoff_to
                else (task.assignee_id if task.assignee_id != "UNASSIGNED" else (principal.user_id or task.creator_id))
            )
            blocks = uow.availability.list_blocks_for_user(
                target_uid,
                from_at=now - timedelta(days=1),
                to_at=now + timedelta(days=8),
            )
            prefs = uow.users.get_preferences(target_uid)
            free_slots = suggest_free_slots(
                search_from=now,
                duration_minutes=task.duration_minutes,
                blocks=blocks,
                prefs=prefs,
                scope=scope,
                max_suggestions=3,
                horizon_days=7,
            )
            all_scope_tasks = uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)
            scope_tasks = [
                t for t in all_scope_tasks if t.state not in {TaskState.DONE, TaskState.CANCELLED_NOTICE}
            ]
            members_with_load = [
                (
                    m,
                    sum(
                        1
                        for t in scope_tasks
                        if t.assignee_id == m.user_id and t.task_id != task.task_id
                    ),
                )
                for m in members
            ]
            actor_uid = principal.user_id or target_uid
            presets = build_deterministic_negotiation_suggestions(
                task=task,
                free_slots=free_slots,
                members_with_load=members_with_load,
                actor_user_id=actor_uid,
                now=now,
            )
            member_names = {m.user_id: m.display_name for m in members}
            all_tasks_by_id = {t.task_id: t for t in all_scope_tasks}
            for item in presets:
                item["impact_summary"] = self._compute_impact(
                    uow, task=task, changes=item["proposed_changes"], all_tasks=all_tasks_by_id
                )
                sug_uid = item["proposed_changes"].get("suggested_assignee_id")
                if isinstance(sug_uid, str) and sug_uid:
                    item["suggested_assignee_name"] = (
                        t("scope.unassigned_pool") if sug_uid == "UNASSIGNED" else member_names.get(sug_uid, sug_uid)
                    )
            return {
                "negotiation_presets": presets,
                "decline_reasons": list(default_decline_reasons()),
            }

    def build_ai_suggest_context(self, principal: Principal, task_id: str) -> dict[str, Any]:
        ctx = self.build_parse_context(principal, task_id)
        task: TaskCard = ctx["task"]
        scope = ctx["scope"]
        members: list[Any] = ctx["scope_members"]
        now: datetime = ctx["now"]
        target_uid = principal.user_id or task.assignee_id
        with self._uow() as uow:
            blocks = uow.availability.list_blocks_for_user(
                target_uid,
                from_at=now - timedelta(days=1),
                to_at=now + timedelta(days=8),
            )
            prefs = uow.users.get_preferences(target_uid)
            free_slots = suggest_free_slots(
                search_from=now,
                duration_minutes=task.duration_minutes,
                blocks=blocks,
                prefs=prefs,
                scope=scope,
                max_suggestions=4,
                horizon_days=7,
            )
            scope_tasks = [
                t
                for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=False)
                if t.state != TaskState.CANCELLED_NOTICE
            ]
            member_loads = {
                m.user_id: sum(
                    1
                    for t in scope_tasks
                    if t.assignee_id == m.user_id and t.task_id != task.task_id
                )
                for m in members
            }
        return {
            **ctx,
            "free_slots": [
                {
                    "start_at": s.start_at.isoformat(),
                    "end_at": s.end_at.isoformat(),
                    "label": format_slot_label(s.start_at, now),
                }
                for s in free_slots
            ],
            "member_loads": member_loads,
        }

    def reconcile_ai_suggestions(
        self,
        principal: Principal,
        task_id: str,
        raw_items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        ensure_permission(principal, "tasks:act")
        if not principal.user_id:
            raise ForbiddenScopeError(t("neg.user_required"))
        with self._uow() as uow:
            task, scope, members = self._load_negotiable_task(uow, principal, task_id)
            prefs_by_user = self._load_member_prefs(uow, members)
            member_names = {m.user_id: m.display_name for m in members}
            all_tasks_by_id = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(task.scope_id, include_done=True)}

            items: list[dict[str, Any]] = []
            for idx, raw in enumerate(raw_items[:3]):
                raw_msg = str(raw.get("raw_message") or raw.get("summary_for_recipient") or "").strip()
                clean_stance, clean_summary, changes = reconcile_negotiation_proposal(
                    task=task,
                    scope=scope,
                    scope_members=members,
                    prefs_by_user=prefs_by_user,
                    raw_message=raw_msg,
                    stance=raw.get("stance"),
                    proposed_due_at=raw.get("proposed_due_at"),
                    proposed_anchor_date=raw.get("proposed_anchor_date"),
                    proposed_anchor=raw.get("proposed_anchor"),
                    proposed_duration_minutes=raw.get("proposed_duration_minutes"),
                    proposed_time_mode=raw.get("proposed_time_mode"),
                    proposed_deliverable=raw.get("proposed_deliverable"),
                    proposed_checklist=raw.get("proposed_checklist"),
                    suggested_assignee_id=raw.get("suggested_assignee_id"),
                    summary_for_recipient=raw.get("summary_for_recipient"),
                )
                impact = self._compute_impact(uow, task=task, changes=changes, all_tasks=all_tasks_by_id)
                sug_uid = changes.get("suggested_assignee_id")
                sug_name = (
                    t("scope.unassigned_pool")
                    if sug_uid == "UNASSIGNED"
                    else (member_names.get(sug_uid, sug_uid) if isinstance(sug_uid, str) else None)
                )
                label = str(raw.get("label") or clean_summary[:18]).strip()[:24] or t("neg.ai_label_fallback")
                desc = str(raw.get("description") or t("neg.ai_desc_fallback")).strip()[:80]
                items.append(
                    {
                        "suggestion_id": f"ai_neg_{idx + 1}",
                        "source": "llm",
                        "label": label,
                        "description": desc,
                        "stance": clean_stance,
                        "raw_message": raw_msg or clean_summary,
                        "summary_for_recipient": clean_summary,
                        "proposed_changes": changes,
                        "impact_summary": impact,
                        "suggested_assignee_name": sug_name,
                    }
                )
            return items
