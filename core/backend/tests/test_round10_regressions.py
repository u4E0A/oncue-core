"""Regression tests for live reminder rescheduling when quiet-hours/work-window preferences change."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from oncue.domain.models import Principal, TimeMode
from oncue.domain.services.auth_service import ALL_USER_PERMISSIONS, AuthService
from oncue.domain.services.task_service import TaskService
from oncue.infra.config import SortableIdGenerator
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.worker import BackgroundDispatcher

from tests.conftest import FixedClock


@pytest.mark.asyncio
async def test_quiet_hours_extended_reschedules_pending_due_soon_reminder_and_dedups(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    alice, _ = auth.register_user(username="alice_dnd", display_name="Alice", password="password123")
    auth.update_preferences(
        alice.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60,
        due_soon_minutes=120,
    )
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Morning Deadline",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    # 08:00 UTC: scan enqueues DUE_SOON deferred to quiet end 09:00 UTC.
    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    # 08:57 UTC: extend quiet end to 09:30 UTC.
    fixed_clock._current = datetime(2026, 12, 28, 8, 57, 0, tzinfo=tz)
    auth.update_preferences(alice.user_id, quiet_end_min=9 * 60 + 30)

    # 09:00 UTC: MUST NOT dispatch.
    fixed_clock._current = datetime(2026, 12, 28, 9, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(alice.user_id)
        assert [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id] == []

    # 09:30 UTC: dispatches exactly once.
    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(alice.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1

    # Changing quiet hours after dispatch does NOT re-send.
    fixed_clock._current = datetime(2026, 12, 28, 9, 35, 0, tzinfo=tz)
    auth.update_preferences(alice.user_id, quiet_end_min=9 * 60 + 40)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(alice.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1


@pytest.mark.asyncio
async def test_worker_rechecks_out_of_band_preference_changes_and_cancels_past_due(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    bob, _ = auth.register_user(username="bob_dnd", display_name="Bob", password="password123")
    auth.update_preferences(
        bob.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60,
        due_soon_minutes=120,
    )
    p_bob = Principal("user", bob.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_bob,
        bob.personal_scope_id,
        title="Out-of-band Pref Task",
        assignee_id=bob.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    # Bypass AuthService.update_preferences: mutate preferences directly in DB to 09:30.
    with sqlite_uow_factory() as uow:
        prefs = uow.users.get_preferences(bob.user_id)
        assert prefs is not None
        prefs.quiet_end_min = 9 * 60 + 30
        uow.users.save_preferences(prefs)
        uow.commit()

    fixed_clock._current = datetime(2026, 12, 28, 9, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=False)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(bob.user_id)
        assert notifs == []
        pending = uow.notifications.list_pending_for_user(bob.user_id)
        assert len(pending) == 1
        assert pending[0].scheduled_after == datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)

    # Push quiet end past due_at (10:30 > 10:00): worker cancels reminder completely.
    with sqlite_uow_factory() as uow:
        prefs = uow.users.get_preferences(bob.user_id)
        assert prefs is not None
        prefs.quiet_end_min = 10 * 60 + 30
        uow.users.save_preferences(prefs)
        uow.commit()

    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=False)
    with sqlite_uow_factory() as uow:
        assert uow.notifications.list_pending_for_user(bob.user_id) == []
        notifs, _ = uow.notifications.list_user_notifications(bob.user_id)
        assert [n for n in notifs if n.action_target_id == task.task_id] == []


@pytest.mark.asyncio
async def test_quiet_hours_shortened_or_cleared_fires_immediately(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    carol, _ = auth.register_user(username="carol_dnd", display_name="Carol", password="password123")
    auth.update_preferences(
        carol.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60 + 30,
        due_soon_minutes=120,
    )
    p_carol = Principal("user", carol.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_carol,
        carol.personal_scope_id,
        title="Early Wake Task",
        assignee_id=carol.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    # Clear quiet hours at 08:57 UTC: reminder moves to 08:57 and dispatches on next tick.
    fixed_clock._current = datetime(2026, 12, 28, 8, 57, 0, tzinfo=tz)
    auth.update_preferences(carol.user_id, clear_quiet_hours=True)
    await dispatcher.run_once(scan_due_soon=False)

    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(carol.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1


@pytest.mark.asyncio
async def test_preference_change_does_not_duplicate_pending_due_soon_reminder(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    dana, _ = auth.register_user(username="dana_dedup", display_name="Dana", password="password123")
    auth.update_preferences(
        dana.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60,
        due_soon_minutes=120,
        cooldown_minutes=30,
    )
    p_dana = Principal("user", dana.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_dana,
        dana.personal_scope_id,
        title="No Duplicate Reminder",
        assignee_id=dana.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    # 08:00 UTC: scan enqueues DUE_SOON deferred to 09:00 UTC.
    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    # 08:57 UTC: extend quiet end to 09:30 and tighten lead time to 30 minutes.
    fixed_clock._current = datetime(2026, 12, 28, 8, 57, 0, tzinfo=tz)
    auth.update_preferences(
        dana.user_id,
        quiet_end_min=9 * 60 + 30,
        due_soon_minutes=30,
    )

    # 09:30 UTC: must dispatch EXACTLY 1 reminder (not 2!).
    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(dana.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1
        assert sent[0].detail.get("due_at") == "2026-12-28T10:00:00+00:00"

    # 09:35 UTC: even with cooldown=0, re-scanning for the same deadline must NOT send again.
    fixed_clock._current = datetime(2026, 12, 28, 9, 35, 0, tzinfo=tz)
    auth.update_preferences(dana.user_id, cooldown_minutes=0)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(dana.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1


@pytest.mark.asyncio
async def test_reschedule_before_and_after_dispatch_still_renotifies(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    erin, _ = auth.register_user(username="erin_resched", display_name="Erin", password="password123")
    auth.update_preferences(
        erin.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60,
        due_soon_minutes=120,
        cooldown_minutes=30,
    )
    p_erin = Principal("user", erin.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_erin,
        erin.personal_scope_id,
        title="Rescheduled Deadline",
        assignee_id=erin.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    # Case 1: reschedule BEFORE dispatch cancels old pending reminder and notifies for 10:30.
    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    fixed_clock._current = datetime(2026, 12, 28, 8, 30, 0, tzinfo=tz)
    task, _ = task_svc.update_task(
        p_erin,
        task.task_id,
        due_at=datetime(2026, 12, 28, 10, 30, 0, tzinfo=tz),
    )

    fixed_clock._current = datetime(2026, 12, 28, 9, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(erin.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1
        assert sent[0].detail.get("due_at") == "2026-12-28T10:30:00+00:00"

    # Case 2: reschedule AFTER dispatch to 11:00 -> after cooldown elapses, new deadline notifies again.
    fixed_clock._current = datetime(2026, 12, 28, 9, 5, 0, tzinfo=tz)
    task, _ = task_svc.update_task(
        p_erin,
        task.task_id,
        due_at=datetime(2026, 12, 28, 11, 0, 0, tzinfo=tz),
    )
    fixed_clock._current = datetime(2026, 12, 28, 9, 35, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(erin.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 2
        assert {n.detail.get("due_at") for n in sent} == {
            "2026-12-28T10:30:00+00:00",
            "2026-12-28T11:00:00+00:00",
        }


@pytest.mark.asyncio
async def test_deferred_due_soon_regenerates_title_body_and_locale_at_dispatch(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    frank, _ = auth.register_user(username="frank_copy", display_name="Frank", password="password123")
    auth.update_preferences(
        frank.user_id,
        locale="en",
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60 + 30,
        due_soon_minutes=120,
    )
    p_frank = Principal("user", frank.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_frank,
        frank.personal_scope_id,
        title="Original Title",
        assignee_id=frank.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    # 08:00 UTC: enqueued with English copy saying "about 2.0 hr" and deferred to 09:30.
    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)

    # Before dispatch: rename task and switch user locale to zh-CN.
    fixed_clock._current = datetime(2026, 12, 28, 8, 45, 0, tzinfo=tz)
    task_svc.update_task(p_frank, task.task_id, title="Updated Title")
    auth.update_preferences(frank.user_id, locale="zh-CN")

    # 09:30 UTC: dispatched copy must use updated title, actual 30 min remaining, and zh-CN locale.
    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=False)

    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(frank.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1
        assert sent[0].detail["remaining_minutes"] == 30
        assert sent[0].detail["due_at"] == "2026-12-28T10:00:00+00:00"
        assert sent[0].title == "即将开始：Updated Title"
        assert "30 分钟" in sent[0].body
        assert "2.0" not in sent[0].body

        events = [
            ev
            for ev in uow.events.list_events_after(0)
            if ev.event_type == "notification.dispatched" and ev.payload.get("task_id") == task.task_id
        ]
        assert len(events) == 1
        assert events[0].payload["title"] == sent[0].title
        assert events[0].payload["body"] == sent[0].body
        assert events[0].payload["due_at"] == "2026-12-28T10:00:00+00:00"


@pytest.mark.asyncio
async def test_deferred_due_soon_english_copy_uses_actual_remaining_minutes(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    grace, _ = auth.register_user(username="grace_copy_en", display_name="Grace", password="password123")
    auth.update_preferences(
        grace.user_id,
        locale="en",
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=9 * 60 + 30,
        due_soon_minutes=120,
    )
    p_grace = Principal("user", grace.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_grace,
        grace.personal_scope_id,
        title="Launch Check",
        assignee_id=grace.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=False)

    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(grace.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1
        assert sent[0].title == "Starting soon: Launch Check"
        assert "30 min" in sent[0].body
        assert "2.0" not in sent[0].body


@pytest.mark.asyncio
async def test_changing_due_soon_minutes_after_dispatch_does_not_duplicate(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("UTC")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    henry, _ = auth.register_user(username="henry_once", display_name="Henry", password="password123")
    auth.update_preferences(
        henry.user_id,
        timezone="UTC",
        work_start_min=8 * 60,
        work_end_min=18 * 60,
        clear_quiet_hours=True,
        due_soon_minutes=120,
        cooldown_minutes=30,
    )
    p_henry = Principal("user", henry.user_id, None, ALL_USER_PERMISSIONS)
    task, _ = task_svc.create_task(
        p_henry,
        henry.personal_scope_id,
        title="Once Per Deadline",
        assignee_id=henry.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 10, 0, 0, tzinfo=tz),
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    dispatcher = BackgroundDispatcher(
        uow_factory=sqlite_uow_factory,
        clock=fixed_clock,
        id_gen=id_gen,
        cipher=cipher,
        event_bus=bus,
    )

    # 08:00 UTC: dispatches once for 10:00 deadline.
    fixed_clock._current = datetime(2026, 12, 28, 8, 0, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(henry.user_id)
        assert len([n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]) == 1

    # 08:57 UTC: tighten due_soon_minutes from 120 -> 30.
    fixed_clock._current = datetime(2026, 12, 28, 8, 57, 0, tzinfo=tz)
    auth.update_preferences(henry.user_id, due_soon_minutes=30)

    # 09:30 UTC: must NOT send a second reminder for the same 10:00 deadline.
    fixed_clock._current = datetime(2026, 12, 28, 9, 30, 0, tzinfo=tz)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(henry.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1

    # Changing due_soon_minutes to 60 and cooldown_minutes to 0 still must NOT send again.
    auth.update_preferences(henry.user_id, due_soon_minutes=60, cooldown_minutes=0)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(henry.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 1

    # Rescheduling to 11:00 UTC allows a fresh reminder for the new deadline.
    fixed_clock._current = datetime(2026, 12, 28, 9, 35, 0, tzinfo=tz)
    task_svc.update_task(p_henry, task.task_id, due_at=datetime(2026, 12, 28, 11, 0, 0, tzinfo=tz))
    auth.update_preferences(henry.user_id, due_soon_minutes=120)
    await dispatcher.run_once(scan_due_soon=True)
    with sqlite_uow_factory() as uow:
        notifs, _ = uow.notifications.list_user_notifications(henry.user_id)
        sent = [n for n in notifs if n.kind == "DUE_SOON" and n.action_target_id == task.task_id]
        assert len(sent) == 2
        assert {n.detail.get("due_at") for n in sent} == {
            "2026-12-28T10:00:00+00:00",
            "2026-12-28T11:00:00+00:00",
        }
