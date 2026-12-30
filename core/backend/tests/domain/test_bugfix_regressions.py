"""Regression tests verifying backend privacy, FSM, time-block, DAG, and calendar fixes."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.app import create_app
from oncue.domain.errors import ForbiddenScopeError, HardLockConflictError, ValidationError
from oncue.domain.models import (
    DomainEvent,
    Principal,
    Rigidity,
    ScopeTier,
    TaskAction,
    TaskCard,
    TaskState,
    TimeMode,
    UserPreferences,
    WorkPreset,
)
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.time_resolver import suggest_free_slots
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    CalendarService,
    FactService,
    RebalanceService,
    ScheduleService,
    ScopeService,
    TaskService,
    WebhookService,
)
from oncue.infra.config import Settings
from oncue.infra.event_bus import HybridEventBus
from tests.conftest import FixedClock


def _setup_services(sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher):
    return (
        AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher),
        ScopeService(sqlite_uow_factory, fixed_clock, id_gen),
        TaskService(sqlite_uow_factory, fixed_clock, id_gen),
        FactService(sqlite_uow_factory, fixed_clock, id_gen),
        ScheduleService(sqlite_uow_factory, fixed_clock),
        RebalanceService(sqlite_uow_factory, fixed_clock, id_gen),
        WebhookService(sqlite_uow_factory, fixed_clock, id_gen, cipher),
        CalendarService(sqlite_uow_factory, fixed_clock, id_gen),
    )


def test_shared_link_requires_peer_scope_membership(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scope_svc, task_svc, fact_svc, sched_svc, _, _, _ = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u_a, _ = auth.register_user(username="owner_a", display_name="A", password="password123")
    u_b, _ = auth.register_user(username="peer_b", display_name="B", password="password123")
    u_outsider, _ = auth.register_user(username="outsider_c", display_name="C", password="password123")

    p_a = Principal("user", u_a.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b.user_id, None, ALL_USER_PERMISSIONS)
    p_out = Principal("user", u_outsider.user_id, None, ALL_USER_PERMISSIONS)

    s_a = scope_svc.create_scope(p_a, name="Scope A", scope_id="scope_a")
    s_b = scope_svc.create_scope(p_a, name="Scope B", scope_id="scope_b")
    _, inv_b = scope_svc.create_invite(p_a, s_b.scope_id)
    scope_svc.accept_invite(p_b, inv_b)
    scope_svc.set_scope_link(p_a, source_scope_id=s_a.scope_id, target_scope_id=s_b.scope_id, tier=ScopeTier.SHARED)

    t_a, _ = task_svc.create_task(p_a, s_a.scope_id, title="秘密计划", assignee_id=u_a.user_id)
    fact_svc.create_fact(p_a, s_a.scope_id, label="场地", definition="内部场地", value="3F")

    # Member of SHARED peer scope CAN read Scope A
    assert len(sched_svc.get_scope_schedule(p_b, s_a.scope_id)) == 1
    assert len(fact_svc.list_facts(p_b, s_a.scope_id)) == 1
    assert task_svc.get_task(p_b, t_a.task_id).title == "秘密计划"

    # Unrelated user C (not in Scope A or Scope B) MUST be blocked!
    with pytest.raises(ForbiddenScopeError):
        sched_svc.get_scope_schedule(p_out, s_a.scope_id)
    with pytest.raises(ForbiddenScopeError):
        scope_svc.list_members(p_out, s_a.scope_id)
    with pytest.raises(ForbiddenScopeError):
        fact_svc.list_facts(p_out, s_a.scope_id)
    with pytest.raises(ForbiddenScopeError):
        task_svc.get_task(p_out, t_a.task_id)


def test_accept_auth_phantom_blocks_conflict_recovery_relay_acks_and_inbox_routing(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scope_svc, task_svc, fact_svc, sched_svc, _, _, _ = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u_lead, _ = auth.register_user(username="lead", display_name="林希", password="password123")
    u_zhou, _ = auth.register_user(username="zhouyue", display_name="周越", password="password123")
    u_other, _ = auth.register_user(username="chenmo", display_name="陈默", password="password123")

    p_lead = Principal("user", u_lead.user_id, None, ALL_USER_PERMISSIONS)
    p_zhou = Principal("user", u_zhou.user_id, None, ALL_USER_PERMISSIONS)
    p_other = Principal("user", u_other.user_id, None, ALL_USER_PERMISSIONS)

    s = scope_svc.create_scope(p_lead, name="Core", scope_id="core")
    _, inv_z = scope_svc.create_invite(p_lead, s.scope_id)
    _, inv_o = scope_svc.create_invite(p_lead, s.scope_id)
    scope_svc.accept_invite(p_zhou, inv_z)
    scope_svc.accept_invite(p_other, inv_o)
    shadow_m = scope_svc.add_shadow_member(p_lead, s.scope_id, display_name="阿杰")

    fact, _ = fact_svc.create_fact(p_lead, s.scope_id, label="主会场", definition="3楼路演厅", value="3F")

    slot = fixed_clock.now() + timedelta(hours=2)
    t1, _ = task_svc.create_task(
        p_lead,
        s.scope_id,
        title="联调支付",
        assignee_id=u_zhou.user_id,
        due_at=slot,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
        fact_refs=[fact.fact_id],
    )
    # Creator or unrelated teammate cannot hijack ACCEPT
    with pytest.raises(ForbiddenScopeError):
        task_svc.perform_action(p_lead, t1.task_id, TaskAction.ACCEPT)
    with pytest.raises(ForbiddenScopeError):
        task_svc.perform_action(p_other, t1.task_id, TaskAction.ACCEPT)

    # Assignee accepts -> READY + TimeBlock created
    t1, _, _ = task_svc.perform_action(p_zhou, t1.task_id, TaskAction.ACCEPT)
    assert t1.state == TaskState.READY
    with sqlite_uow_factory() as uow:
        assert len(uow.availability.list_blocks_for_user(u_zhou.user_id)) == 1

    # Handoff to other active user: goes to recipient's inbox only, and clears old assignee's time block
    t1, _, _ = task_svc.perform_action(p_zhou, t1.task_id, TaskAction.HANDOFF, {"to_user_id": u_other.user_id})
    assert t1.state == TaskState.PENDING_CONFIRM
    assert t1.pending_handoff_to == u_other.user_id

    inbox_zhou = sched_svc.get_my_inbox(p_zhou)
    inbox_other = sched_svc.get_my_inbox(p_other)
    assert all(x.task_id != t1.task_id for x in inbox_zhou["pending_confirm"])
    assert any(x.task_id == t1.task_id for x in inbox_other["pending_confirm"])

    # Old assignee & sender cannot ACCEPT their own handoff
    with pytest.raises(ForbiddenScopeError):
        task_svc.perform_action(p_zhou, t1.task_id, TaskAction.ACCEPT)

    with sqlite_uow_factory() as uow:
        assert len(uow.availability.list_blocks_for_user(u_zhou.user_id)) == 0

    # Target user accepts handoff -> TimeBlock moves to target
    t1, _, _ = task_svc.perform_action(p_other, t1.task_id, TaskAction.ACCEPT)
    assert t1.assignee_id == u_other.user_id
    with sqlite_uow_factory() as uow:
        assert len(uow.availability.list_blocks_for_user(u_other.user_id)) == 1

    # Handoff to SHADOW member updates global_time_blocks user_id immediately
    t1, _, _ = task_svc.perform_action(p_other, t1.task_id, TaskAction.HANDOFF, {"to_user_id": shadow_m.user_id})
    with sqlite_uow_factory() as uow:
        assert len(uow.availability.list_blocks_for_user(u_other.user_id)) == 0
        assert len(uow.availability.list_blocks_for_user(shadow_m.user_id)) == 1

    # CANCEL from READY -> CANCELLED_NOTICE removes global_time_block immediately
    t1, _, _ = task_svc.perform_action(p_lead, t1.task_id, TaskAction.CANCEL)
    assert t1.state == TaskState.CANCELLED_NOTICE
    with sqlite_uow_factory() as uow:
        assert len(uow.availability.list_blocks_for_user(shadow_m.user_id)) == 0

    # Rescheduling a CONFLICT task recovers back to READY
    t2, _ = task_svc.create_task(
        p_zhou,
        u_zhou.personal_scope_id,
        title="私人冲突处理",
        due_at=slot + timedelta(hours=3),
        time_mode=TimeMode.EXACT,
    )
    t2, _, _ = task_svc.perform_action(p_zhou, t2.task_id, TaskAction.REQUEST_RESCHEDULE, {"reason": "调时间"})
    assert t2.state == TaskState.CONFLICT
    t2, _ = task_svc.update_task(p_zhou, t2.task_id, due_at=slot + timedelta(hours=5))
    assert t2.state == TaskState.READY

    # COMPLETE_AND_RELAY validates duration and copies fact_ack_versions cleanly
    t3, _ = task_svc.create_task(
        p_lead,
        s.scope_id,
        title="第一棒",
        assignee_id=u_lead.user_id,
        fact_refs=[fact.fact_id],
    )
    with pytest.raises(ValidationError):
        task_svc.perform_action(
            p_lead,
            t3.task_id,
            TaskAction.COMPLETE_AND_RELAY,
            {"next_assignee_id": u_zhou.user_id, "next_title": "第二棒", "next_duration_minutes": 9999},
        )
    _, _, extra = task_svc.perform_action(
        p_lead,
        t3.task_id,
        TaskAction.COMPLETE_AND_RELAY,
        {"next_assignee_id": u_zhou.user_id, "next_title": "第二棒", "next_duration_minutes": 45},
    )
    relay_task = task_svc.get_task(p_zhou, extra["relay_task_id"])
    assert relay_task.fact_ack_versions[fact.fact_id] == fact.semantic_version

    # Cmd+K search matches @username and includes username field
    res = sched_svc.search(p_lead, "@zhouyue")
    assert any(m["user_id"] == u_zhou.user_id and m.get("username") == "zhouyue" for m in res["members"])


def test_rebalance_blocks_personal_scope_overlap_and_webhook_enforces_scope_isolation(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scope_svc, task_svc, _, _, reb_svc, wh_svc, _ = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u_wang, _ = auth.register_user(username="linxi", display_name="林希", password="password123")
    u_b, _ = auth.register_user(username="blead", display_name="老周", password="password123")
    u_outsider, _ = auth.register_user(username="out2", display_name="路人", password="password123")

    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b.user_id, None, ALL_USER_PERMISSIONS)
    p_out = Principal("user", u_outsider.user_id, None, ALL_USER_PERMISSIONS)

    s_b = scope_svc.create_scope(p_b, name="Team B", scope_id="team_b")
    _, inv_b = scope_svc.create_invite(p_b, s_b.scope_id)
    scope_svc.accept_invite(p_wang, inv_b)

    slot = fixed_clock.now() + timedelta(hours=4)
    # Personal NEGOTIABLE task overlaps Team B's request -> MUST raise HardLockConflictError
    task_svc.create_task(
        p_wang,
        u_wang.personal_scope_id,
        title="个人私密安排",
        due_at=slot,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.NEGOTIABLE,
    )
    with pytest.raises(HardLockConflictError):
        reb_svc.initiate_rebalance(
            p_b,
            target_user_id=u_wang.user_id,
            team_b_scope_id=s_b.scope_id,
            team_b_title="紧急插单",
            team_b_start_at=slot,
            team_b_duration_minutes=60,
        )

    # Global (scope_id=None) webhook owned by non-admin outsider MUST NOT receive Team B events
    sub, _ = wh_svc.create_subscription(p_out, url="https://example.com/hook", events=["*"], scope_id=None)
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ev = DomainEvent(
        event_id=1,
        event_uid="evt_test_1",
        event_type="task.created",
        schema_version="1.0",
        occurred_at=fixed_clock.now(),
        scope_id=s_b.scope_id,
        actor_id=u_b.user_id,
        target_user_ids=(u_wang.user_id,),
        payload={"task_id": "t_secret"},
    )
    bus._enqueue_webhook_deliveries([ev])
    with sqlite_uow_factory() as uow:
        assert uow.webhooks.list_deliveries(sub.webhook_id) == []


def test_time_resolver_rounding_24h_ics_utc_and_diamond_dag_ripple(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    tz = ZoneInfo("Asia/Shanghai")
    prefs = UserPreferences(
        user_id="u_1",
        work_preset=WorkPreset.CUSTOM,
        work_start_min=9 * 60,
        work_end_min=24 * 60,
        timezone="Asia/Shanghai",
    )
    # 10:00:15 MUST round forward to 10:30:00 (never backward to 10:00:00)
    search_from = datetime(2026, 12, 3, 10, 0, 15, tzinfo=tz)
    slots = suggest_free_slots(
        search_from=search_from,
        duration_minutes=60,
        blocks=[],
        prefs=prefs,
        scope=None,
        max_suggestions=1,
    )
    assert len(slots) == 1
    assert slots[0].start_at >= search_from
    assert slots[0].start_at == datetime(2026, 12, 3, 10, 30, 0, tzinfo=tz)

    # Diamond DAG: A -> D and A -> B -> D (insert D before B to test dict-order independence)
    base = datetime(2026, 12, 3, 10, 0, 0, tzinfo=tz)
    t_a = TaskCard("t_a", "s1", "u1", "u1", TaskState.READY, "Root A", due_at=base, duration_minutes=60)
    t_d = TaskCard(
        "t_d",
        "s1",
        "u1",
        "u1",
        TaskState.WAITING,
        "Leaf D",
        due_at=base + timedelta(hours=3),
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        depends_on=["t_a", "t_b"],
    )
    t_b = TaskCard(
        "t_b",
        "s1",
        "u1",
        "u1",
        TaskState.WAITING,
        "Mid B",
        due_at=base + timedelta(hours=1),
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        depends_on=["t_a"],
    )
    impact = simulate_ripple(
        root_task=t_a,
        proposed_due_at=base + timedelta(hours=2),  # ends 13:00 -> shifts B to 13:00-14:00 -> shifts D to 14:00!
        proposed_duration_minutes=60,
        tasks_by_id={"t_a": t_a, "t_d": t_d, "t_b": t_b},
        assignee_blocks=[],
    )
    d_item = next(item for item in impact.downstream_impacts if item.task_id == "t_d")
    assert d_item.requires_shift is True
    assert d_item.projected_due_at == base + timedelta(hours=4)  # 14:00, after shifted B ends

    # ICS feed uses UTC (Asia/Shanghai 10:00 -> 02:00Z) and escapes commas/semicolons
    auth, _, task_svc, _, _, _, _, cal_svc = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u, _ = auth.register_user(username="icsuser", display_name="ICS", password="password123")
    p = Principal("user", u.user_id, None, ALL_USER_PERMISSIONS)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    sc = scope_svc.create_scope(p, name="Team", scope_id="team_ics")
    t_ics, _ = task_svc.create_task(
        p,
        sc.scope_id,
        title="评审,方案;定稿",
        assignee_id=u.user_id,
        due_at=base,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
    )
    assert t_ics.due_at is not None
    expected_dtstart = t_ics.due_at.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    ics_text = cal_svc.render_ics_feed(p)
    assert f"DTSTART:{expected_dtstart}" in ics_text
    assert r"SUMMARY:评审\,方案\;定稿" in ics_text


@pytest.mark.asyncio
async def test_api_rebalance_initiate_strips_team_a_details_for_team_b_creator(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "rb_priv_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r1 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "alice_a",
                    "email": "alice_a@example.com",
                    "display_name": "Alice",
                    "password": "password123",
                    "confirm_password": "password123",
                },
            )
            r2 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "bob_med",
                    "email": "bob@example.com",
                    "display_name": "Bob",
                    "password": "password123",
                    "confirm_password": "password123",
                },
            )
            r3 = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "carol_b",
                    "email": "carol@example.com",
                    "display_name": "Carol",
                    "password": "password123",
                    "confirm_password": "password123",
                },
            )
            hdr_a = {"Authorization": f"Bearer {r1.json()['session_token']}"}
            hdr_b = {"Authorization": f"Bearer {r2.json()['session_token']}"}
            hdr_c = {"Authorization": f"Bearer {r3.json()['session_token']}"}
            bob_id = r2.json()["user"]["user_id"]
            await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=hdr_b)

            sc_a = (
                await client.post("/api/v1/scopes", json={"name": "机密部门A", "scope_id": "sec_a"}, headers=hdr_a)
            ).json()["scope"]["scope_id"]
            sc_b = (
                await client.post("/api/v1/scopes", json={"name": "项目组B", "scope_id": "proj_b"}, headers=hdr_c)
            ).json()["scope"]["scope_id"]

            m1 = await client.post(
                f"/api/v1/scopes/{sc_a}/members/add-user",
                json={"target_username": "bob_med"},
                headers=hdr_a,
            )
            assert m1.status_code == 200
            m2 = await client.post(
                f"/api/v1/scopes/{sc_b}/members/add-user",
                json={"target_username": "bob_med"},
                headers=hdr_c,
            )
            assert m2.status_code == 200

            slot = (datetime.now(UTC) + timedelta(days=1)).replace(hour=6, minute=0, second=0, microsecond=0)
            t_a_resp = await client.post(
                f"/api/v1/scopes/{sc_a}/tasks",
                json={
                    "title": "绝密A团队研发评审",
                    "assignee_id": bob_id,
                    "due_at": slot.isoformat(),
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                    "rigidity": "NEGOTIABLE",
                },
                headers=hdr_a,
            )
            assert t_a_resp.status_code == 201
            t_a_id = t_a_resp.json()["task"]["task_id"]
            acc_resp = await client.post(f"/api/v1/tasks/{t_a_id}/actions", json={"action": "accept"}, headers=hdr_b)
            assert acc_resp.status_code == 200

            rb_resp = await client.post(
                "/api/v1/me/rebalance",
                json={
                    "target_user_id": bob_id,
                    "team_b_scope_id": sc_b,
                    "team_b_title": "B组突发故障处理",
                    "team_b_start_at": slot.isoformat(),
                    "team_b_duration_minutes": 60,
                },
                headers=hdr_c,
            )
            assert rb_resp.status_code == 201
            rb = rb_resp.json()["rebalance"]
            assert rb["viewer_role"] == "team_b_initiator"
            assert "team_a_task_title" not in rb
            assert "team_a_task_id" not in rb
            assert "team_a_scope_id" not in rb
            assert "绝密" not in rb_resp.text


def test_update_task_due_at_and_assignee_checks_new_assignee_hard_lock(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """Simultaneous due_at + assignee_id update must check the NEW assignee's hard-lock schedule."""
    auth, scope_svc, task_svc, _, _, _, _, _ = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    alice_user, _ = auth.register_user(username="alice_lock", display_name="Alice", password="password123")
    bob_user, _ = auth.register_user(username="bob_lock", display_name="Bob", password="password123")
    alice_p = Principal("user", alice_user.user_id, None, ALL_USER_PERMISSIONS)
    bob_p = Principal("user", bob_user.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(alice_p, name="排期冲突组")
    bob_prefs = auth.get_user_and_prefs(bob_user.user_id)[1]
    auth.update_preferences(bob_user.user_id, direct_add_policy="anyone")
    del bob_prefs
    scope_svc.add_registered_member(alice_p, scope.scope_id, target_username="bob_lock")

    slot_locked = fixed_clock.now() + timedelta(days=1, hours=2)
    slot_free = fixed_clock.now() + timedelta(days=2, hours=2)
    bob_task, _ = task_svc.create_task(
        bob_p,
        scope.scope_id,
        title="Bob 硬锁定评审",
        assignee_id=bob_user.user_id,
        due_at=slot_locked,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
    )
    assert bob_task.state == TaskState.READY

    alice_task, _ = task_svc.create_task(
        alice_p,
        scope.scope_id,
        title="待转派任务",
        assignee_id=alice_user.user_id,
        due_at=slot_free,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
    )
    with pytest.raises(HardLockConflictError):
        task_svc.update_task(
            alice_p,
            alice_task.task_id,
            due_at=slot_locked,
            assignee_id=bob_user.user_id,
        )


def test_commit_drafts_in_order_preserves_source_spans_and_breaks_cycles(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """commit_drafts_in_order preserves matched source_spans offsets and does not drop cyclic drafts."""
    from oncue.orchestrator.common import commit_drafts_in_order

    auth, scope_svc, task_svc, _, _, _, _, _ = _setup_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    alice_user, _ = auth.register_user(username="alice_span", display_name="Alice", password="password123")
    alice_p = Principal("user", alice_user.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(alice_p, name="纪要提交组")

    raw_text = "开场同步之后，请尽快完成方案终审并发布版本。"
    excerpt = "完成方案终审"
    start_idx = raw_text.index(excerpt)
    end_idx = start_idx + len(excerpt)
    drafts = [
        {
            "draft_id": "d_cyc_a",
            "title": "草稿A",
            "depends_on_draft_ids": ["d_cyc_b"],
            "source_span_id": "sp_a",
            "source_excerpt": excerpt,
        },
        {
            "draft_id": "d_cyc_b",
            "title": "草稿B",
            "depends_on_draft_ids": ["d_cyc_a"],
        },
    ]
    source_spans = [
        {
            "span_id": "sp_a",
            "draft_id": "d_cyc_a",
            "start_char": start_idx,
            "end_char": end_idx,
            "excerpt": excerpt,
        }
    ]
    committed_ids, _ = commit_drafts_in_order(
        task_service=task_svc,
        principal=alice_p,
        scope_id=scope.scope_id,
        drafts=drafts,
        default_tz=ZoneInfo("Asia/Shanghai"),
        fallback_source_text=raw_text,
        id_gen=id_gen,
        source_spans=source_spans,
        include_source_spans=True,
        include_task_deps=True,
    )
    assert len(committed_ids) == 2
    saved_a = task_svc.get_task(alice_p, committed_ids[0])
    assert len(saved_a.source_spans) == 1
    assert saved_a.source_spans[0].start_char == start_idx
    assert saved_a.source_spans[0].end_char == end_idx
    assert saved_a.source_spans[0].excerpt == excerpt
