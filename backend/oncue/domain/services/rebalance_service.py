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
from oncue.domain.models import (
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
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    is_personal_scope,
    sanitized_team_a_defer_reason,
)
from oncue.domain.rules.time_resolver import find_overlapping_blocks, suggest_free_slots
from oncue.domain.services.common import emit_domain_event


class RebalanceService:
    def __init__(self, uow_factory: object, clock: Clock, id_gen: IdGenerator) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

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
            raise ForbiddenScopeError("Bot 令牌不允许发起跨团排期腾挪。")
        if not principal.user_id:
            raise ValidationError("需要用户身份发起协调。")

        now = self._clock.now()
        if team_b_start_at.tzinfo is None:
            team_b_start_at = team_b_start_at.replace(tzinfo=now.tzinfo)
        end_b = team_b_start_at + timedelta(minutes=team_b_duration_minutes)

        with self._uow() as uow:
            is_member = uow.scopes.get_member(team_b_scope_id, principal.user_id) is not None
            ensure_scope_access(principal, team_b_scope_id, is_member=is_member, write=True)
            if uow.scopes.get_member(team_b_scope_id, target_user_id) is None:
                raise ValidationError("目标成员不在发起协调的工作空间中。")

            blocks = uow.availability.list_blocks_for_user(
                target_user_id,
                from_at=team_b_start_at - timedelta(days=1),
                to_at=end_b + timedelta(days=1),
            )
            overlaps = find_overlapping_blocks(team_b_start_at, end_b, blocks)
            if any(b.rigidity == Rigidity.HARD_LOCK for b in overlaps):
                raise HardLockConflictError("该时段已硬锁定（HARD_LOCK），严禁跨团发起协调。")
            task_overlaps = [b for b in overlaps if b.source_type == "task"]
            if not task_overlaps:
                raise ValidationError("目标时段未命中需要协调的团队任务冲突。")

            team_a_task = uow.tasks.get_task(task_overlaps[0].source_id)
            if team_a_task is None:
                raise NotFoundError("冲突关联的既有任务不存在。")
            if is_personal_scope(team_a_task.scope_id):
                raise HardLockConflictError("该时段存在个人私事日程，不可发起跨团队改期协商。")

            # Deterministically find earliest ripple-safe slot after team_b end
            all_a_tasks = {t.task_id: t for t in uow.tasks.list_tasks_in_scope(team_a_task.scope_id, include_done=True)}
            prefs = uow.users.get_preferences(target_user_id)
            scope_a = uow.scopes.get_scope(team_a_task.scope_id)
            all_user_blocks = uow.availability.list_blocks_for_user(
                target_user_id,
                from_at=team_b_start_at,
                to_at=team_b_start_at + timedelta(days=7),
            )
            # Treat Team B's requested window as occupied when computing Team A's new slot
            hypothetical_blocks = [
                *all_user_blocks,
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
                max_suggestions=3,
            )
            if suggestions:
                prop_start = suggestions[0].start_at
                prop_end = suggestions[0].end_at
            else:
                prop_start = end_b + timedelta(hours=1)
                prop_end = prop_start + timedelta(minutes=team_a_task.duration_minutes)

            ripple = simulate_ripple(
                root_task=team_a_task,
                proposed_due_at=prop_start,
                proposed_duration_minutes=team_a_task.duration_minutes,
                tasks_by_id=all_a_tasks,
                assignee_blocks=hypothetical_blocks,
            )
            if not ripple.downstream_impacts:
                slack_summary = "无下游依赖任务，不影响整体进度"
            elif not ripple.causes_cascade:
                slack_summary = f"下游 {len(ripple.downstream_impacts)} 项任务余量充足，顺延无雪崩"
            else:
                shift_count = sum(1 for d in ripple.downstream_impacts if d.requires_shift)
                slack_summary = f"注意：顺延将影响 {shift_count} 项下游节点"

            tx = RebalanceTransaction(
                rebalance_id=self._id_gen.new_id("rb"),
                user_id=target_user_id,
                team_a_task_id=team_a_task.task_id,
                team_b_scope_id=team_b_scope_id,
                team_b_creator_id=principal.user_id,
                team_b_title=team_b_title.strip()[:15] or "紧急协作任务",
                team_b_checklist=[c.strip()[:25] for c in (team_b_checklist or []) if c.strip()][:3],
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
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError("跨团腾挪事务不存在。")
            if principal.user_id != tx.user_id:
                raise ForbiddenScopeError("仅居中协调本人可对该冲突作出裁决。")
            if tx.status != RebalanceStatus.PENDING_USER:
                raise InvalidStateTransitionError("当前状态不允许执行用户裁决。")

            prev_ver = tx.version
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                raise NotFoundError("团队 A 原任务不存在。")

            events: list[DomainEvent] = []
            if decision == "defer":
                tx.status = RebalanceStatus.AWAITING_TEAM_A
                tx.version += 1
                tx.updated_at = now
                uow.rebalances.save(tx, expected_version=prev_ver)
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
                if not handoff_to_user_id:
                    raise ValidationError("选择转派方案必须指定 handoff_to_user_id。")
                target_member = uow.scopes.get_member(team_a_task.scope_id, handoff_to_user_id)
                if target_member is None:
                    raise ValidationError("目标接手人不在团队 A 空间内。")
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

                # Confirm Team B emergency task immediately
                self._create_team_b_ready_task(uow, tx, now)
                tx.status = RebalanceStatus.COMPLETED_HANDOFF
                tx.version += 1
                tx.updated_at = now
                uow.rebalances.save(tx, expected_version=prev_ver)
                events.append(
                    emit_domain_event(
                        uow,
                        self._id_gen,
                        self._clock,
                        event_type="rebalance.handed_off",
                        scope_id=team_a_task.scope_id,
                        actor_id=tx.user_id,
                        target_user_ids=(team_a_task.creator_id, handoff_to_user_id, tx.team_b_creator_id),
                        payload={"rebalance_id": tx.rebalance_id, "status": tx.status.value},
                    )
                )

            else:  # decline
                tx.status = RebalanceStatus.DECLINED
                tx.last_rejection_reason = reason
                tx.version += 1
                tx.updated_at = now
                uow.rebalances.save(tx, expected_version=prev_ver)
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
                            "reason": reason or "该时段暂无协调余量，建议改期或换人",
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
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError("跨团腾挪事务不存在。")
            if tx.status != RebalanceStatus.AWAITING_TEAM_A:
                raise InvalidStateTransitionError("当前状态不在团队 A 待审批阶段。")
            team_a_task = uow.tasks.get_task(tx.team_a_task_id)
            if team_a_task is None:
                raise NotFoundError("团队 A 原任务不存在。")
            if principal.user_id != team_a_task.creator_id:
                raise ForbiddenScopeError("仅团队 A 原任务发起人可批复顺延申请。")

            prev_ver = tx.version
            events: list[DomainEvent] = []
            uow.availability.delete_blocks_by_source("rebalance_hold", tx.rebalance_id)

            if decision == "approve":
                t_prev = team_a_task.version
                team_a_task.due_at = tx.proposed_new_start_at
                team_a_task.time_mode = TimeMode.EXACT
                team_a_task.version += 1
                team_a_task.updated_at = now
                uow.tasks.update_task(team_a_task, expected_version=t_prev)
                uow.availability.upsert_task_block(
                    TimeBlock(
                        block_id=f"blk_{team_a_task.task_id}",
                        user_id=team_a_task.assignee_id,
                        source_type="task",
                        source_id=team_a_task.task_id,
                        start_at=tx.proposed_new_start_at,
                        end_at=tx.proposed_new_end_at,
                        rigidity=team_a_task.rigidity,
                    )
                )
                self._create_team_b_ready_task(uow, tx, now)
                tx.status = RebalanceStatus.COMPLETED_DEFER
                tx.version += 1
                tx.updated_at = now
                uow.rebalances.save(tx, expected_version=prev_ver)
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
                tx.status = RebalanceStatus.PENDING_USER
                tx.attempt_count += 1
                tx.last_rejection_reason = reason or "团队 A 要求维持原时间"
                tx.version += 1
                tx.updated_at = now
                uow.rebalances.save(tx, expected_version=prev_ver)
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
        now = self._clock.now()
        with self._uow() as uow:
            tx = uow.rebalances.get(rebalance_id)
            if tx is None:
                raise NotFoundError("跨团腾挪事务不存在。")
            if principal.user_id != tx.user_id:
                raise ForbiddenScopeError("仅本人可撤回自己发起的顺延申请。")
            if tx.status != RebalanceStatus.AWAITING_TEAM_A:
                raise InvalidStateTransitionError("仅处于等待团队 A 审批状态的申请支持撤回。")

            prev_ver = tx.version
            uow.availability.delete_blocks_by_source("rebalance_hold", tx.rebalance_id)
            tx.status = RebalanceStatus.PENDING_USER
            tx.version += 1
            tx.updated_at = now
            uow.rebalances.save(tx, expected_version=prev_ver)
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
            source_text="跨团两阶段紧急协调确认排入。",
            version=1,
            created_at=now,
            updated_at=now,
        )
        uow.tasks.create_task(task_b)
        uow.availability.upsert_task_block(
            TimeBlock(
                block_id=f"blk_{task_b.task_id}",
                user_id=task_b.assignee_id,
                source_type="task",
                source_id=task_b.task_id,
                start_at=tx.team_b_start_at,
                end_at=tx.team_b_start_at + timedelta(minutes=tx.team_b_duration_minutes),
                rigidity=Rigidity.HARD_LOCK,
            )
        )
        return task_b
