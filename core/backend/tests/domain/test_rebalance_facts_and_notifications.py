"""L1 domain tests: two-phase rebalance, shadow claim, fact sync vs semantic alert, quiet-hours/cooldown."""

from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from oncue.domain.models import (
    PendingNotification,
    Principal,
    RebalanceStatus,
    Rigidity,
    TaskState,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.notifications import build_notification_if_eligible, compute_delivery_time
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    FactService,
    RebalanceService,
    ScopeService,
    TaskService,
)
from tests.conftest import FixedClock


def test_two_phase_rebalance_reject_rollback_withdraw_and_approve(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_b_lead, _ = auth.register_user(username="blead", display_name="支付负责人", password="password123")

    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b_lead.user_id, None, ALL_USER_PERMISSIONS)

    s_a = scope_svc.create_scope(p_chen, name="开源沙龙", scope_id="scope_salon")
    s_b = scope_svc.create_scope(p_b, name="Project-X", scope_id="scope_projx")
    _, inv_a = scope_svc.create_invite(p_chen, s_a.scope_id)
    _, inv_b = scope_svc.create_invite(p_b, s_b.scope_id)
    scope_svc.accept_invite(p_wang, inv_a)
    scope_svc.accept_invite(p_wang, inv_b)

    slot_a = fixed_clock.now().replace(hour=14, minute=0, second=0, microsecond=0)
    t_a, _ = task_svc.create_task(
        p_chen,
        s_a.scope_id,
        title="去场地测投影仪",
        assignee_id=u_wang.user_id,
        due_at=slot_a,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.NEGOTIABLE,
    )
    t_a, _, _ = task_svc.perform_action(p_wang, t_a.task_id, "accept")  # type: ignore[arg-type]

    # Team B initiates emergency rebalance hitting Team A's NEGOTIABLE slot
    tx, init_events = reb_svc.initiate_rebalance(
        p_b,
        target_user_id=u_wang.user_id,
        team_b_scope_id=s_b.scope_id,
        team_b_title="紧急修复支付回调",
        team_b_start_at=slot_a,
        team_b_duration_minutes=60,
    )
    assert tx.status == RebalanceStatus.PENDING_USER
    assert init_events[0].event_type == "rebalance.requested"

    # Wang chooses defer -> AWAITING_TEAM_A, Team A event MUST NOT leak Team B name/title
    tx, def_events = reb_svc.decide(p_wang, tx.rebalance_id, decision="defer")
    assert tx.status == RebalanceStatus.AWAITING_TEAM_A
    sanitized_reason = def_events[0].payload["sanitized_reason"]
    assert "Project-X" not in sanitized_reason
    assert "支付" not in sanitized_reason

    # Wang can withdraw before Team A approves
    tx, _ = reb_svc.withdraw(p_wang, tx.rebalance_id)
    assert tx.status == RebalanceStatus.PENDING_USER

    # Defer again, then Team A rejects -> atomic rollback to PENDING_USER, Team A slot preserved
    tx, _ = reb_svc.decide(p_wang, tx.rebalance_id, decision="defer")
    tx, _ = reb_svc.team_a_respond(p_chen, tx.rebalance_id, decision="reject", reason="当天必须完成")
    assert tx.status == RebalanceStatus.PENDING_USER
    assert tx.attempt_count == 2
    assert task_svc.get_task(p_chen, t_a.task_id).due_at == slot_a

    # Defer again, Team A approves -> Team A moved, Team B task created READY + HARD_LOCK
    tx, _ = reb_svc.decide(p_wang, tx.rebalance_id, decision="defer")
    tx, _ = reb_svc.team_a_respond(p_chen, tx.rebalance_id, decision="approve")
    assert tx.status == RebalanceStatus.COMPLETED_DEFER
    assert task_svc.get_task(p_chen, t_a.task_id).due_at == tx.proposed_new_start_at
    with sqlite_uow_factory() as uow:
        b_tasks = uow.tasks.list_tasks_in_scope(s_b.scope_id)
        assert len(b_tasks) == 1
        assert b_tasks[0].state == TaskState.READY
        assert b_tasks[0].rigidity == Rigidity.HARD_LOCK


def test_shadow_atomic_claim_and_fact_sync_vs_semantic_alert(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_chen, name="Project-X", scope_id="scope_px")

    shadow = scope_svc.add_shadow_member(p_chen, scope.scope_id, display_name="阿杰")
    fact, _ = fact_svc.create_fact(
        p_chen,
        scope.scope_id,
        label="后端仓库",
        definition="主 API Git 仓库地址",
        value="https://git.local/v1",
    )
    t_shadow, _ = task_svc.create_task(
        p_chen,
        scope.scope_id,
        title="编写压测脚本",
        assignee_id=shadow.user_id,
        fact_refs=[fact.fact_id],
    )
    assert t_shadow.state == TaskState.READY  # SHADOW does not block on PENDING_CONFIRM

    # Value-only update -> semantic_version unchanged, zero LLM sync
    fact_v2, affected, _ = fact_svc.update_fact(
        p_chen, fact.fact_id, update_mode="value_only", value="https://git.local/v2"
    )
    assert fact_v2.version == 2
    assert fact_v2.semantic_version == 1
    assert affected == [t_shadow.task_id]

    # Semantic definition update -> bumps semantic_version, task needs ack
    fact_v3, affected2, _ = fact_svc.update_fact(
        p_chen,
        fact.fact_id,
        update_mode="semantic_definition",
        definition="主 API 与压测工具共用的 Git 仓库",
    )
    assert fact_v3.semantic_version == 2
    assert affected2 == [t_shadow.task_id]

    # Real user registers and accepts shadow-bound invite -> atomic claim!
    u_ajie, _ = auth.register_user(username="ajie", display_name="阿杰真身", password="password123")
    p_ajie = Principal("user", u_ajie.user_id, None, ALL_USER_PERMISSIONS)
    _, inv_code = scope_svc.create_invite(p_chen, scope.scope_id, shadow_user_id=shadow.user_id)
    claim_res, events = scope_svc.accept_invite(p_ajie, inv_code)
    assert claim_res["reclaimed_tasks"] == 1
    assert [event.event_type for event in events] == ["member.shadow_promoted", "invite.updated"]
    claimed_task = task_svc.get_task(p_ajie, t_shadow.task_id)
    assert claimed_task.assignee_id == u_ajie.user_id

    fact_svc.ack_semantic_change(p_ajie, t_shadow.task_id, fact.fact_id)
    acked_task = task_svc.get_task(p_ajie, t_shadow.task_id)
    assert acked_task.fact_ack_versions[fact.fact_id] == 2


def test_cooldown_and_quiet_hours_deferral(fixed_clock: FixedClock) -> None:
    from oncue.domain.models import TaskCard

    prefs = UserPreferences(
        user_id="u1",
        work_start_min=10 * 60,
        work_end_min=20 * 60,
        timezone="Asia/Shanghai",
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60,
        cooldown_minutes=240,
    )
    tz = ZoneInfo("Asia/Shanghai")
    night = datetime(2026, 12, 3, 23, 30, tzinfo=tz)
    wake = compute_delivery_time(now=night, prefs=prefs, scope=None, use_undo_grace=False)
    # Must defer to next morning WORK_START (10:00)
    assert wake == datetime(2026, 12, 4, 10, 0, tzinfo=tz)

    task = TaskCard(
        task_id="t1",
        scope_id="default",
        creator_id="u1",
        assignee_id="u1",
        state=TaskState.READY,
        title="核对发票",
        last_notified_at=night - timedelta(hours=2),
    )
    # Within 4h cooldown -> suppressed
    assert (
        build_notification_if_eligible(
            notif_id="n1",
            task=task,
            trigger_kind="DUE_SOON",
            title="t",
            body="b",
            now=night,
            prefs=prefs,
            scope=None,
        )
        is None
    )


@pytest.mark.asyncio
async def test_background_dispatcher_updates_last_notified_without_bumping_task_version(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    from oncue.infra.event_bus import HybridEventBus
    from oncue.infra.worker import BackgroundDispatcher

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    u1, _ = auth.register_user(username="lin", display_name="林希", password="password123")
    p1 = Principal("user", u1.user_id, None, ALL_USER_PERMISSIONS)

    created, _ = task_svc.create_task(
        p1,
        "default",
        title="汇报准备",
        assignee_id=u1.user_id,
        time_mode=TimeMode.EXACT,
        due_at=fixed_clock.now() + timedelta(minutes=30),
    )
    assert created.version == 1

    now = fixed_clock.now()
    with sqlite_uow_factory() as uow:
        uow.notifications.enqueue(
            PendingNotification(
                notif_id=id_gen.new_id("notif"),
                user_id=u1.user_id,
                task_id=created.task_id,
                trigger_kind="DUE_SOON",
                title="即将到期",
                body="汇报准备即将到期",
                scheduled_after=now - timedelta(seconds=10),
                created_at=now - timedelta(seconds=20),
            )
        )
        uow.commit()

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )
    await dispatcher.run_once()

    after = task_svc.get_task(p1, created.task_id)
    assert after.last_notified_at == now
    assert after.version == 1
