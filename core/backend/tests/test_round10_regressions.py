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
