"""Regression tests for shadow claim owner preservation, stale reminder cancellation,
reconcile staleness downgrade, unified notification IDs, substantive edits, and due-soon scope.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from oncue.api.deps import AppContainer
from oncue.domain.models import (
    DraftTaskProposal,
    MemberStatus,
    PendingNotification,
    PerspectiveMeta,
    Principal,
    Rigidity,
    TaskCard,
    TaskState,
    TimeAnchor,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.services.auth_service import ALL_USER_PERMISSIONS, AuthService
from oncue.domain.services.notification_service import NotificationService
from oncue.domain.services.scope_service import ScopeService
from oncue.domain.services.task_service import TaskService
from oncue.infra.config import Settings, SortableIdGenerator
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.worker import BackgroundDispatcher

from tests.conftest import FixedClock


def _proposal(
    draft_id: str,
    title: str,
    *,
    time_mode: TimeMode,
    exact_datetime: datetime | None = None,
    anchor_date: str | None = None,
    anchor: TimeAnchor | None = None,
    flex_window_end: str | None = None,
) -> DraftTaskProposal:
    return DraftTaskProposal(
        draft_id=draft_id,
        title=title,
        checklist=[],
        deliverable=None,
        assignee_id="u1",
        time_mode=time_mode,
        exact_datetime=exact_datetime,
        anchor_date=anchor_date,
        anchor=anchor,
        duration_minutes=60,
        flex_window_end=flex_window_end,
    )


def test_existing_sole_owner_claiming_shadow_invite_preserves_owner_role(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    owner, _ = auth.register_user(username="owner1", display_name="Sole Owner", password="password123")
    p_owner = Principal("user", owner.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_owner, name="Core Team")
    shadow = scope_svc.add_shadow_member(
        p_owner, scope.scope_id, display_name="Ghost Seat", unique_aliases=["ghost"]
    )
    t_shadow, _ = task_svc.create_task(
        p_owner, scope.scope_id, title="Shadow Task", assignee_id=shadow.user_id
    )
    _, raw_code = scope_svc.create_invite(p_owner, scope.scope_id, shadow_user_id=shadow.user_id)

    res, events = scope_svc.accept_invite(p_owner, raw_code)
    assert res["reclaimed_tasks"] == 1
    assert [e.event_type for e in events] == ["member.shadow_promoted", "invite.updated"]

    with sqlite_uow_factory() as uow:
        members = uow.scopes.list_members(scope.scope_id)
        owner_mem = next(m for m in members if m.user_id == owner.user_id)
        assert owner_mem.role == "OWNER"
        assert owner_mem.status == MemberStatus.ACTIVE
        assert owner_mem.display_name == "Sole Owner"
        assert sum(1 for m in members if m.role == "OWNER" and m.status == MemberStatus.ACTIVE) == 1
        assert all(m.user_id != shadow.user_id for m in members)

    reclaimed = task_svc.get_task(p_owner, t_shadow.task_id)
    assert reclaimed.assignee_id == owner.user_id


@pytest.mark.asyncio
async def test_stale_reminders_cancelled_on_handoff_relay_and_worker_revalidation(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("Asia/Shanghai")
    fixed_clock._current = datetime(2026, 12, 27, 22, 30, 0, tzinfo=tz)
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    alice, _ = auth.register_user(username="alice", display_name="Alice", password="password123")
    bob, _ = auth.register_user(username="bob", display_name="Bob", password="password123")
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)
    p_bob = Principal("user", bob.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_alice, name="Ops")
    _, inv_code = scope_svc.create_invite(p_alice, scope.scope_id)
    scope_svc.accept_invite(p_bob, inv_code)

    due_morning = datetime(2026, 12, 28, 9, 45, 0, tzinfo=tz)
    t_handoff, _ = task_svc.create_task(
        p_alice,
        scope.scope_id,
        title="Handoff Task",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=due_morning,
    )
    t_relay, _ = task_svc.create_task(
        p_alice,
        scope.scope_id,
        title="Relay Task",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=due_morning,
    )
    t_stale_worker, _ = task_svc.create_task(
        p_alice,
        scope.scope_id,
        title="Stale Worker Task",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=due_morning,
    )

    with sqlite_uow_factory() as uow:
        for tid, nid in (
            (t_handoff.task_id, "ntf_ho"),
            (t_relay.task_id, "ntf_rl"),
            (t_stale_worker.task_id, "ntf_sw"),
        ):
            uow.notifications.enqueue(
                PendingNotification(
                    notif_id=nid,
                    user_id=alice.user_id,
                    task_id=tid,
                    trigger_kind="DUE_SOON",
                    title="Due soon",
                    body="Reminder body",
                    scheduled_after=datetime(2026, 12, 28, 9, 0, 0, tzinfo=tz),
                    created_at=fixed_clock.now(),
                )
            )
        uow.commit()

    task_svc.perform_action(
        p_alice, t_handoff.task_id, action="handoff", payload={"to_user_id": bob.user_id}
    )
    task_svc.perform_action(p_bob, t_handoff.task_id, action="accept", payload={})

    task_svc.perform_action(
        p_alice,
        t_relay.task_id,
        action="complete_and_relay",
        payload={"next_assignee_id": bob.user_id, "next_title": "Next Step"},
    )

    with sqlite_uow_factory() as uow:
        task_row = uow.tasks.get_task(t_stale_worker.task_id)
        assert task_row is not None
        prev_v = task_row.version
        task_row.assignee_id = bob.user_id
        task_row.version = prev_v + 1
        uow.tasks.update_task(task_row, expected_version=prev_v)
        uow.commit()

    fixed_clock._current = datetime(2026, 12, 28, 9, 1, 0, tzinfo=tz)
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )
    await dispatcher.run_once(scan_due_soon=False)

    with sqlite_uow_factory() as uow:
        notifs_a, _ = uow.notifications.list_user_notifications(alice.user_id)
        assert [n for n in notifs_a if n.kind == "DUE_SOON"] == []
        dispatched_events = [
            e for e in uow.events.list_events_after(0) if e.event_type == "notification.dispatched"
        ]
        assert dispatched_events == []
        assert not uow.notifications.has_recent_notification(
            t_handoff.task_id, "DUE_SOON", since=datetime(2026, 12, 27, 0, 0, 0, tzinfo=tz)
        )
        assert not uow.notifications.has_recent_notification(
            t_relay.task_id, "DUE_SOON", since=datetime(2026, 12, 27, 0, 0, 0, tzinfo=tz)
        )
        assert not uow.notifications.has_recent_notification(
            t_stale_worker.task_id, "DUE_SOON", since=datetime(2026, 12, 27, 0, 0, 0, tzinfo=tz)
        )


def test_reconcile_downgrades_stale_and_invalid_flexible_and_anchor_dates() -> None:
    tz = ZoneInfo("Asia/Shanghai")
    now = datetime(2026, 12, 27, 12, 0, 0, tzinfo=tz)
    persp = PerspectiveMeta(speaker_id="u1", addressee_id="System", input_mode="direct")
    prefs = {"u1": UserPreferences(user_id="u1", timezone="Asia/Shanghai")}
    proposals = [
        _proposal("d_stale_flex", "Stale Flex", time_mode=TimeMode.FLEXIBLE, flex_window_end="2021-05-11"),
        _proposal("d_stale_tbd", "Stale TBD", time_mode=TimeMode.TBD, flex_window_end="2021-05-11"),
        _proposal("d_bad_flex", "Bad Flex", time_mode=TimeMode.FLEXIBLE, flex_window_end="not-a-date"),
        _proposal(
            "d_stale_anchor",
            "Stale Anchor",
            time_mode=TimeMode.EXACT,
            anchor_date="2021-05-11",
            anchor=TimeAnchor.WORK_END,
        ),
        _proposal("d_undated_flex", "Undated Flex", time_mode=TimeMode.FLEXIBLE, flex_window_end=None),
        _proposal("d_valid_flex", "Valid Flex", time_mode=TimeMode.TBD, flex_window_end="2026-12-31"),
    ]
    out = {
        d.draft_id: d
        for d in reconcile_draft_proposals(
            proposals=proposals,
            raw_text="tasks",
            perspective=persp,
            scope=None,
            scope_members=[],
            prefs_by_user=prefs,
            is_personal_scope=True,
            valid_fact_ids=set(),
            now=now,
        )
    }
    assert out["d_stale_flex"].time_mode == TimeMode.TBD
    assert out["d_stale_flex"].flex_window_end is None
    assert out["d_stale_tbd"].time_mode == TimeMode.TBD
    assert out["d_stale_tbd"].flex_window_end is None
    assert out["d_bad_flex"].time_mode == TimeMode.TBD
    assert out["d_bad_flex"].flex_window_end is None
    assert out["d_stale_anchor"].time_mode == TimeMode.TBD
    assert out["d_stale_anchor"].exact_datetime is None
    assert out["d_undated_flex"].time_mode == TimeMode.FLEXIBLE
    assert out["d_valid_flex"].time_mode == TimeMode.FLEXIBLE
    assert out["d_valid_flex"].flex_window_end == "2026-12-31"


@pytest.mark.asyncio
async def test_unified_notification_ids_and_due_soon_reminder_scope(tmp_path: Path) -> None:
    from oncue.api.app import create_app

    tz = ZoneInfo("Asia/Shanghai")
    fixed_clock = FixedClock(datetime(2026, 12, 27, 13, 0, 0, tzinfo=tz))
    settings = Settings(data_dir=tmp_path / "notif_ids_data")
    app = create_app(settings)

    async with app.router.lifespan_context(app):
        container: AppContainer = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "username": "adminu",
                    "display_name": "AdminU",
                    "password": "password123",
                    "confirm_password": "password123",
                    "email": "adminu@example.com",
                },
            )
            assert reg.status_code == 200
            tok = reg.json()["session_token"]
            uid = reg.json()["user"]["user_id"]
            hdr = {"Authorization": f"Bearer {tok}"}

            with container.uow_factory() as uow:
                admin_user = uow.users.get_by_id(uid)
                assert admin_user is not None
                admin_user.is_instance_admin = True
                uow.users.save(admin_user)
                uow.commit()

            p_admin = Principal("user", uid, None, ALL_USER_PERMISSIONS, is_instance_admin=True)
            scope = container.scope_service.create_scope(p_admin, name="RemindTeam")
            shadow = container.scope_service.add_shadow_member(
                p_admin, scope.scope_id, display_name="Ghost"
            )
            due_30m = fixed_clock.now() + timedelta(minutes=30)
            with container.uow_factory() as uow:
                for tid, st, mode, due_val, assignee in (
                    ("t_ready_exact", TaskState.READY, TimeMode.EXACT, due_30m, uid),
                    ("t_pc_exact", TaskState.PENDING_CONFIRM, TimeMode.EXACT, due_30m, uid),
                    ("t_wait_exact", TaskState.WAITING, TimeMode.EXACT, due_30m, uid),
                    ("t_conf_exact", TaskState.CONFLICT, TimeMode.EXACT, due_30m, uid),
                    ("t_done_exact", TaskState.DONE, TimeMode.EXACT, due_30m, uid),
                    ("t_canc_exact", TaskState.CANCELLED_NOTICE, TimeMode.EXACT, due_30m, uid),
                    ("t_ready_flex", TaskState.READY, TimeMode.FLEXIBLE, None, uid),
                    ("t_ready_tbd", TaskState.READY, TimeMode.TBD, None, uid),
                    ("t_shadow", TaskState.READY, TimeMode.EXACT, due_30m, shadow.user_id),
                ):
                    uow.tasks.create_task(
                        TaskCard(
                            task_id=tid,
                            scope_id=scope.scope_id,
                            creator_id=uid,
                            assignee_id=assignee,
                            state=st,
                            title=tid,
                            due_at=due_val,
                            duration_minutes=30,
                            time_mode=mode,
                            rigidity=Rigidity.NEGOTIABLE,
                            created_at=fixed_clock.now(),
                            updated_at=fixed_clock.now(),
                        )
                    )
                uow.commit()

            id_gen = SortableIdGenerator()
            bus = HybridEventBus(container.uow_factory, fixed_clock, id_gen)
            dispatcher = BackgroundDispatcher(
                uow_factory=container.uow_factory,
                clock=fixed_clock,
                id_gen=id_gen,
                cipher=container.cipher,
                event_bus=bus,
            )
            await dispatcher.run_once(scan_due_soon=True)

            notif_res = await client.get("/api/v1/me/notifications?unread_only=true", headers=hdr)
            assert notif_res.status_code == 200
            items = notif_res.json()["items"]
            api_ids_by_task = {it["detail"]["task_id"]: it["notif_id"] for it in items}
            assert set(api_ids_by_task.keys()) == {"t_ready_exact", "t_pc_exact"}

            with container.uow_factory() as uow:
                dispatched = [
                    e for e in uow.events.list_events_after(0) if e.event_type == "notification.dispatched"
                ]
            assert len(dispatched) == 2
            for ev in dispatched:
                tid = str(ev.payload["task_id"])
                assert ev.payload["notif_id"] == api_ids_by_task[tid]
                assert str(ev.payload["notif_id"]).startswith("unot_")
                assert str(ev.payload["pending_notif_id"]).startswith("ntf_")

            notif_svc = NotificationService(container.uow_factory, fixed_clock, id_gen)
            count, b_ev = notif_svc.broadcast_platform_notification(
                admin_user, title="Maintenance", body="Window tonight"
            )
            assert count == 1
            assert str(b_ev.payload["broadcast_id"]).startswith("bcast_")
            after_b = await client.get("/api/v1/me/notifications?unread_only=true", headers=hdr)
            b_item = next(it for it in after_b.json()["items"] if it["kind"] == "PLATFORM_NOTICE")
            assert b_item["detail"]["broadcast_id"] == b_ev.payload["broadcast_id"]


def test_substantive_edits_and_exemptions(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    lead, _ = auth.register_user(username="lead", display_name="Lead", password="password123")
    worker, _ = auth.register_user(username="worker", display_name="Worker", password="password123")
    p_lead = Principal("user", lead.user_id, None, ALL_USER_PERMISSIONS)
    p_worker = Principal("user", worker.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_lead, name="Build")
    _, inv = scope_svc.create_invite(p_lead, scope.scope_id)
    scope_svc.accept_invite(p_worker, inv)
    shadow = scope_svc.add_shadow_member(p_lead, scope.scope_id, display_name="GhostW")

    dep_task, _ = task_svc.create_task(p_lead, scope.scope_id, title="Prereq", assignee_id=lead.user_id)
    for field_name, kwargs in (
        ("title", {"title": "Renamed"}),
        ("checklist", {"checklist": ["step 1"]}),
        ("deliverable", {"deliverable": "PDF"}),
        ("due_at", {"due_at": fixed_clock.now() + timedelta(hours=3)}),
        ("depends_on", {"depends_on": [dep_task.task_id]}),
    ):
        t_card, _ = task_svc.create_task(
            p_lead, scope.scope_id, title=f"Orig {field_name}", assignee_id=worker.user_id
        )
        t_card, _, _ = task_svc.perform_action(p_worker, t_card.task_id, action="accept", payload={})
        assert t_card.state == TaskState.READY
        patched, _ = task_svc.update_task(p_lead, t_card.task_id, **kwargs)
        assert patched.state == TaskState.PENDING_CONFIRM
        assert any(d.field_name == field_name for d in patched.pending_diff)

    t_self, _ = task_svc.create_task(p_worker, scope.scope_id, title="Self", assignee_id=worker.user_id)
    assert t_self.state == TaskState.READY
    t_self, _ = task_svc.update_task(p_worker, t_self.task_id, title="Self Edited")
    assert t_self.state == TaskState.READY
    assert t_self.pending_diff == []

    t_pers, _ = task_svc.create_task(
        p_lead, f"personal/{lead.user_id}", title="Personal", assignee_id=lead.user_id
    )
    t_pers, _ = task_svc.update_task(p_lead, t_pers.task_id, title="Personal Edited")
    assert t_pers.state == TaskState.READY
    assert t_pers.pending_diff == []

    t_sh, _ = task_svc.create_task(p_lead, scope.scope_id, title="Ghost Task", assignee_id=shadow.user_id)
    assert t_sh.state == TaskState.READY
    t_sh, _ = task_svc.update_task(p_lead, t_sh.task_id, title="Ghost Edited")
    assert t_sh.state == TaskState.READY
    assert t_sh.pending_diff == []

    t_re, _ = task_svc.create_task(p_lead, scope.scope_id, title="ReassignMe", assignee_id=worker.user_id)
    t_re, _, _ = task_svc.perform_action(p_worker, t_re.task_id, action="accept", payload={})
    t_re, _ = task_svc.update_task(p_lead, t_re.task_id, title="Mine Now", assignee_id=lead.user_id)
    assert t_re.state == TaskState.READY
    assert t_re.pending_diff == []
