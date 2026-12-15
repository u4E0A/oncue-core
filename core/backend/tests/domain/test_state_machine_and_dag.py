"""L1 domain tests: FSM, DAG cycles, hard-AND unlock, relay, substantive diff, locked_fields."""

from __future__ import annotations

from datetime import timedelta

import pytest
from oncue.domain.errors import (
    CycleDetectedError,
    HardLockConflictError,
    InvalidStateTransitionError,
    ValidationError,
    VersionConflictError,
)
from oncue.domain.models import (
    Principal,
    Rigidity,
    TaskAction,
    TaskState,
    TimeMode,
)
from oncue.domain.services import ALL_USER_PERMISSIONS, AuthService, ScopeService, TaskService
from oncue.domain.services.task_actions import ACTION_HANDLERS
from tests.conftest import FixedClock


def _setup_team(sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher):
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    u_li, _ = auth.register_user(username="li", display_name="小李", password="password123")

    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)
    p_li = Principal("user", u_li.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_chen, name="开源沙龙", scope_id="scope_salon")
    _, code_w = scope_svc.create_invite(p_chen, scope.scope_id)
    _, code_l = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_wang, code_w)
    scope_svc.accept_invite(p_li, code_l)

    return task_svc, scope_svc, p_chen, p_wang, p_li, scope.scope_id


def test_every_task_action_has_a_handler() -> None:
    assert set(ACTION_HANDLERS) == set(TaskAction)


def test_failed_relay_and_stale_completion_leave_task_and_history_unchanged(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    svc, _, owner, recipient, _, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    task, _ = svc.create_task(owner, sid, title="Prepare release", assignee_id=owner.user_id)
    history = svc.list_history(owner, task.task_id)

    with pytest.raises(ValidationError):
        svc.perform_action(
            owner,
            task.task_id,
            TaskAction.COMPLETE_AND_RELAY,
            {"next_assignee_id": recipient.user_id, "next_title": "Verify release", "next_duration_minutes": 0},
        )
    with pytest.raises(VersionConflictError):
        svc.perform_action(owner, task.task_id, TaskAction.COMPLETE, expected_version=task.version + 1)

    stored = svc.get_task(owner, task.task_id)
    assert (stored.state, stored.version) == (TaskState.READY, task.version)
    assert svc.list_history(owner, task.task_id) == history


def test_task_lifecycle_and_hard_and_convergent_unlock_with_undo_grace(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    task_svc, _, p_chen, p_wang, p_li, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)

    t1, _ = task_svc.create_task(
        p_chen,
        sid,
        title="测试场地投影仪",
        assignee_id=p_wang.user_id,
        due_at=fixed_clock.now() + timedelta(hours=3),
        time_mode=TimeMode.EXACT,
    )
    t2, _ = task_svc.create_task(
        p_chen,
        sid,
        title="确认海报终稿",
        assignee_id=p_chen.user_id,
        due_at=fixed_clock.now() + timedelta(hours=4),
        time_mode=TimeMode.EXACT,
    )
    assert t1.state == TaskState.PENDING_CONFIRM
    assert t2.state == TaskState.READY  # self-assigned

    t_down, _ = task_svc.create_task(
        p_chen,
        sid,
        title="群发沙龙终版海报",
        assignee_id=p_li.user_id,
        depends_on=[t1.task_id, t2.task_id],
        due_at=fixed_clock.now() + timedelta(hours=6),
        time_mode=TimeMode.EXACT,
    )
    # Accepts downstream while both upstream tasks are incomplete -> WAITING
    t_down, _, _ = task_svc.perform_action(p_li, t_down.task_id, TaskAction.ACCEPT)
    assert t_down.state == TaskState.WAITING

    # Accept & complete ONLY t1 -> downstream must still WAITING (hard AND)
    t1, _, _ = task_svc.perform_action(p_wang, t1.task_id, TaskAction.ACCEPT)
    assert t1.state == TaskState.READY
    t1, _, res1 = task_svc.perform_action(p_wang, t1.task_id, TaskAction.COMPLETE)
    assert t1.state == TaskState.DONE
    assert res1["unlocked_task_ids"] == []
    assert task_svc.get_task(p_li, t_down.task_id).state == TaskState.WAITING

    # Complete t2 -> downstream unlocks & queues notification with 5s undo grace window
    t2, events, res2 = task_svc.perform_action(p_chen, t2.task_id, TaskAction.COMPLETE)
    assert [(ev.event_type, ev.payload["task_id"]) for ev in events] == [
        ("task.unlocked", t_down.task_id),
        ("task.completed", t2.task_id),
    ]
    assert res2["unlocked_task_ids"] == [t_down.task_id]
    assert task_svc.get_task(p_li, t_down.task_id).state == TaskState.READY

    # Undo t2 within 5s grace window -> reverts t2 to READY, t_down to WAITING, and cancels pending notification
    fixed_clock.advance(seconds=2)
    t2_reverted, _, undo_res = task_svc.perform_action(p_chen, t2.task_id, TaskAction.UNDO_COMPLETE)
    assert t2_reverted.state == TaskState.READY
    assert undo_res["reverted_task_ids"] == [t_down.task_id]
    assert task_svc.get_task(p_li, t_down.task_id).state == TaskState.WAITING

    with sqlite_uow_factory() as uow:
        due = uow.notifications.list_due(fixed_clock.now() + timedelta(seconds=10))
        assert due == []


def test_cycle_detection_and_complete_and_relay_rewire(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    task_svc, _, p_chen, p_wang, p_li, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)

    t_a, _ = task_svc.create_task(p_chen, sid, title="接口开发", assignee_id=p_chen.user_id)
    t_b, _ = task_svc.create_task(p_chen, sid, title="联调验证", assignee_id=p_wang.user_id, depends_on=[t_a.task_id])
    t_c, _ = task_svc.create_task(p_chen, sid, title="发布上线", assignee_id=p_li.user_id, depends_on=[t_b.task_id])

    # Attempt to make t_a depend on t_c -> Cycle!
    with pytest.raises(CycleDetectedError) as exc:
        task_svc.update_task(p_chen, t_a.task_id, depends_on=[t_c.task_id])
    assert exc.value.code == "CYCLE_DETECTED"

    # Accept t_b so it is WAITING on t_a; complete_and_relay t_a -> t_a DONE, new relay created, t_b rewired
    t_b, _, _ = task_svc.perform_action(p_wang, t_b.task_id, TaskAction.ACCEPT)
    _, _, relay_res = task_svc.perform_action(
        p_chen,
        t_a.task_id,
        TaskAction.COMPLETE_AND_RELAY,
        {"next_assignee_id": p_wang.user_id, "next_title": "补充回归用例"},
    )
    relay_id = relay_res["relay_task_id"]
    assert relay_res["rewired_downstream_ids"] == [t_b.task_id]
    t_b_after = task_svc.get_task(p_wang, t_b.task_id)
    assert t_b_after.depends_on == [relay_id]
    assert t_b_after.state == TaskState.WAITING


def test_ready_substantive_edit_generates_diff_and_optimistic_lock(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    task_svc, _, p_chen, p_wang, _, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    t, _ = task_svc.create_task(p_chen, sid, title="准备演讲稿", assignee_id=p_wang.user_id)
    t, _, _ = task_svc.perform_action(p_wang, t.task_id, TaskAction.ACCEPT)
    assert t.state == TaskState.READY

    # Creator edits title while assignee already READY -> bounces to PENDING_CONFIRM with pending_diff
    updated, _ = task_svc.update_task(p_chen, t.task_id, title="准备中英双语演讲稿")
    assert updated.state == TaskState.PENDING_CONFIRM
    assert "title" in updated.locked_fields
    assert any(d.field_name == "title" and d.after == "准备中英双语演讲稿" for d in updated.pending_diff)

    # Stale expected_version fails with 409 VERSION_CONFLICT
    with pytest.raises(VersionConflictError):
        task_svc.update_task(p_chen, t.task_id, expected_version=t.version, title="过期写入")


def test_hard_lock_blocks_overlapping_assignment_and_illegal_transition(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    task_svc, _, p_chen, p_wang, _, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    slot = fixed_clock.now().replace(hour=15, minute=0, second=0, microsecond=0)
    personal_task, _ = task_svc.create_task(
        p_wang,
        f"personal/{p_wang.user_id}",
        title="医院复查",
        due_at=slot,
        duration_minutes=120,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
    )
    assert personal_task.state == TaskState.READY

    with pytest.raises(HardLockConflictError) as exc:
        task_svc.create_task(
            p_chen,
            sid,
            title="安排评审会",
            assignee_id=p_wang.user_id,
            due_at=slot + timedelta(minutes=30),
            duration_minutes=60,
            time_mode=TimeMode.EXACT,
        )
    assert exc.value.meta["conflicting_blocks"]
    assert exc.value.meta["suggested_slots"]

    with pytest.raises(InvalidStateTransitionError):
        task_svc.perform_action(p_wang, personal_task.task_id, TaskAction.ACK_CANCEL)


def test_cancel_ready_enters_cancelled_notice_and_handoff_keeps_fallback(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    task_svc, _, p_chen, p_wang, p_li, sid = _setup_team(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    t, _ = task_svc.create_task(p_chen, sid, title="搭建联调环境", assignee_id=p_wang.user_id)
    t, _, _ = task_svc.perform_action(p_wang, t.task_id, TaskAction.ACCEPT)

    # Handoff to 小李: 小王 remains fallback assignee until 小李 accepts
    t_ho, _, _ = task_svc.perform_action(p_wang, t.task_id, TaskAction.HANDOFF, {"to_user_id": p_li.user_id})
    assert t_ho.assignee_id == p_wang.user_id
    assert t_ho.pending_handoff_to == p_li.user_id
    assert t_ho.state == TaskState.PENDING_CONFIRM

    t_acc, _, _ = task_svc.perform_action(p_li, t.task_id, TaskAction.ACCEPT)
    assert t_acc.assignee_id == p_li.user_id
    assert t_acc.pending_handoff_to is None
    assert t_acc.state == TaskState.READY

    # Cancel while READY -> CANCELLED_NOTICE -> ack_cancel -> DONE
    t_canc, _, _ = task_svc.perform_action(p_chen, t.task_id, TaskAction.CANCEL)
    assert t_canc.state == TaskState.CANCELLED_NOTICE
    t_done, _, _ = task_svc.perform_action(p_li, t.task_id, TaskAction.ACK_CANCEL)
    assert t_done.state == TaskState.DONE
