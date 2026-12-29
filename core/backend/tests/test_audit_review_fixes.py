"""Regression tests for code-review fixes across core backend services, rules, and API schemas."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from httpx import ASGITransport, AsyncClient
from oncue.api.app import create_app
from oncue.domain.errors import (
    ForbiddenScopeError,
    HardLockConflictError,
    NotFoundError,
    UnauthorizedError,
    ValidationError,
)
from oncue.domain.models import (
    DraftTaskProposal,
    PerspectiveMeta,
    Principal,
    Rigidity,
    ScopeMember,
    TaskState,
    TimeMode,
    UserPreferences,
)
from oncue.domain.ports import ExternalBusySlot
from oncue.domain.rules.notifications import compute_delivery_time
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.rules.time_resolver import suggest_free_slots
from oncue.domain.services.admin_service import AdminService
from oncue.domain.services.auth_service import ALL_USER_PERMISSIONS, AuthService
from oncue.domain.services.integration_service import BridgeService, CalendarService
from oncue.domain.services.organization_service import OrganizationService
from oncue.domain.services.rebalance_service import RebalanceService
from oncue.domain.services.schedule_service import ScheduleService
from oncue.domain.services.scope_service import ScopeService
from oncue.domain.services.task_service import TaskService
from oncue.infra.config import Settings, SortableIdGenerator
from oncue.infra.mailer import SmtpEmailSender
from oncue.orchestrator.tools import DomainTools

from tests.conftest import FixedClock


def test_password_confirmation_error_codes(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    admin = AdminService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher, SmtpEmailSender(cipher))
    alice, _ = auth.register_user(username="alice_pw", display_name="Alice", password="password123")
    assert alice.is_instance_admin is True

    with pytest.raises(UnauthorizedError) as exc_empty:
        auth.change_password(alice.user_id, current_password="", new_password="newpassword123")
    assert exc_empty.value.code == "PASSWORD_CONFIRM_REQUIRED"

    with pytest.raises(UnauthorizedError) as exc_wrong:
        auth.change_password(alice.user_id, current_password="wrong-password", new_password="newpassword123")
    assert exc_wrong.value.code == "INVALID_PASSWORD"

    with pytest.raises(UnauthorizedError) as adm_empty:
        admin.create_admin_session(user_id=alice.user_id, password="")
    assert adm_empty.value.code == "PASSWORD_CONFIRM_REQUIRED"

    with pytest.raises(UnauthorizedError) as adm_wrong:
        admin.create_admin_session(user_id=alice.user_id, password="wrong-password")
    assert adm_wrong.value.code == "INVALID_PASSWORD"


def test_duration_bounds_substantive_diff_and_clear_flex_window(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    tz = ZoneInfo("Asia/Shanghai")

    alice, _ = auth.register_user(username="alice_dur", display_name="Alice", password="password123")
    bob, _ = auth.register_user(username="bob_dur", display_name="Bob", password="password123")
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)
    p_bob = Principal("user", bob.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_alice, name="Dur Team")
    with sqlite_uow_factory() as uow:
        uow.scopes.save_member(
            ScopeMember(scope_id=scope.scope_id, user_id=bob.user_id, display_name=bob.display_name, role="MEMBER")
        )
        uow.commit()

    due = datetime(2026, 12, 29, 10, 0, tzinfo=tz)
    task, _ = task_svc.create_task(
        p_bob,
        scope.scope_id,
        title="Bob ready task",
        assignee_id=bob.user_id,
        time_mode=TimeMode.EXACT,
        due_at=due,
        duration_minutes=60,
    )
    assert task.state == TaskState.READY

    # Extreme or zero/negative duration raises ValidationError before overlap math / OverflowError.
    for bad_dur in (0, -30, 1441, 10**10):
        with pytest.raises(ValidationError):
            task_svc.update_task(p_bob, task.task_id, duration_minutes=bad_dur)
        with pytest.raises(ValidationError):
            task_svc.preview_ripple(
                p_bob, task.task_id, proposed_due_at=due, proposed_duration_minutes=bad_dur
            )

    # Editing only duration_minutes by another user transitions READY -> PENDING_CONFIRM with diff.
    updated, _ = task_svc.update_task(p_alice, task.task_id, duration_minutes=120)
    assert updated.state == TaskState.PENDING_CONFIRM
    assert any(d.field_name == "duration_minutes" and d.before == 60 and d.after == 120 for d in updated.pending_diff)

    # flex_window_end can be set (normalized to aware) and cleared cleanly.
    flex_task, _ = task_svc.create_task(
        p_bob,
        bob.personal_scope_id,
        title="Flexible task",
        assignee_id=bob.user_id,
        time_mode=TimeMode.FLEXIBLE,
        flex_window_end=datetime(2026, 12, 31, 18, 0),
    )
    assert flex_task.flex_window_end is not None and flex_task.flex_window_end.tzinfo is not None
    cleared, _ = task_svc.update_task(p_bob, flex_task.task_id, clear_flex_window_end=True)
    assert cleared.flex_window_end is None


def test_seven_day_free_slots_long_duration_and_rebalance_hard_lock_guard(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    tz = ZoneInfo("Asia/Shanghai")
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    sched_svc = ScheduleService(sqlite_uow_factory, fixed_clock)
    rebal_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)
    tools = DomainTools(sqlite_uow_factory)

    alice, _ = auth.register_user(username="alice_slot", display_name="Alice", password="password123")
    bob, _ = auth.register_user(username="bob_slot", display_name="Bob", password="password123")
    auth.update_preferences(alice.user_id, timezone="Asia/Shanghai", work_start_min=540, work_end_min=1080)
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)
    p_bob = Principal("user", bob.user_id, None, ALL_USER_PERMISSIONS)

    team_a = scope_svc.create_scope(p_alice, name="Team A")
    team_b = scope_svc.create_scope(p_bob, name="Team B")
    with sqlite_uow_factory() as uow:
        uow.scopes.save_member(
            ScopeMember(
                scope_id=team_b.scope_id,
                user_id=alice.user_id,
                display_name=alice.display_name,
                role="MEMBER",
            )
        )
        uow.commit()

    day1 = datetime(2026, 12, 28, 9, 0, tzinfo=tz)  # Monday
    # Lock day 1 (09:00-18:00) and day 2 morning (09:00-12:00).
    task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Day1 lock",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=day1,
        duration_minutes=540,
        rigidity=Rigidity.HARD_LOCK,
    )
    day2_lock = datetime(2026, 12, 29, 9, 0, tzinfo=tz)
    task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Day2 lock",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=day2_lock,
        duration_minutes=180,
        rigidity=Rigidity.HARD_LOCK,
    )

    # Attempting to schedule on day 1 raises HardLockConflictError whose suggestions skip day 2 09:00-12:00.
    with pytest.raises(HardLockConflictError) as exc_info:
        task_svc.create_task(
            p_alice,
            alice.personal_scope_id,
            title="Clash",
            assignee_id=alice.user_id,
            time_mode=TimeMode.EXACT,
            due_at=day1 + timedelta(hours=1),
            duration_minutes=60,
        )
    sug_starts = [datetime.fromisoformat(s["start_at"]).astimezone(tz) for s in exc_info.value.meta["suggested_slots"]]
    assert sug_starts and sug_starts[0] >= datetime(2026, 12, 29, 12, 0, tzinfo=tz)

    # Radar & DomainTools with narrow 1-day range still inspect 8-day window for free slots.
    radar = sched_svc.get_member_radar(
        p_alice,
        alice.personal_scope_id,
        alice.user_id,
        from_at=day1,
        to_at=day1 + timedelta(days=1),
        duration_minutes=60,
    )
    assert radar.suggested_slots and radar.suggested_slots[0].start_at.astimezone(tz) >= datetime(
        2026, 12, 29, 12, 0, tzinfo=tz
    )
    conflicts = tools.check_conflicts(
        alice.personal_scope_id,
        [{"draft_id": "d1", "assignee_id": alice.user_id, "exact_datetime": day1.isoformat(), "duration_minutes": 60}],
    )
    assert conflicts and datetime.fromisoformat(conflicts[0]["suggested_slots"][0]["start_at"]).astimezone(
        tz
    ) >= datetime(2026, 12, 29, 12, 0, tzinfo=tz)

    # Long 12h (720m) duration exceeds 9h work span (09:00-18:00) and still returns a valid slot.
    prefs = UserPreferences(user_id=alice.user_id, timezone="Asia/Shanghai", work_start_min=540, work_end_min=1080)
    long_slots = suggest_free_slots(
        search_from=datetime(2026, 12, 30, 9, 0, tzinfo=tz),
        duration_minutes=720,
        blocks=[],
        prefs=prefs,
        scope=None,
    )
    assert long_slots and (long_slots[0].end_at - long_slots[0].start_at) == timedelta(minutes=720)
    assert suggest_free_slots(
        search_from=day1, duration_minutes=0, blocks=[], prefs=prefs, scope=None
    ) == ()

    # Rebalance fallback skips HARD_LOCK instead of proposing end_b + 1h right onto a lock.
    slot_a = datetime(2027, 1, 4, 10, 0, tzinfo=tz)
    task_svc.create_task(
        p_alice,
        team_a.scope_id,
        title="Team A task",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=slot_a,
        duration_minutes=60,
        rigidity=Rigidity.NEGOTIABLE,
    )
    # Place HARD_LOCK at slot_a + 2h (where end_b + 1h would land if no work-hour slot).
    task_svc.create_task(
        p_alice,
        alice.personal_scope_id,
        title="Lock after B",
        assignee_id=alice.user_id,
        time_mode=TimeMode.EXACT,
        due_at=slot_a + timedelta(hours=2),
        duration_minutes=120,
        rigidity=Rigidity.HARD_LOCK,
    )
    auth.update_preferences(alice.user_id, timezone="Asia/Shanghai", work_start_min=540, work_end_min=660)
    tx, _ = rebal_svc.initiate_rebalance(
        p_bob,
        target_user_id=alice.user_id,
        team_b_scope_id=team_b.scope_id,
        team_b_title="Urgent B",
        team_b_checklist=[],
        team_b_start_at=slot_a,
        team_b_duration_minutes=60,
    )
    # Must NOT collide with [slot_a + 2h, slot_a + 4h].
    assert (
        tx.proposed_new_end_at <= slot_a + timedelta(hours=2)
        or tx.proposed_new_start_at >= slot_a + timedelta(hours=4)
    )


def test_reconcile_non_adjacent_overnight_overlap_and_night_shift_quiet_hours() -> None:
    tz = ZoneInfo("Asia/Shanghai")
    now = datetime(2026, 12, 28, 12, 0, tzinfo=tz)
    members = {"u1": ScopeMember(scope_id="sc1", user_id="u1", display_name="Alice")}
    proposals = [
        DraftTaskProposal(
            draft_id="d1",
            title="Overnight shift",
            checklist=[],
            deliverable=None,
            assignee_id="u1",
            time_mode=TimeMode.EXACT,
            exact_datetime=datetime(2026, 12, 28, 22, 0, tzinfo=tz),
            anchor_date=None,
            anchor=None,
            duration_minutes=600,  # 22:00 -> 08:00
        ),
        DraftTaskProposal(
            draft_id="d2",
            title="Short check",
            checklist=[],
            deliverable=None,
            assignee_id="u1",
            time_mode=TimeMode.EXACT,
            exact_datetime=datetime(2026, 12, 28, 23, 0, tzinfo=tz),
            anchor_date=None,
            anchor=None,
            duration_minutes=30,  # 23:00 -> 23:30
        ),
        DraftTaskProposal(
            draft_id="d3",
            title="Early check",
            checklist=[],
            deliverable=None,
            assignee_id="u1",
            time_mode=TimeMode.EXACT,
            exact_datetime=datetime(2026, 12, 29, 1, 0, tzinfo=tz),
            anchor_date=None,
            anchor=None,
            duration_minutes=60,  # 01:00 -> 02:00 (overlaps d1, NOT d2!)
        ),
    ]
    out = reconcile_draft_proposals(
        proposals=proposals,
        raw_text="Overnight shift and checks",
        perspective=PerspectiveMeta(speaker_id="u1", addressee_id=None, input_mode="group_chat"),
        scope=None,
        scope_members=list(members.values()),
        prefs_by_user={"u1": UserPreferences(user_id="u1", timezone="Asia/Shanghai")},
        is_personal_scope=False,
        valid_fact_ids=set(),
        now=now,
    )
    by_id = {d.draft_id: d for d in out}
    assert by_id["d2"].missing_slots
    assert by_id["d3"].missing_slots

    # Night-shift work_start_min (23:00) inside cross-midnight quiet hours (22:00 -> 06:00) wakes at 06:00.
    prefs = UserPreferences(
        user_id="u1",
        timezone="Asia/Shanghai",
        work_start_min=23 * 60,
        work_end_min=24 * 60,
        quiet_start_min=22 * 60,
        quiet_end_min=6 * 60,
    )
    delivered = compute_delivery_time(
        now=datetime(2026, 12, 28, 22, 30, tzinfo=tz),
        prefs=prefs,
        scope=None,
    ).astimezone(tz)
    assert delivered == datetime(2026, 12, 29, 6, 0, tzinfo=tz)


def test_calendar_naive_normalization_bridge_sync_and_scope_member_org_check(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen: SortableIdGenerator, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    org_svc = OrganizationService(sqlite_uow_factory, fixed_clock, id_gen, hasher)
    cal_svc = CalendarService(sqlite_uow_factory, fixed_clock, id_gen)
    bridge_svc = BridgeService(sqlite_uow_factory, fixed_clock, id_gen)

    alice, _ = auth.register_user(username="alice_int", display_name="Alice", password="password123")
    bob, _ = auth.register_user(username="bob_int", display_name="Bob", password="password123")
    p_alice = Principal("user", alice.user_id, None, ALL_USER_PERMISSIONS)
    p_bob = Principal("user", bob.user_id, None, ALL_USER_PERMISSIONS)

    # Naive external calendar slot is normalized and does not poison list_blocks_for_user.
    count = cal_svc.sync_external_blocks(
        p_alice,
        source_calendar_id="gcal",
        slots=[
            ExternalBusySlot(
                external_event_id="evt1",
                start_at=datetime(2026, 12, 29, 10, 0),  # naive
                end_at=datetime(2026, 12, 29, 11, 0),  # naive
                default_rigidity=Rigidity.HARD_LOCK,
            )
        ],
    )
    assert count == 1
    with sqlite_uow_factory() as uow:
        blocks = uow.availability.list_blocks_for_user(
            alice.user_id,
            from_at=datetime(2026, 12, 29, 0, 0, tzinfo=UTC),
            to_at=datetime(2026, 12, 30, 0, 0, tzinfo=UTC),
        )
        assert len(blocks) == 1
        assert blocks[0].start_at.tzinfo is not None

    # BridgeService normalizes naive due_at and creates a TimeBlock.
    team = scope_svc.create_scope(p_alice, name="Bridge Team")
    bridge, contract_task, raw_tok = bridge_svc.create_bridge(
        p_alice,
        team.scope_id,
        contract_title="Partner handoff",
        due_at=datetime(2026, 12, 30, 14, 0),  # naive
        peer_endpoint_url="https://example.com/hook",
    )
    assert contract_task.due_at is not None and contract_task.due_at.tzinfo is not None
    with sqlite_uow_factory() as uow:
        blks = uow.availability.list_blocks_for_user(
            alice.user_id,
            from_at=datetime(2026, 12, 30, 0, 0, tzinfo=UTC),
            to_at=datetime(2026, 12, 31, 0, 0, tzinfo=UTC),
        )
        assert any(b.source_id == contract_task.task_id for b in blks)

    # Non-member cannot list bridges even if scope exists.
    with pytest.raises(ForbiddenScopeError):
        bridge_svc.list_bridges(p_bob, team.scope_id)

    # Org ownership check on add_registered_member rejects unrelated scope.
    org, _ = org_svc.create_organization(p_alice, name="Org One")
    with pytest.raises(NotFoundError):
        scope_svc.add_registered_member(
            p_alice,
            team.scope_id,
            target_username="bob_int",
            expected_organization_id=org.org_id,
        )
    assert raw_tok.startswith("oc_brg_") and bridge.bridge_id


@pytest.mark.asyncio
async def test_api_duration_bounds_and_org_scope_ownership(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "api_audit"))
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
            r_reg = await client.post(
                "/api/v1/auth/register",
                json={"username": "audit_api", "display_name": "Audit", "password": "password123"},
            )
            assert r_reg.status_code == 200
            tok = r_reg.json()["session_token"]
            hdr = {"Authorization": f"Bearer {tok}"}

            # Wrong current_password returns 401 INVALID_PASSWORD.
            r_pw = await client.post(
                "/api/v1/auth/change-password",
                json={"current_password": "wrong", "new_password": "newpassword123"},
                headers=hdr,
            )
            assert r_pw.status_code == 401
            assert r_pw.json()["code"] == "INVALID_PASSWORD"

            scopes = (await client.get("/api/v1/scopes", headers=hdr)).json()["items"]
            team_scope = next(s["scope_id"] for s in scopes if s["effective_tier"] != "PERSONAL")
            created = (
                await client.post(
                    f"/api/v1/scopes/{team_scope}/tasks",
                    json={"title": "Bounds check", "time_mode": "EXACT", "due_at": "2026-12-29T10:00:00Z"},
                    headers=hdr,
                )
            ).json()["task"]
            tid = created["task_id"]

            r_patch_neg = await client.patch(
                f"/api/v1/tasks/{tid}", json={"duration_minutes": -10}, headers=hdr
            )
            assert r_patch_neg.status_code == 422
            r_patch_huge = await client.patch(
                f"/api/v1/tasks/{tid}", json={"duration_minutes": 10**10}, headers=hdr
            )
            assert r_patch_huge.status_code == 422
            r_rip_zero = await client.post(
                f"/api/v1/tasks/{tid}/ripple-preview",
                json={"proposed_due_at": "2026-12-29T12:00:00Z", "proposed_duration_minutes": 0},
                headers=hdr,
            )
            assert r_rip_zero.status_code == 422

            org = (await client.post("/api/v1/organizations", json={"name": "OrgA"}, headers=hdr)).json()[
                "organization"
            ]
            r_assign = await client.post(
                f"/api/v1/organizations/{org['org_id']}/scopes/{team_scope}/members",
                json={"target_username": "audit_api"},
                headers=hdr,
            )
            assert r_assign.status_code == 404


def test_mysql_0006_migration_widens_urls() -> None:
    sql_path = (
        Path(__file__).resolve().parents[1]
        / "oncue"
        / "infra"
        / "mysql"
        / "migrations"
        / "0006_widen_integration_urls.sql"
    )
    content = sql_path.read_text(encoding="utf-8")
    assert "MODIFY COLUMN url VARCHAR(2048)" in content
    assert "MODIFY COLUMN peer_endpoint_url VARCHAR(2048)" in content


def test_pat_scope_restriction_and_dns_fail_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    from oncue.domain.errors import ValidationError
    from oncue.domain.models import Principal
    from oncue.infra.net_guard import validate_outbound_url

    pat = Principal(
        principal_type="pat",
        user_id="u1",
        token_id="tok_1",
        permissions=frozenset({"tasks:read"}),
        allowed_scope_ids=frozenset({"sc_allowed"}),
    )
    assert pat.has_perm("tasks:read", scope_id="sc_allowed") is True
    assert pat.has_perm("tasks:read", scope_id="sc_denied") is False
    assert pat.has_perm("tasks:read") is True

    def _boom(*_args: object, **_kwargs: object) -> list[object]:
        raise OSError("dns failure")

    monkeypatch.setattr(socket, "getaddrinfo", _boom)
    assert validate_outbound_url("https://nonexistent.invalid/hook", fail_closed_on_dns_error=False)
    with pytest.raises(ValidationError):
        validate_outbound_url("https://nonexistent.invalid/hook", fail_closed_on_dns_error=True)


@pytest.mark.asyncio
async def test_webhook_patch_member_removal_link_delete_bridge_revoke_and_neg_counter(
    tmp_path: Path,
) -> None:
    app = create_app(Settings(data_dir=tmp_path / "deep_rev_api"))
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        r1 = await client.post(
            "/api/v1/auth/register",
            json={"username": "owner1", "display_name": "Owner1", "password": "password123"},
        )
        r2 = await client.post(
            "/api/v1/auth/register",
            json={"username": "member2", "display_name": "Member2", "password": "password123"},
        )
        h1 = {"Authorization": f"Bearer {r1.json()['session_token']}"}
        h2 = {"Authorization": f"Bearer {r2.json()['session_token']}"}
        u2_id = r2.json()["user"]["user_id"]

        sc_a = (await client.post("/api/v1/scopes", json={"name": "ScopeA"}, headers=h1)).json()["scope"]["scope_id"]
        sc_b = (await client.post("/api/v1/scopes", json={"name": "ScopeB"}, headers=h1)).json()["scope"]["scope_id"]
        await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=h2)
        assert (
            await client.post(
                f"/api/v1/scopes/{sc_a}/members/add-user", json={"target_username": "member2"}, headers=h1
            )
        ).status_code == 200

        # Member creates scope webhook, pauses/resumes via PATCH, owner removes member -> auto-deactivated
        wh_res = await client.post(
            "/api/v1/webhooks",
            json={"url": "https://hooks.example.test/m2", "scope_id": sc_a, "events": ["task.created"]},
            headers=h2,
        )
        assert wh_res.status_code == 201, wh_res.text
        wh_id = wh_res.json()["webhook"]["webhook_id"]
        p_res = await client.patch(f"/api/v1/webhooks/{wh_id}", json={"active": False}, headers=h2)
        assert p_res.status_code == 200 and p_res.json()["webhook"]["active"] is False
        r_res = await client.patch(f"/api/v1/webhooks/{wh_id}", json={"active": True}, headers=h2)
        assert r_res.status_code == 200 and r_res.json()["webhook"]["active"] is True

        assert (await client.delete(f"/api/v1/scopes/{sc_a}/members/{u2_id}", headers=h1)).status_code == 200
        owner_hooks = (await client.get(f"/api/v1/webhooks?scope_id={sc_a}", headers=h1)).json()["items"]
        target_hook = next(w for w in owner_hooks if w["webhook_id"] == wh_id)
        assert target_hook["active"] is False

        # Symmetric scope link delete & bridge revoke
        assert (
            await client.post(
                f"/api/v1/scopes/{sc_a}/links",
                json={"target_scope_id": sc_b, "tier": "SCOPED"},
                headers=h1,
            )
        ).status_code in {200, 201}
        assert (
            await client.delete(
                f"/api/v1/scopes/{sc_b}/links", params={"target_scope_id": sc_a}, headers=h1
            )
        ).status_code == 200
        assert (await client.get(f"/api/v1/scopes/{sc_a}/links", headers=h1)).json()["items"] == []

        br = (
            await client.post(
                f"/api/v1/scopes/{sc_a}/bridges",
                json={"contract_title": "Bridge contract"},
                headers=h1,
            )
        ).json()["bridge"]
        rev = await client.delete(f"/api/v1/scopes/{sc_a}/bridges/{br['bridge_id']}", headers=h1)
        assert rev.status_code == 200 and rev.json()["status"] == "revoked"
        br_list = (await client.get(f"/api/v1/scopes/{sc_a}/bridges", headers=h1)).json()["items"]
        assert next(x for x in br_list if x["bridge_id"] == br["bridge_id"])["status"] == "REVOKED"

        # Counter-offer clears due_at and sets flex_window_end
        await client.post(
            f"/api/v1/scopes/{sc_a}/members/add-user", json={"target_username": "member2"}, headers=h1
        )
        t_res = (
            await client.post(
                f"/api/v1/scopes/{sc_a}/tasks",
                json={
                    "title": "Negotiate me",
                    "assignee_id": u2_id,
                    "time_mode": "EXACT",
                    "due_at": "2026-12-30T10:00:00Z",
                },
                headers=h1,
            )
        ).json()["task"]
        neg_res = (
            await client.post(
                f"/api/v1/tasks/{t_res['task_id']}/negotiations",
                json={"stance": "PROPOSE_CHANGES", "raw_message": "Need flexible window"},
                headers=h2,
            )
        ).json()["negotiation"]
        resolved = await client.post(
            f"/api/v1/tasks/{t_res['task_id']}/negotiations/{neg_res['negotiation_id']}/resolve",
            json={
                "decision": "counter",
                "time_mode": "FLEXIBLE",
                "clear_due_at": True,
                "flex_window_end": "2027-01-05",
            },
            headers=h1,
        )
        assert resolved.status_code == 200, resolved.text
        updated_task = resolved.json()["task"]
        assert updated_task["time_mode"] == "FLEXIBLE"
        assert updated_task["due_at"] is None
        assert updated_task["flex_window_end"] is not None

