"""Two-Phase Cross-Team Rebalance Transaction Service (strictly confidential between teams)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal

from oncue.domain.errors import (
    ForbiddenScopeError,
    HardLockConflictError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.i18n import t, t_plural
from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_TASK_DURATION_MINUTES,
    MAX_TITLE_VISUAL_UNITS,
    DomainEvent,
    MemberStatus,
    Principal,
    RebalanceStatus,
    RebalanceTransaction,
    Rigidity,
    TaskCard,
    TaskState,
    TimeBlock,
    TimeMode,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    is_personal_scope,
    sanitized_team_a_defer_reason,
)
from oncue.domain.rules.text_width import truncate_visual_width
from oncue.domain.rules.time_resolver import find_overlapping_blocks, suggest_free_slots
from oncue.domain.services.common import emit_domain_event, normalize_utc_or_aware
from oncue.domain.services.task_support import sync_time_block


class RebalanceService:
    def __init__(self, uow_factory: UoWFactory, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def initiate_rebalance(
        self,
        principal: Principal,
        *,
        target_user_id: str,
        team_b_scope_id: str,
        team_b_title: str,
        team_b_checklist: list[str] | None = None,
        team_b_start_at: datetime,
        team_b_duration_minutes: int = 60,
    ) -> tuple[RebalanceTransaction, list[DomainEvent]]:
        ensure_permission(principal, "rebalance:act")
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("rb.bot_denied"))
        if not principal.user_id:
            raise ValidationError(t("rb.user_required"))
        if not (1 <= team_b_duration_minutes <= MAX_TASK_DURATION_MINUTES):
            raise ValidationError(t("task.val.summary"))

        now = self._clock.now()
        team_b_start_at = normalize_utc_or_aware(team_b_start_at, now)
        end_b = team_b_start_at + timedelta(minutes=team_b_duration_minutes)

        with self._uow() as uow:
            is_member = uow.scopes.get_member(team_b_scope_id, principal.user_id) is not None
            ensure_scope_access(principal, team_b_scope_id, is_member=is_member, write=True)
            if uow.scopes.get_member(team_b_scope_id, target_user_id) is None:
                raise ValidationError(t("rb.target_not_in_scope"))

            all_user_blocks = uow.availability.list_blocks_for_user(
                target_user_id,
                from_at=team_b_start_at - timedelta(days=1),
                to_at=max(end_b + timedelta(days=8), team_b_start_at + timedelta(days=8)),
            )
            overlaps = find_overlapping_blocks(team_b_start_at, end_b, all_user_blocks)
            if any(b.rigidity == Rigidity.HARD_LOCK for b in overlaps):
                raise HardLockConflictError(t("rb.slot_locked"))
            task_overlaps = [b for b in overlaps if b.source_type == "task"]
            if not task_overlaps:
                raise ValidationError(t("rb.no_team_conflict"))

            overlapping_tasks: list[TaskCard] = []
            seen_task_ids: set[str] = set()
            for blk in task_overlaps:
                if blk.source_id in seen_task_ids:
                    continue
                seen_task_ids.add(blk.source_id)
                t_cand = uow.tasks.get_task(blk.source_id)
                if t_cand is None:
                    raise NotFoundError(t("rb.original_task_missing"))
                if is_personal_scope(t_cand.scope_id):
                    raise HardLockConflictError(t("rb.slot_locked"))
                overlapping_tasks.append(t_cand)
            if len(overlapping_tasks) > 1:
                raise HardLockConflictError(t("rb.slot_locked"))
            team_a_task = overlapping_tasks[0]

            # Deterministically find earliest ripple-safe slot after team_b end
            all_a_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(team_a_task.scope_id, include_done=True)}
            prefs = uow.users.get_preferences(target_user_id)
            scope_a = uow.scopes.get_scope(team_a_task.scope_id)
            # Treat Team B's requested window as occupied and exclude Team A's current slot when rescheduling it.
            hypothetical_blocks = [
                *(
                    b
                    for b in all_user_blocks
                    if not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                ),
                TimeBlock(
                    block_id="hyp_b",
                    user_id=target_user_id,
                    source_type="rebalance_hold",
                    source_id="hyp_b",
                    start_at=team_b_start_at,
                    end_at=end_b,
                    rigidity=Rigidity.HARD_LOCK,
                ),
            ]
            suggestions = suggest_free_slots(
                search_from=end_b,
                duration_minutes=team_a_task.duration_minutes,
                blocks=hypothetical_blocks,
                prefs=prefs,
                scope=scope_a,
                max_suggestions=5,
            )
            prop_start: datetime | None = None
            prop_end: datetime | None = None
            ripple = None
            for cand in suggestions:
                cand_ripple = simulate_ripple(
                    root_task=team_a_task,
                    proposed_due_at=cand.start_at,
                    proposed_duration_minutes=team_a_task.duration_minutes,
                    tasks_by_id=all_a_tasks,
                    assignee_blocks=hypothetical_blocks,
                )
                if not cand_ripple.has_hard_conflict:
                    prop_start = cand.start_at
                    prop_end = cand.end_at
                    ripple = cand_ripple
                    break

            if prop_start is None or prop_end is None or ripple is None:
                fallback_blocks = [
                    *(
                        b
                        for b in uow.availability.list_blocks_for_user(
                            target_user_id,
                            from_at=end_b,
                            to_at=end_b + timedelta(days=15),
                        )
                        if not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                    ),
                    TimeBlock(
                        block_id="hyp_b",
                        user_id=target_user_id,
                        source_type="rebalance_hold",
                        source_id="hyp_b",
                        start_at=team_b_start_at,
                        end_at=end_b,
                        rigidity=Rigidity.HARD_LOCK,
                    ),
                ]
                dur_td = timedelta(minutes=team_a_task.duration_minutes)
                cursor = end_b + timedelta(hours=1)
                deadline = end_b + timedelta(days=14)
                while cursor <= deadline:
                    cand_end = cursor + dur_td
                    hard_hits = [
                        b
                        for b in find_overlapping_blocks(cursor, cand_end, fallback_blocks)
                        if b.rigidity == Rigidity.HARD_LOCK
                    ]
                    if hard_hits:
                        latest_end = max(b.end_at for b in hard_hits)
                        rem = latest_end.minute % 30
                        if rem != 0 or latest_end.second != 0 or latest_end.microsecond != 0:
                            cursor = latest_end.replace(second=0, microsecond=0) + timedelta(minutes=(30 - rem))
                        else:
                            cursor = latest_end
                        continue
                    cand_ripple = simulate_ripple(
                        root_task=team_a_task,
                        proposed_due_at=cursor,
                        proposed_duration_minutes=team_a_task.duration_minutes,
                        tasks_by_id=all_a_tasks,
                        assignee_blocks=fallback_blocks,
                    )
                    if not cand_ripple.has_hard_conflict:
                        prop_start = cursor
                        prop_end = cand_end
                        ripple = cand_ripple
                        break
                    cursor += timedelta(minutes=30)

            if prop_start is None or prop_end is None or ripple is None or ripple.has_hard_conflict:
                raise HardLockConflictError(t("rb.slot_locked"))
            if not ripple.downstream_impacts:
                slack_summary = t("rb.slack_none")
            elif not ripple.causes_cascade:
                slack_summary = t_plural("rb.slack_ok", len(ripple.downstream_impacts))
            else:
                shift_count = sum(1 for d in ripple.downstream_impacts if d.requires_shift)
                slack_summary = t_plural("rb.slack_cascade", shift_count)

            tx = RebalanceTransaction(
                rebalance_id=self._id_gen.new_id("rb"),
                user_id=target_user_id,
                team_a_task_id=team_a_task.task_id,
                team_b_scope_id=team_b_scope_id,
                team_b_creator_id=principal.user_id,
                team_b_title=(
                    truncate_visual_width(team_b_title.strip(), MAX_TITLE_VISUAL_UNITS)
                    or t("rb.default_b_title")
                ),
                team_b_checklist=[
                    truncate_visual_width(c.strip(), MAX_CHECKLIST_ITEM_VISUAL_UNITS)
                    for c in (team_b_checklist or [])
                    if c.strip()
                ][:3],
                team_b_start_at=team_b_start_at,
                team_b_duration_minutes=team_b_duration_minutes,
                proposed_new_start_at=prop_start,
                proposed_new_end_at=prop_end,
                slack_summary=slack_summary,
                status=RebalanceStatus.PENDING_USER,
                created_at=now,
                updated_at=now,
            )
            uow.rebalances.save(tx)
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="rebalance.requested",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=(target_user_id,),
                payload={
                    "rebalance_id": tx.rebalance_id,
                    "status": tx.status.value,
                    "slack_summary": tx.slack_summary,
                },
            )
            uow.commit()
            return tx, [evt]

    def decide(
        self,
        principal: Principal,
        rebalance_id: str,
        *,
        decision: Literal["defer", "handoff", "decline"],
        handoff_to_user_id: str | None = None,
        reason: str | None = None,
    ) -> tuple[RebalanceTransaction, list[DomainEvent]]:
        ensure_permission(principal, "rebalance:act")
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("rb.bot_denied"))
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError(t("rb.not_found"))
            if principal.user_id != tx.user_id:
                raise ForbiddenScopeError(t("rb.actor_only"))
            if tx.status != RebalanceStatus.PENDING_USER:
                raise InvalidStateTransitionError(t("rb.invalid_state"))

            prev_ver = tx.version
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                raise NotFoundError(t("rb.original_task_missing"))
            if principal.allowed_scope_ids is not None and (
                team_a_task.scope_id not in principal.allowed_scope_ids
                or tx.team_b_scope_id not in principal.allowed_scope_ids
            ):
                raise ForbiddenScopeError(t("privacy.token_scope_denied"))
            if decision in {"defer", "handoff"} and (
                team_a_task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}
                or team_a_task.assignee_id != tx.user_id
            ):
                raise InvalidStateTransitionError(t("rb.invalid_state"))

            events: list[DomainEvent] = []
            if decision == "defer":
                hold_blocks = uow.availability.list_blocks_for_user(
                    tx.user_id,
                    from_at=tx.proposed_new_start_at - timedelta(days=1),
                    to_at=tx.proposed_new_end_at + timedelta(days=1),
                )
                if any(
                    b.rigidity == Rigidity.HARD_LOCK
                    and not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                    for b in find_overlapping_blocks(
                        tx.proposed_new_start_at, tx.proposed_new_end_at, hold_blocks
                    )
                ):
                    raise HardLockConflictError(t("rb.slot_locked"))
                self._save_tx_transition(
                    uow, tx, status=RebalanceStatus.AWAITING_TEAM_A, prev_version=prev_ver, now=now
                )
                # Lock proposed new slot on user's timeline to prevent concurrent double-booking
                uow.availability.upsert_task_block(
                    TimeBlock(
                        block_id=f"hold_{tx.rebalance_id}",
                        user_id=tx.user_id,
                        source_type="rebalance_hold",
                        source_id=tx.rebalance_id,
                        start_at=tx.proposed_new_start_at,
                        end_at=tx.proposed_new_end_at,
                        rigidity=Rigidity.HARD_LOCK,
                    )
                )
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.deferred_to_team_a",
                        scope_id=team_a_task.scope_id,
                        actor_id=tx.user_id,
                        target_user_ids=(team_a_task.creator_id,),
                        payload={
                            "rebalance_id": tx.rebalance_id,
                            "team_a_task_id": team_a_task.task_id,
                            "proposed_new_start_at": tx.proposed_new_start_at.isoformat(),
                            "sanitized_reason": sanitized_team_a_defer_reason(
                                tx.proposed_new_start_at.strftime("%m/%d %H:%M"),
                                tx.slack_summary,
                            ),
                        },
                    )
                )

            elif decision == "handoff":
                clean_handoff = (handoff_to_user_id or "").strip()
                if not clean_handoff or clean_handoff == "UNASSIGNED" or clean_handoff == tx.user_id:
                    raise ValidationError(t("rb.reassign_target_required"))
                handoff_to_user_id = clean_handoff
                target_member = uow.scopes.get_member(team_a_task.scope_id, handoff_to_user_id)
                if target_member is None:
                    raise ValidationError(t("rb.reassign_not_in_scope"))
                team_b_end = tx.team_b_start_at + timedelta(minutes=tx.team_b_duration_minutes)
                handoff_blocks = uow.availability.list_blocks_for_user(
                    tx.user_id,
                    from_at=tx.team_b_start_at - timedelta(days=1),
                    to_at=team_b_end + timedelta(days=1),
                )
                if any(
                    b.rigidity == Rigidity.HARD_LOCK
                    and not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                    for b in find_overlapping_blocks(tx.team_b_start_at, team_b_end, handoff_blocks)
                ):
                    raise HardLockConflictError(t("rb.slot_locked"))
                t_prev = team_a_task.version
                if target_member.status == MemberStatus.SHADOW:
                    team_a_task.assignee_id = handoff_to_user_id
                    team_a_task.pending_handoff_to = None
                else:
                    team_a_task.pending_handoff_to = handoff_to_user_id
                    team_a_task.state = TaskState.PENDING_CONFIRM
                team_a_task.version += 1
                team_a_task.updated_at = now
                uow.tasks.update_task(team_a_task, expected_version=t_prev)
                uow.availability.delete_blocks_by_source("task", team_a_task.task_id)
                if target_member.status == MemberStatus.SHADOW:
                    uow.notifications.cancel_pending_for_task(team_a_task.task_id, "DUE_SOON", now)
                uow.notifications.cancel_pending_for_task(team_a_task.task_id, "UNLOCKED", now)

                # Confirm Team B emergency task immediately
                self._create_team_b_ready_task(uow, tx, now)
                self._save_tx_transition(
                    uow, tx, status=RebalanceStatus.COMPLETED_HANDOFF, prev_version=prev_ver, now=now
                )
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.handed_off",
                        scope_id=None,
                        actor_id=tx.user_id,
                        target_user_ids=(team_a_task.creator_id, handoff_to_user_id, tx.team_b_creator_id),
                        payload={"rebalance_id": tx.rebalance_id, "status": tx.status.value},
                    )
                )

            else:  # decline
                tx.last_rejection_reason = reason
                self._save_tx_transition(
                    uow, tx, status=RebalanceStatus.DECLINED, prev_version=prev_ver, now=now
                )
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.declined",
                        scope_id=tx.team_b_scope_id,
                        actor_id=tx.user_id,
                        target_user_ids=(tx.team_b_creator_id,),
                        payload={
                            "rebalance_id": tx.rebalance_id,
                            "status": tx.status.value,
                            "reason": reason or t("rb.default_decline_reason"),
                        },
                    )
                )

            uow.commit()
            return tx, events

    def team_a_respond(
        self,
        principal: Principal,
        rebalance_id: str,
        *,
        decision: Literal["approve", "reject"],
        reason: str | None = None,
    ) -> tuple[RebalanceTransaction, list[DomainEvent]]:
        ensure_permission(principal, "rebalance:act")
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("rb.bot_denied"))
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError(t("rb.not_found"))
            if tx.status != RebalanceStatus.AWAITING_TEAM_A:
                raise InvalidStateTransitionError(t("rb.not_awaiting_team_a"))
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                raise NotFoundError(t("rb.original_task_missing"))
            if principal.allowed_scope_ids is not None and (
                team_a_task.scope_id not in principal.allowed_scope_ids
                or tx.team_b_scope_id not in principal.allowed_scope_ids
            ):
                raise ForbiddenScopeError(t("privacy.token_scope_denied"))
            if principal.user_id != team_a_task.creator_id:
                raise ForbiddenScopeError(t("rb.approve_creator_only"))
            if decision == "approve" and (
                team_a_task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}
                or team_a_task.assignee_id != tx.user_id
            ):
                raise InvalidStateTransitionError(t("rb.invalid_state"))

            prev_ver = tx.version
            events: list[DomainEvent] = []
            uow.availability.delete_blocks_by_source("rebalance_hold", tx.rebalance_id)

            if decision == "approve":
                team_b_end = tx.team_b_start_at + timedelta(minutes=tx.team_b_duration_minutes)
                approve_blocks = uow.availability.list_blocks_for_user(
                    tx.user_id,
                    from_at=min(tx.team_b_start_at, tx.proposed_new_start_at) - timedelta(days=1),
                    to_at=max(team_b_end, tx.proposed_new_end_at) + timedelta(days=1),
                )
                if any(
                    b.rigidity == Rigidity.HARD_LOCK
                    and not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                    for b in find_overlapping_blocks(
                        tx.proposed_new_start_at, tx.proposed_new_end_at, approve_blocks
                    )
                ):
                    raise HardLockConflictError(t("rb.slot_locked"))
                if any(
                    b.rigidity == Rigidity.HARD_LOCK
                    and not (b.source_type == "task" and b.source_id == team_a_task.task_id)
                    for b in find_overlapping_blocks(tx.team_b_start_at, team_b_end, approve_blocks)
                ):
                    raise HardLockConflictError(t("rb.slot_locked"))
                t_prev = team_a_task.version
                team_a_task.due_at = tx.proposed_new_start_at
                team_a_task.time_mode = TimeMode.EXACT
                team_a_task.version += 1
                team_a_task.updated_at = now
                uow.tasks.update_task(team_a_task, expected_version=t_prev)
                sync_time_block(uow, team_a_task)
                uow.notifications.cancel_pending_for_task(team_a_task.task_id, "DUE_SOON", now)
                self._create_team_b_ready_task(uow, tx, now)
                self._save_tx_transition(
                    uow, tx, status=RebalanceStatus.COMPLETED_DEFER, prev_version=prev_ver, now=now
                )
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.approved",
                        scope_id=None,
                        actor_id=principal.user_id,
                        target_user_ids=(tx.user_id, tx.team_b_creator_id),
                        payload={
                            "rebalance_id": tx.rebalance_id,
                            "status": tx.status.value,
                            "team_a_task_id": team_a_task.task_id,
                        },
                    )
                )
            else:
                # Atomic rollback to PENDING_USER; original Team A slot stays untouched
                tx.attempt_count += 1
                tx.last_rejection_reason = reason or t("rb.default_reject_reason")
                self._save_tx_transition(
                    uow, tx, status=RebalanceStatus.PENDING_USER, prev_version=prev_ver, now=now
                )
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.rejected_rollback",
                        scope_id=None,
                        actor_id=principal.user_id,
                        target_user_ids=(tx.user_id,),
                        payload={
                            "rebalance_id": tx.rebalance_id,
                            "status": tx.status.value,
                            "attempt_count": tx.attempt_count,
                            "reason": tx.last_rejection_reason,
                        },
                    )
                )

            uow.commit()
            return tx, events

    def withdraw(self, principal: Principal, rebalance_id: str) -> tuple[RebalanceTransaction, list[DomainEvent]]:
        ensure_permission(principal, "rebalance:act")
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("rb.bot_denied"))
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError(t("rb.not_found"))
            if principal.user_id != tx.user_id:
                raise ForbiddenScopeError(t("rb.withdraw_requester_only"))
            if tx.status != RebalanceStatus.AWAITING_TEAM_A:
                raise InvalidStateTransitionError(t("rb.withdraw_pending_only"))
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if principal.allowed_scope_ids is not None and (
                team_a_task is None
                or team_a_task.scope_id not in principal.allowed_scope_ids
                or tx.team_b_scope_id not in principal.allowed_scope_ids
            ):
                raise ForbiddenScopeError(t("privacy.token_scope_denied"))

            prev_ver = tx.version
            uow.availability.delete_blocks_by_source("rebalance_hold", tx.rebalance_id)
            self._save_tx_transition(
                uow, tx, status=RebalanceStatus.PENDING_USER, prev_version=prev_ver, now=now
            )
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="rebalance.withdrawn",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=(tx.user_id,),
                payload={"rebalance_id": tx.rebalance_id, "status": tx.status.value},
            )
            uow.commit()
            return tx, [evt]

    @staticmethod
    def _save_tx_transition(
        uow: UnitOfWork,
        tx: RebalanceTransaction,
        *,
        status: RebalanceStatus,
        prev_version: int,
        now: datetime,
    ) -> None:
        tx.status = status
        tx.version += 1
        tx.updated_at = now
        uow.rebalances.save(tx, expected_version=prev_version)

    def _create_team_b_ready_task(self, uow: UnitOfWork, tx: RebalanceTransaction, now: datetime) -> TaskCard:
        task_b = TaskCard(
            task_id=self._id_gen.new_id("task"),
            scope_id=tx.team_b_scope_id,
            creator_id=tx.team_b_creator_id,
            assignee_id=tx.user_id,
            state=TaskState.READY,
            title=tx.team_b_title,
            checklist=list(tx.team_b_checklist),
            due_at=tx.team_b_start_at,
            duration_minutes=tx.team_b_duration_minutes,
            time_mode=TimeMode.EXACT,
            rigidity=Rigidity.HARD_LOCK,
            source_text=t("rb.source_text"),
            version=1,
            created_at=now,
            updated_at=now,
        )
        uow.tasks.create_task(task_b)
        sync_time_block(uow, task_b)
        return task_b
