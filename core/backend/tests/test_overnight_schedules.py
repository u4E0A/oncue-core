"""Regression tests for cross-midnight (overnight) timed tasks and unified 1440-minute duration bounds."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from oncue.domain.errors import HardLockConflictError
from oncue.domain.models import (
    MAX_TASK_DURATION_MINUTES,
    DraftTaskProposal,
    PerspectiveMeta,
    Principal,
    Rigidity,
    ScopeMember,
    TaskState,
    TimeMode,
    UserPreferences,
)
from oncue.domain.rules.dag import simulate_ripple
from oncue.domain.rules.negotiation_reconcile import reconcile_negotiation_proposal
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.rules.time_resolver import suggest_free_slots
from oncue.domain.services.auth_service import ALL_USER_PERMISSIONS, AuthService
from oncue.domain.services.integration_service import CalendarService
from oncue.domain.services.task_service import TaskService
from oncue.domain.services.task_support import find_hard_lock_overlaps
from oncue.infra.config import SortableIdGenerator

from tests.conftest import FixedClock


def test_overnight_create_patch_conflict_free_slots_ripple_and_ics(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("Asia/Shanghai")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    cal_svc = CalendarService(sqlite_uow_factory, fixed_clock, id_gen)

    alice, _ = auth.register_user(username="alice_night", display_name="Alice", password="password123")
    auth.update_preferences(
        alice.user_id,
        timezone="Asia/Shanghai",
        work_start_min=0,
        work_end_min=24 * 60,
    )
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)

    # 1. Overnight task: 23:00 + 180 min -> end_at 02:00 next day.
    night_task, _ = task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Overnight cutover",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 23, 0, 0, tzinfo=tz),
        duration_minutes=180,
        rigidity=Rigidity.HARD_LOCK,
    )
    assert night_task.end_at is not None
    assert night_task.end_at.astimezone(tz) == datetime(2026, 12, 29, 2, 0, 0, tzinfo=tz)

    # 2. 12-hour overnight task (720 min) succeeds across create/patch bounds (> 480 min).
    long_task, _ = task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Long shift",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 30, 20, 0, 0, tzinfo=tz),
        duration_minutes=720,
    )
    assert long_task.end_at is not None
    assert long_task.end_at.astimezone(tz) == datetime(2026, 12, 31, 8, 0, 0, tzinfo=tz)

    # 3. HARD_LOCK overnight block rejects overlapping day-2 01:00–02:00 task.
    with pytest.raises(HardLockConflictError):
        task_svc.create_task(
            p_alice,
            alice.personal_scope_id,
            title="Day 2 clash",
            assignee_id=alice.user_id,
            time_mode=TimeMode.EXACT,
            due_at=datetime(2026, 12, 29, 1, 0, 0, tzinfo=tz),
            duration_minutes=60,
        )

    with sqlite_uow_factory() as uow:
        hard_overlaps, blocks = find_hard_lock_overlaps(
            uow,
            assignee_id=alice.user_id,
            start_at=datetime(2026, 12, 29, 1, 0, 0, tzinfo=tz),
            duration_minutes=60,
        )
        assert len(hard_overlaps) == 1
        assert hard_overlaps[0].source_id == night_task.task_id

        # 4. Free-slot suggestion skips day-2 00:00–02:00 occupied by night_task.
        prefs = uow.users.get_preferences(alice.user_id)
        slots = suggest_free_slots(
            search_from=datetime(2026, 12, 29, 0, 0, 0, tzinfo=tz),
            duration_minutes=60,
            blocks=blocks,
            prefs=prefs,
            scope=None,
            max_suggestions=1,
            horizon_days=2,
            work_days=(0, 1, 2, 3, 4, 5, 6),
        )
        assert len(slots) == 1
        assert slots[0].start_at.astimezone(tz) >= datetime(2026, 12, 29, 2, 0, 0, tzinfo=tz)

    # 5. Ripple simulation shifts day-2 downstream task from 01:00 -> 02:00.
    follow_up, _ = task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Verify prod",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 29, 1, 0, 0, tzinfo=tz),
        duration_minutes=60,
        depends_on=[night_task.task_id],
        mark_conflict_on_hard_lock=True,
    )
    impact = simulate_ripple(
        root_task=night_task,
        proposed_due_at=datetime(2026, 12, 28, 23, 0, 0, tzinfo=tz),
        proposed_duration_minutes=180,
        tasks_by_id={night_task.task_id: night_task, follow_up.task_id: follow_up},
        assignee_blocks=[],
    )
    assert impact.causes_cascade is True
    assert len(impact.downstream_impacts) == 1
    assert impact.downstream_impacts[0].projected_due_at is not None
    assert impact.downstream_impacts[0].projected_due_at.astimezone(tz) == datetime(
        2026, 12, 29, 2, 0, 0, tzinfo=tz
    )

    # 6. ICS export emits DTSTART on day 1 and DTEND on day 2 (UTC).
    ics = cal_svc.render_ics_feed(p_alice, privacy="full")
    assert "DTSTART:20261228T150000Z" in ics
    assert "DTEND:20261228T180000Z" in ics


def test_reconcile_and_negotiation_preserve_overnight_duration_over_480() -> None:
    tz = ZoneInfo("UTC")
    now = datetime(2026, 12, 28, 12, 0, 0, tzinfo=tz)
    member = ScopeMember(scope_id="sc_1", user_id="u_1", display_name="Alice")
    prefs = {"u_1": UserPreferences(user_id="u_1", timezone="UTC")}

    drafts = reconcile_draft_proposals(
        proposals=[
            DraftTaskProposal(
                draft_id="d_1",
                title="Overnight watch",
                checklist=[],
                deliverable=None,
                assignee_id="u_1",
                time_mode=TimeMode.EXACT,
                exact_datetime=datetime(2026, 12, 28, 22, 0, 0, tzinfo=tz),
                anchor_date=None,
                anchor=None,
                duration_minutes=600,
            ),
            DraftTaskProposal(
                draft_id="d_2",
                title="Over max clamp",
                checklist=[],
                deliverable=None,
                assignee_id="u_1",
                time_mode=TimeMode.EXACT,
                exact_datetime=datetime(2026, 12, 30, 10, 0, 0, tzinfo=tz),
                anchor_date=None,
                anchor=None,
                duration_minutes=2000,
            ),
        ],
        raw_text="Overnight watch 22:00-08:00",
        perspective=PerspectiveMeta(speaker_id="u_1", addressee_id=None, input_mode="self_composer"),
        scope=None,
        scope_members=[member],
        prefs_by_user=prefs,
        is_personal_scope=True,
        valid_fact_ids=set(),
        now=now,
    )
    assert drafts[0].duration_minutes == 600
    assert drafts[1].duration_minutes == MAX_TASK_DURATION_MINUTES

    from oncue.domain.models import TaskCard

    task = TaskCard(
        task_id="t_1",
        scope_id="sc_1",
        creator_id="u_1",
        assignee_id="u_1",
        state=TaskState.READY,
        title="Release window",
        time_mode=TimeMode.EXACT,
        due_at=datetime(2026, 12, 28, 22, 0, 0, tzinfo=tz),
        duration_minutes=120,
    )
    _, _, changes = reconcile_negotiation_proposal(
        task=task,
        scope=None,
        scope_members=[member],
        prefs_by_user=prefs,
        raw_message="Need 10 hours overnight",
        stance="COUNTER_TERMS",
        proposed_duration_minutes=600,
    )
    assert changes["duration_minutes"] == 600
