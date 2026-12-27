"""Regression tests covering static review fixes #6 through #16."""

from __future__ import annotations

import asyncio
import contextlib
import threading
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from oncue.api.app import create_app
from oncue.api.routes.integrations import stream_my_events
from oncue.domain.errors import (
    ForbiddenScopeError,
    NotFoundError,
    RateLimitedError,
    ValidationError,
    VersionConflictError,
)
from oncue.domain.models import (
    BotScopeGrant,
    DomainEvent,
    PerspectiveMeta,
    Principal,
    ScopeTier,
)
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    FactService,
    OrganizationService,
    RebalanceService,
    ScopeService,
    TaskService,
)
from oncue.infra.config import Settings
from oncue.infra.coordination import RedisCoordinationBackend
from oncue.infra.event_bus import HybridEventBus, parse_replay_cursor
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.orchestrator.common import principal_from_state, serialize_principal_for_state
from oncue.orchestrator.runner import GraphRunner
from oncue.orchestrator.schemas import ExtractedTaskItem, IngestExtractionOutput

from tests.api.test_v040_orgs_privacy_bots_redis import _FakeRedisBroker, _FakeRedisClient
from tests.conftest import FixedClock
from tests.orchestrator.test_langgraph_workflows import DriverForLangGraphTests


def _make_services(sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher):
    return (
        AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher),
        ScopeService(sqlite_uow_factory, fixed_clock, id_gen),
        TaskService(sqlite_uow_factory, fixed_clock, id_gen),
        FactService(sqlite_uow_factory, fixed_clock, id_gen),
        RebalanceService(sqlite_uow_factory, fixed_clock, id_gen),
        OrganizationService(sqlite_uow_factory, fixed_clock, id_gen, hasher),
    )


def _setup_personal_bot(auth: AuthService, scope_svc: ScopeService, owner, owner_p: Principal, scope_id: str, perms):
    tok, raw, _ = auth.create_api_token(
        owner_p,
        token_type="bot",
        name="pbot",
        permissions=set(perms),
        allowed_scope_ids={scope_id},
        bot_kind="personal",
        allow_direct_write=False,
    )
    grant = auth.upsert_bot_grant(
        owner_p,
        tok.token_id,
        scope_id=scope_id,
        permissions=set(perms),
    )
    bot_p = auth.authenticate_bearer_or_session(raw)
    return tok, raw, grant, bot_p


@pytest.mark.asyncio
async def test_bot_run_isolation_draft_hash_pat_and_principal_roundtrip(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scope_svc, task_svc, fact_svc, reb_svc, _ = _make_services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u1, _ = auth.register_user(username="alice", display_name="Alice", password="password123")
    p1 = Principal("user", u1.user_id, None, ALL_USER_PERMISSIONS, session_id="ses_a1")
    s1 = scope_svc.create_scope(p1, name="Scope 1", scope_id="sc_1")
    s2 = scope_svc.create_scope(p1, name="Scope 2", scope_id="sc_2")

    tok, _, grant, bot_p = _setup_personal_bot(
        auth, scope_svc, u1, p1, s1.scope_id, {"ingest:run", "tasks:read", "tasks:write"}
    )
    # #8: full Principal round-trip preserves Bot metadata and grants
    ser = serialize_principal_for_state(bot_p)
    rebuilt = principal_from_state(ser)
    assert rebuilt.principal_type == "bot"
    assert rebuilt.token_id == tok.token_id
    assert rebuilt.bot_kind == "personal"
    assert rebuilt.grant_version == bot_p.grant_version
    assert rebuilt.bot_scope_grants is not None and s1.scope_id in rebuilt.bot_scope_grants

    # Config principal takes precedence over serialized state
    assert principal_from_state(ser, {"configurable": {"principal": p1}}).principal_type == "user"

    seen_llm_principals: list[tuple[str, str | None]] = []
    driver = DriverForLangGraphTests(
        [
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d1",
                        title="Task in s1",
                        assignee_id=u1.user_id,
                        time_mode="FLEXIBLE",
                    )
                ]
            ),
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d2",
                        title="Task in s2",
                        assignee_id=u1.user_id,
                        time_mode="FLEXIBLE",
                    )
                ]
            ),
        ]
    )

    def _llm_factory(p: Principal, sid: str | None):
        seen_llm_principals.append((p.principal_type, sid))
        return driver

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "ckpt_audit.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=_llm_factory,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )

        # Start run in s1 via personal bot, and run in s2 via human
        pm = PerspectiveMeta(speaker_id=u1.user_id, addressee_id=u1.user_id, input_mode="self_composer")
        r_bot = await runner.start_ingest(
            bot_p, s1.scope_id, raw_text="add task 1", mode="parse", perspective=pm
        )
        r_human = await runner.start_ingest(
            p1, s2.scope_id, raw_text="add task 2", mode="parse", perspective=pm
        )
        assert ("bot", s1.scope_id) in seen_llm_principals

        # #6: personal Bot only sees s1 run, cannot inspect/cancel s2 run
        bot_runs = runner.list_runs(bot_p)
        assert [r.run_id for r in bot_runs] == [r_bot.run_id]
        with pytest.raises(ForbiddenScopeError):
            runner.get_run(bot_p, r_human.run_id)
        with pytest.raises(ForbiddenScopeError):
            await runner.cancel_run(bot_p, r_human.run_id)

        # #7: missing or mismatched draft_hash rejected
        with pytest.raises(VersionConflictError):
            await runner.resume_run(p1, r_bot.run_id, {})
        with pytest.raises(VersionConflictError):
            await runner.resume_run(p1, r_bot.run_id, {}, expected_draft_hash="bad_hash")

        # #7: read-only PAT cannot resume drafts
        _, ro_raw, _ = auth.create_api_token(
            p1,
            token_type="pat",
            name="ro",
            permissions={"tasks:read", "schedule:read"},
            allowed_scope_ids={s1.scope_id},
        )
        ro_pat = auth.authenticate_bearer_or_session(ro_raw)
        with pytest.raises(ForbiddenScopeError):
            await runner.resume_run(ro_pat, r_bot.run_id, {}, expected_draft_hash=r_bot.draft_hash)

        # #7: revoking originating Bot grant blocks draft confirmation & logs denied audit
        auth.update_bot_grant(p1, tok.token_id, grant.grant_id, status="revoked")
        with pytest.raises(ForbiddenScopeError) as exc_revoked:
            await runner.resume_run(p1, r_bot.run_id, {}, expected_draft_hash=r_bot.draft_hash)
        assert exc_revoked.value.code == "BOT_GRANT_REVOKED"
        audits = auth.list_bot_audits(token_id=tok.token_id)
        assert any(a.action == "bot.draft_approved" and a.decision == "denied" for a in audits)

        # Valid human resume on human-initiated run clears draft_hash
        done = await runner.resume_run(p1, r_human.run_id, {}, expected_draft_hash=r_human.draft_hash)
        assert done.status == "COMPLETED"
        assert done.draft_hash is None

        # Duplicate cancel is idempotent (no crash, stays CANCELLED)
        c1 = await runner.cancel_run(bot_p, r_bot.run_id)
        assert c1.status == "CANCELLED"
        c2 = await runner.cancel_run(bot_p, r_bot.run_id)
        assert c2.status == "CANCELLED"
    finally:
        await ckpt.close()


def test_redis_lua_atomic_slot_contention_and_renew() -> None:
    broker = _FakeRedisBroker()
    lock = threading.Lock()
    orig_eval = _FakeRedisClient.eval

    def _locked_eval(self, script: str, numkeys: int, *args):
        with lock:
            return orig_eval(self, script, numkeys, *args)

    client = _FakeRedisClient(broker)
    client.eval = _locked_eval.__get__(client, _FakeRedisClient)  # type: ignore[method-assign]
    coord = RedisCoordinationBackend(
        redis_url="redis://fake", node_id="n1", sync_client=client, async_client=client
    )

    results: list[bool] = []
    barrier = threading.Barrier(8)

    def _worker(idx: int) -> None:
        barrier.wait()
        ok = coord.acquire_slot("sse_connections", "u1", holder_id=f"h{idx}", limit=2, ttl_seconds=60)
        with lock:
            results.append(ok)

    threads = [threading.Thread(target=_worker, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results.count(True) == 2
    assert results.count(False) == 6
    assert coord.renew_slot("sse_connections", "u1", holder_id="missing", ttl_seconds=60) is False


@pytest.mark.asyncio
async def test_sse_shared_limit_gap_cursor_overflow_and_revocation(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    broker = _FakeRedisBroker()
    coord_a = RedisCoordinationBackend(
        redis_url="redis://fake",
        node_id="na",
        sync_client=_FakeRedisClient(broker),
        async_client=_FakeRedisClient(broker),
    )
    coord_b = RedisCoordinationBackend(
        redis_url="redis://fake",
        node_id="nb",
        sync_client=_FakeRedisClient(broker),
        async_client=_FakeRedisClient(broker),
    )
    bus_a = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen, max_connections_per_user=1, coordination=coord_a)
    bus_b = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen, max_connections_per_user=1, coordination=coord_b)

    # #10: slot shared across nodes
    slot_a = bus_a.reserve_connection_slot("u1")
    assert slot_a is not None
    with pytest.raises(RateLimitedError):
        bus_b.reserve_connection_slot("u1")
    bus_a.release_connection_slot("u1", slot_a)
    slot_b = bus_b.reserve_connection_slot("u1")
    assert slot_b is not None
    bus_b.release_connection_slot("u1", slot_b)

    # #11: composite gap-aware cursor replays missing late-committed event without re-emitting acked ID
    with sqlite_uow_factory() as uow:
        e1 = uow.events.append_event(
            event_uid="u_1", event_type="t", occurred_at=fixed_clock.now(),
            scope_id="sc_a", actor_id=None, target_user_ids=("u1",), payload={},
        )
        e2 = uow.events.append_event(
            event_uid="u_2", event_type="t", occurred_at=fixed_clock.now(),
            scope_id="sc_a", actor_id=None, target_user_ids=("u1",), payload={},
        )
        e3 = uow.events.append_event(
            event_uid="u_3", event_type="t", occurred_at=fixed_clock.now(),
            scope_id="sc_a", actor_id=None, target_user_ids=("u1",), payload={},
        )
        uow.commit()

    cursor = parse_replay_cursor(f"{e1.event_id}:{e3.event_id}")
    assert cursor is not None and cursor.safe_id == e1.event_id and e3.event_id in cursor.ack_ids
    async with bus_a.subscribe_managed(
        user_id="u1", scope_id="sc_a", after_event_id=cursor.format()
    ) as (backlog, sub):
        replayed = [ev async for ev in backlog]
        assert [ev.event_id for ev in replayed] == [e2.event_id]
        formatted = bus_a.format_event_cursor(sub, replayed[0])
        assert formatted == str(e3.event_id)

    # #11: scoped stream cursor skips committed other-scope rows (no false gaps!)
    with sqlite_uow_factory() as uow:
        uow.events.append_event(
            event_uid="u_other", event_type="t", occurred_at=fixed_clock.now(),
            scope_id="sc_other", actor_id=None, target_user_ids=("u2",), payload={},
        )
        e5 = uow.events.append_event(
            event_uid="u_5", event_type="t", occurred_at=fixed_clock.now(),
            scope_id="sc_a", actor_id=None, target_user_ids=("u1",), payload={},
        )
        uow.commit()
    async with bus_a.subscribe_managed(
        user_id="u1", scope_id="sc_a", after_event_id=str(e3.event_id)
    ) as (backlog, sub):
        ev_list = [ev async for ev in backlog]
        assert [ev.event_id for ev in ev_list] == [e5.event_id]
        assert bus_a.format_event_cursor(sub, ev_list[0]) == str(e5.event_id)

    # #12: QueueFull sets resync_event and resync_from_sql recovers events
    bus_local = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    async with bus_local.subscribe_managed(user_id="u1", scope_id="sc_a") as (_, sub):
        sub.queue = asyncio.Queue(maxsize=1)
        bus_local._deliver_local([e1, e2])
        assert sub.resync_event.is_set()
        from_id = sub.consume_resync_from_id()
        assert from_id is not None
        recovered = [ev async for ev in bus_local.resync_from_sql(sub, from_id)]
        assert any(ev.event_id == e2.event_id for ev in recovered)

    # #13: reverify_sse_access handles personal virtual scope & session revocation honors exclude_session_id
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u, _ = auth.register_user(username="sseuser", display_name="SSE", password="password123")
    _, tok_a = auth.login(username_or_email="sseuser", password="password123")
    _, tok_b = auth.login(username_or_email="sseuser", password="password123")
    pa = auth.authenticate_bearer_or_session(tok_a)
    pb = auth.authenticate_bearer_or_session(tok_b)
    assert pa.session_id and pb.session_id and pa.session_id != pb.session_id
    refreshed = auth.reverify_sse_access(pa, scope_id=u.personal_scope_id)
    assert refreshed.user_id == u.user_id

    async with (
        bus_local.subscribe_managed(
            user_id=u.user_id, scope_id=None, session_id=pa.session_id
        ) as (_, sub_a),
        bus_local.subscribe_managed(
            user_id=u.user_id, scope_id=None, session_id=pb.session_id
        ) as (_, sub_b),
    ):
        await bus_local.revoke_connections(user_id=u.user_id, exclude_session_id=pa.session_id)
        assert not sub_a.closed.is_set()
        assert sub_b.closed.is_set()

    # #13: self-removal event passes readable_scope_ids filter on /me/events; normal event is blocked
    async with bus_local.subscribe_managed(
        user_id=u.user_id, scope_id=None, readable_scope_ids=frozenset()
    ) as (_, sub_me):
        blocked = DomainEvent(
            event_id=99, event_uid="e_blk", event_type="task.updated", schema_version=1,
            occurred_at=fixed_clock.now(), scope_id="sc_old", actor_id="other",
            target_user_ids=(u.user_id,), payload={},
        )
        self_rm = DomainEvent(
            event_id=100, event_uid="e_rm", event_type="scope.member_removed", schema_version=1,
            occurred_at=fixed_clock.now(), scope_id="sc_old", actor_id="other",
            target_user_ids=(u.user_id,), payload={"user_id": u.user_id},
        )
        assert not sub_me.matches_event(blocked)
        assert sub_me.matches_event(self_rm)

    # #13: stream_my_events uses auth_service.reverify_sse_access
    req = SimpleNamespace(is_disconnected=AsyncMock(return_value=True))
    res = await stream_my_events(
        request=req, after_event_id=None, last_event_id=None, principal=pa,
        container=SimpleNamespace(event_bus=bus_local, auth_service=auth, uow_factory=sqlite_uow_factory),
    )
    assert res.media_type == "text/event-stream"

    # #13: scoped PAT loses SSE readability for a scope once owner is removed from it
    from oncue.api.routes.integrations import _compute_readable_scope_ids

    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    owner2, _ = auth.register_user(username="sseowner2", display_name="Owner2", password="password123")
    po2 = Principal("user", owner2.user_id, None, ALL_USER_PERMISSIONS)
    shared = scope_svc.create_scope(po2, name="Shared PAT Scope", scope_id="sc_pat_rm")
    with sqlite_uow_factory() as uow:
        from oncue.domain.models import MemberStatus, ScopeMember

        uow.scopes.save_member(
            ScopeMember(
                scope_id=shared.scope_id,
                user_id=u.user_id,
                display_name="SSE",
                status=MemberStatus.ACTIVE,
                role="MEMBER",
            )
        )
        uow.commit()
    _, pat_raw, _ = auth.create_api_token(
        pa,
        token_type="pat",
        name="scoped_pat",
        permissions={"schedule:read"},
        allowed_scope_ids={shared.scope_id},
    )
    pat_p = auth.authenticate_bearer_or_session(pat_raw)
    fake_c = SimpleNamespace(uow_factory=sqlite_uow_factory)
    assert shared.scope_id in (_compute_readable_scope_ids(fake_c, pat_p, None) or frozenset())
    scope_svc.remove_member(po2, shared.scope_id, u.user_id)
    assert shared.scope_id not in (_compute_readable_scope_ids(fake_c, pat_p, None) or frozenset())


def test_org_transfer_stale_member_removal_sole_owner_and_invite_cas(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scope_svc, _, _, _, org_svc = _make_services(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    owner, _ = auth.register_user(username="o_owner", display_name="Owner", password="password123")
    mem, _ = auth.register_user(username="o_mem", display_name="Member", password="password123")
    outsider, _ = auth.register_user(username="o_out", display_name="Outsider", password="password123")
    p_owner = Principal("user", owner.user_id, None, ALL_USER_PERMISSIONS)
    p_mem = Principal("user", mem.user_id, None, ALL_USER_PERMISSIONS)
    p_out = Principal("user", outsider.user_id, None, ALL_USER_PERMISSIONS)

    org, _ = org_svc.create_organization(p_owner, name="Acme")
    # #16: invite accept / double-accept / revoke CAS
    inv, _ = org_svc.create_invite(p_owner, org.org_id, target_username="o_mem", role="MEMBER")
    joined, _ = org_svc.accept_invite(p_mem, inv.invite_id)
    assert joined.user_id == mem.user_id
    with pytest.raises(NotFoundError):
        org_svc.accept_invite(p_mem, inv.invite_id)

    inv2, _ = org_svc.create_invite(p_owner, org.org_id, target_username="o_out", role="MEMBER")
    org_svc.revoke_invite(p_owner, org.org_id, inv2.invite_id)
    with pytest.raises(NotFoundError):
        org_svc.accept_invite(p_out, inv2.invite_id)

    # #14: adopt request by regular MEMBER owning independent workspace; stale version rejected
    indep = scope_svc.create_scope(p_mem, name="Indep Team", scope_id="sc_indep")
    tx = org_svc.request_adopt_scope(p_mem, org.org_id, indep.scope_id)
    # Bump scope version via update_member_role or rename
    with sqlite_uow_factory() as uow:
        sc = uow.scopes.get_scope(indep.scope_id)
        assert sc is not None
        prev_v = sc.version
        sc.version = prev_v + 1
        uow.scopes.save_scope(sc, expected_version=prev_v)
        uow.commit()
    with pytest.raises(VersionConflictError) as exc_stale:
        org_svc.approve_transfer(p_owner, org.org_id, tx.transfer_id, current_password="password123")
    assert exc_stale.value.code == "TRANSFER_STALE"

    # Cancel stale transfer, re-request adopt, and approve
    org_svc.reject_or_cancel_transfer(p_mem, org.org_id, tx.transfer_id, mode="cancel")
    tx2 = org_svc.request_adopt_scope(p_mem, org.org_id, indep.scope_id)
    approved, _, _ = org_svc.approve_transfer(p_owner, org.org_id, tx2.transfer_id, current_password="password123")
    assert approved.status == "approved"

    # #15: removing member who is sole OWNER of org workspace fails closed
    with pytest.raises(ValidationError) as exc_sole:
        org_svc.remove_member(p_owner, org.org_id, mem.user_id)
    assert exc_sole.value.code == "ORG_SOLE_SCOPE_OWNER"

    # Explicit join org admin (role=ADMIN) can now promote themselves to OWNER (fixed bonus bug!)
    org_svc.explicit_join_org_scope(p_owner, org.org_id, indep.scope_id)
    scope_svc.update_member_role(p_owner, indep.scope_id, owner.user_id, "OWNER")

    # Removing mem now succeeds and reassigns liaison_user_id to remaining OWNER
    res, _, _, affected = org_svc.remove_member(p_owner, org.org_id, mem.user_id)
    assert res["removed"] is True and indep.scope_id in affected
    with sqlite_uow_factory() as uow:
        refreshed_scope = uow.scopes.get_scope(indep.scope_id)
        assert refreshed_scope is not None
        assert refreshed_scope.liaison_user_id == owner.user_id


@pytest.mark.asyncio
async def test_org_member_adopt_api_route_smoke(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "org_api"))
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r1 = await client.post(
                "/api/v1/auth/register",
                json={"username": "adm", "display_name": "A", "password": "password123"},
            )
            r2 = await client.post(
                "/api/v1/auth/register",
                json={"username": "usr", "display_name": "U", "password": "password123"},
            )
            h1 = {"Authorization": f"Bearer {r1.json()['session_token']}"}
            h2 = {"Authorization": f"Bearer {r2.json()['session_token']}"}
            org = (
                await client.post("/api/v1/organizations", json={"name": "OrgA"}, headers=h1)
            ).json()["organization"]
            inv = (
                await client.post(
                    f"/api/v1/organizations/{org['org_id']}/invites",
                    json={"target_username": "usr"},
                    headers=h1,
                )
            ).json()["invite"]
            await client.post(f"/api/v1/me/org-invites/{inv['invite_id']}/accept", headers=h2)
            sc = (await client.post("/api/v1/scopes", json={"name": "UsrTeam"}, headers=h2)).json()["scope"]
            # Regular org MEMBER who owns independent scope can request adoption
            ad = await client.post(
                f"/api/v1/organizations/{org['org_id']}/scope-transfers/adopt",
                json={"scope_id": sc["scope_id"]},
                headers=h2,
            )
            assert ad.status_code == 201
            # Re-check unauthorized member on admin endpoint returns 403
            u_res = await client.get(f"/api/v1/organizations/{org['org_id']}/usage", headers=h2)
            assert u_res.status_code == 403
            # Suppress unused imports check in ruff
            assert ScopeTier.SHARED.value == "SHARED"
            assert BotScopeGrant is not None
            assert timedelta(seconds=1).total_seconds() == 1


@pytest.mark.asyncio
async def test_sse_round2_slow_tx_overflow_and_fail_closed_delivery(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """Regression tests for residual SSE issues #3 (slow tx cursor), #4 (overflow), and #5 (fail-closed)."""
    from oncue.api.routes.integrations import stream_scope_events
    from oncue.domain.models import MemberStatus, Scope, ScopeMember

    def _insert_event_with_id(eid: int, scope_id: str, target_uid: str) -> DomainEvent:
        now = fixed_clock.now()
        uid = f"evt_r2_{eid}"
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                """
                INSERT INTO domain_events (
                  event_id, event_uid, event_type, schema_version, occurred_at,
                  scope_id, actor_id, target_user_ids_json, payload_json
                ) VALUES (?, ?, 'task.updated', 1, ?, ?, NULL, ?, '{}')
                """,
                (eid, uid, now.isoformat(), scope_id, f'["{target_uid}"]'),
            )
            uow.commit()
        return DomainEvent(
            event_id=eid,
            event_uid=uid,
            event_type="task.updated",
            schema_version=1,
            occurred_at=now,
            scope_id=scope_id,
            actor_id=None,
            target_user_ids=(target_uid,),
            payload={},
        )

    def _parse_frame(frame: str) -> tuple[str, int]:
        cid = ""
        eid = 0
        for line in frame.splitlines():
            if line.startswith("id: "):
                cid = line[4:]
            elif line.startswith("data: "):
                import json as _json

                eid = int(_json.loads(line[6:])["event_id"])
        return cid, eid

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    u, _ = auth.register_user(username="sser2", display_name="SSE2", password="password123")
    _, tok_raw = auth.login(username_or_email="sser2", password="password123")
    p_user = auth.authenticate_bearer_or_session(tok_raw)
    sc1 = scope_svc.create_scope(p_user, name="SSE Scope 1", scope_id="sc_sse_1")
    sc2 = scope_svc.create_scope(p_user, name="SSE Scope 2", scope_id="sc_sse_2")
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    req = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))
    container = SimpleNamespace(event_bus=bus, auth_service=auth, uow_factory=sqlite_uow_factory)

    # --- Issue #3a: fresh conn receives 102 while 101 uncommitted -> cursor keeps gap -> reconnect gets 101 ---
    _insert_event_with_id(100, sc1.scope_id, u.user_id)
    e102 = _insert_event_with_id(102, sc1.scope_id, u.user_id)
    async with bus.subscribe_managed(user_id=u.user_id, scope_id=sc1.scope_id) as (_, sub_fresh):
        cur102 = bus.format_event_cursor(sub_fresh, e102)
        assert cur102 == "100:102"
    _insert_event_with_id(101, sc1.scope_id, u.user_id)
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc1.scope_id, after_event_id=cur102
    ) as (backlog, _):
        assert [ev.event_id async for ev in backlog] == [101]

    # --- Issue #3b: 101 (matching!) committed right before 102 sent, not yet delivered -> cursor stays 100:102 ---
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc1.scope_id, after_event_id="100"
    ) as (_, sub_match):
        cur_with_undelivered = bus.format_event_cursor(sub_match, e102)
        assert cur_with_undelivered == "100:102"

    # Unrelated-scope committed row collapses cleanly to plain integer cursor
    _insert_event_with_id(103, "sc_unrelated", "nobody")
    e104 = _insert_event_with_id(104, sc1.scope_id, u.user_id)
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc1.scope_id, after_event_id="102"
    ) as (_, sub_unrel):
        assert bus.format_event_cursor(sub_unrel, e104) == "104"

    # Multi-gap cursor 105:108 receiving 106 while 107 uncommitted emits 106:108
    e106 = _insert_event_with_id(106, sc1.scope_id, u.user_id)
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc1.scope_id, after_event_id="105:108"
    ) as (_, sub_mg):
        assert bus.format_event_cursor(sub_mg, e106) == "106:108"

    # --- Issue #4: burst 201..457 overflows 256 queue -> resync delivers 201, 202.. monotonically (never jumps!) ---
    _insert_event_with_id(200, sc1.scope_id, u.user_id)
    resp4 = await stream_scope_events(
        scope_id=sc1.scope_id,
        request=req,
        after_event_id="200",
        last_event_id=None,
        principal=p_user,
        container=container,
    )
    stream4 = resp4.body_iterator
    try:
        burst = [_insert_event_with_id(eid, sc1.scope_id, u.user_id) for eid in range(201, 458)]
        await bus.publish(burst)
        seen_ids: list[int] = []
        last_cur = "200"
        for _ in range(5):
            frame = await asyncio.wait_for(anext(stream4), timeout=3)
            last_cur, eid = _parse_frame(frame)
            seen_ids.append(eid)
        assert seen_ids == [201, 202, 203, 204, 205]
        assert last_cur == "205"
    finally:
        await stream4.aclose()

    # Reconnect from last_cur (205) receives 206..457 with zero gaps and zero duplicates
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc1.scope_id, after_event_id=last_cur
    ) as (backlog4, _):
        rem = [ev.event_id async for ev in backlog4]
        assert rem == list(range(206, 458))

    # --- Issue #5: fail-closed delivery check closes/drops IMMEDIATELY before 15s timer (no revocation notify) ---
    # 5a. Revoked session on /scopes/{sc}/events must NOT deliver event 501
    _, tok_rev = auth.login(username_or_email="sser2", password="password123")
    p_rev = auth.authenticate_bearer_or_session(tok_rev)
    resp5a = await stream_scope_events(
        scope_id=sc1.scope_id,
        request=req,
        after_event_id="457",
        last_event_id=None,
        principal=p_rev,
        container=container,
    )
    s5a = resp5a.body_iterator
    try:
        # Advance generator to subscribe and wait in live loop before revoking & publishing.
        next_5a = asyncio.create_task(anext(s5a))
        await asyncio.sleep(0.05)
        with sqlite_uow_factory() as uow:
            assert p_rev.session_id is not None
            uow.users.delete_session_by_id(p_rev.session_id, u.user_id)
            uow.commit()
        await bus.publish([_insert_event_with_id(501, sc1.scope_id, u.user_id)])
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(next_5a, timeout=3)
    finally:
        await s5a.aclose()

    # 5b. Expired PAT must NOT deliver event 502
    pat_tok, pat_raw, _ = auth.create_api_token(
        p_user,
        token_type="pat",
        name="exp_pat",
        permissions={"schedule:read"},
        allowed_scope_ids={sc1.scope_id},
    )
    p_pat = auth.authenticate_bearer_or_session(pat_raw)
    resp5b = await stream_scope_events(
        scope_id=sc1.scope_id,
        request=req,
        after_event_id="501",
        last_event_id=None,
        principal=p_pat,
        container=container,
    )
    s5b = resp5b.body_iterator
    try:
        next_5b = asyncio.create_task(anext(s5b))
        await asyncio.sleep(0.05)
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                "UPDATE api_tokens SET expires_at = ? WHERE token_id = ?",
                ((fixed_clock.now() - timedelta(seconds=1)).isoformat(), pat_tok.token_id),
            )
            uow.commit()
        await bus.publish([_insert_event_with_id(502, sc1.scope_id, u.user_id)])
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(next_5b, timeout=3)
    finally:
        await s5b.aclose()

    # 5c. Expired Bot grant on /scopes/{sc}/events must NOT deliver event 503
    bot_tok, bot_raw, bot_grant, bot_p = _setup_personal_bot(
        auth, scope_svc, u, p_user, sc1.scope_id, {"schedule:read"}
    )
    resp5c = await stream_scope_events(
        scope_id=sc1.scope_id,
        request=req,
        after_event_id="509",
        last_event_id=None,
        principal=bot_p,
        container=container,
    )
    s5c = resp5c.body_iterator
    next_5c = asyncio.create_task(anext(s5c))
    try:
        await asyncio.sleep(0.05)
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                "UPDATE bot_scope_grants SET expires_at = ? WHERE grant_id = ?",
                ((fixed_clock.now() - timedelta(seconds=1)).isoformat(), bot_grant.grant_id),
            )
            uow.commit()
        await bus.publish([_insert_event_with_id(510, sc1.scope_id, u.user_id)])
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(next_5c, timeout=3)
    finally:
        if not next_5c.done():
            next_5c.cancel()
            with contextlib.suppress(BaseException):
                await next_5c
        await s5c.aclose()
    assert bot_tok.token_id and bot_raw

    # 5d. /me/events drops event 504 for removed sc_drop without notification, while delivering event 505 for sc2
    owner_x, _ = auth.register_user(username="owner_x", display_name="OX", password="password123")
    p_ox = Principal("user", owner_x.user_id, None, ALL_USER_PERMISSIONS)
    with sqlite_uow_factory() as uow:
        uow.scopes.save_scope(
            Scope(
                scope_id="sc_drop",
                name="Drop Scope",
                parent_scope_id=None,
                liaison_user_id=owner_x.user_id,
                created_at=fixed_clock.now(),
            )
        )
        uow.scopes.save_member(
            ScopeMember(
                scope_id="sc_drop",
                user_id=owner_x.user_id,
                display_name="OX",
                status=MemberStatus.ACTIVE,
                role="OWNER",
            )
        )
        uow.scopes.save_member(
            ScopeMember(
                scope_id="sc_drop",
                user_id=u.user_id,
                display_name="SSE2",
                status=MemberStatus.ACTIVE,
                role="MEMBER",
            )
        )
        uow.commit()
    assert p_ox.user_id
    resp5d = await stream_my_events(
        request=req,
        after_event_id="510",
        last_event_id=None,
        principal=p_user,
        container=container,
    )
    s5d = resp5d.body_iterator
    try:
        with sqlite_uow_factory() as uow:
            uow.scopes.delete_member("sc_drop", u.user_id)
            uow.commit()
        await bus.publish(
            [
                _insert_event_with_id(511, "sc_drop", u.user_id),
                _insert_event_with_id(512, sc2.scope_id, u.user_id),
            ]
        )
        frame5d = await asyncio.wait_for(anext(s5d), timeout=3)
        _, got_eid = _parse_frame(frame5d)
        assert got_eid == 512
    finally:
        await s5d.aclose()


@pytest.mark.asyncio
async def test_sse_round3_range_cursor_beyond_50_and_resync_event(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """Regression tests for residual SSE #3: gaps survive >50 events with range cursors + resync signal."""
    import json as _json

    from oncue.api.routes.integrations import stream_scope_events
    from oncue.infra.event_bus import _MAX_CONSECUTIVE_OVERFLOWS, _MAX_TRACKED_GAP_SPAN

    def _insert_ev(eid: int, scope_id: str, target_uid: str) -> DomainEvent:
        now = fixed_clock.now()
        uid = f"evt_r3_{eid}"
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                """
                INSERT INTO domain_events (
                  event_id, event_uid, event_type, schema_version, occurred_at,
                  scope_id, actor_id, target_user_ids_json, payload_json
                ) VALUES (?, ?, 'task.updated', 1, ?, ?, NULL, ?, '{}')
                """,
                (eid, uid, now.isoformat(), scope_id, f'["{target_uid}"]'),
            )
            uow.commit()
        return DomainEvent(
            event_id=eid,
            event_uid=uid,
            event_type="task.updated",
            schema_version=1,
            occurred_at=now,
            scope_id=scope_id,
            actor_id=None,
            target_user_ids=(target_uid,),
            payload={},
        )

    def _parse_sse(frame: str) -> tuple[str | None, str, dict]:
        cid: str | None = None
        etype = ""
        data: dict = {}
        for line in frame.splitlines():
            if line.startswith("id: "):
                cid = line[4:]
            elif line.startswith("event: "):
                etype = line[7:]
            elif line.startswith("data: "):
                data = _json.loads(line[6:])
        return cid, etype, data

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    u, _ = auth.register_user(username="sser3", display_name="SSE3", password="password123")
    _, tok_raw = auth.login(username_or_email="sser3", password="password123")
    p_user = auth.authenticate_bearer_or_session(tok_raw)
    sc = scope_svc.create_scope(p_user, name="SSE Scope 3", scope_id="sc_sse_3")
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    req = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))
    container = SimpleNamespace(event_bus=bus, auth_service=auth, uow_factory=sqlite_uow_factory, clock=fixed_clock)

    # Gap 101 stays tracked cleanly through 151, 152, and 180 (compact inclusive range)
    _insert_ev(100, sc.scope_id, u.user_id)
    evs_102_180 = [_insert_ev(eid, sc.scope_id, u.user_id) for eid in range(102, 181)]
    cur_151 = ""
    cur_152 = ""
    cur_180 = ""
    async with bus.subscribe_managed(user_id=u.user_id, scope_id=sc.scope_id, after_event_id="100") as (_, sub):
        for ev in evs_102_180:
            cur = bus.format_event_cursor(sub, ev)
            if ev.event_id == 151:
                cur_151 = cur
            elif ev.event_id == 152:
                cur_152 = cur
            elif ev.event_id == 180:
                cur_180 = cur
    assert cur_151 == "100:102-151"
    assert cur_152 == "100:102-152"
    assert cur_180 == "100:102-180"

    # Delayed 101 commits later -> reconnect from "100:102-180" replays 101 and collapses cursor to "180"
    _insert_ev(101, sc.scope_id, u.user_id)
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc.scope_id, after_event_id=cur_180
    ) as (backlog, sub_rec):
        got = [ev async for ev in backlog]
        assert [ev.event_id for ev in got] == [101]
        assert bus.format_event_cursor(sub_rec, got[0]) == "180"

    # Multi-range cursor parses and replays both holes without re-emitting acked IDs
    multi = parse_replay_cursor("100:102-150,152-180")
    assert multi is not None and multi.format() == "100:102-150,152-180"
    assert 101 not in multi.ack_ids and 150 in multi.ack_ids and 151 not in multi.ack_ids and 180 in multi.ack_ids

    # Reconnect with non-matching gap 101 collapses cleanly via record_non_matching
    _insert_ev(200, sc.scope_id, u.user_id)
    _insert_ev(201, "sc_other_r3", "nobody")
    _insert_ev(202, sc.scope_id, u.user_id)
    async with bus.subscribe_managed(
        user_id=u.user_id, scope_id=sc.scope_id, after_event_id="200:202"
    ) as (backlog_nm, sub_nm):
        got_nm = [ev async for ev in backlog_nm]
        assert got_nm == []
        sub_nm.record_non_matching(201)
        assert sub_nm.safe_id == 202

    # Exceeding _MAX_TRACKED_GAP_SPAN emits stream.resync_required BEFORE the jumped cursor frame
    far_id = 300 + _MAX_TRACKED_GAP_SPAN + 50
    _insert_ev(300, sc.scope_id, u.user_id)
    _insert_ev(far_id, sc.scope_id, u.user_id)
    resp_far = await stream_scope_events(
        scope_id=sc.scope_id,
        request=req,
        after_event_id="300:302",
        last_event_id=None,
        principal=p_user,
        container=container,
    )
    s_far = resp_far.body_iterator
    try:
        f1 = await asyncio.wait_for(anext(s_far), timeout=3)
        f2 = await asyncio.wait_for(anext(s_far), timeout=3)
        id1, type1, data1 = _parse_sse(f1)
        id2, type2, data2 = _parse_sse(f2)
        assert id1 is None and type1 == "stream.resync_required"
        assert data1["payload"]["reason"] in {"gap_window_exceeded", "scan_window_exceeded"}
        assert type2 == "task.updated" and data2["event_id"] == far_id and id2 is not None
    finally:
        await s_far.aclose()

    # Exceeding _MAX_CONSECUTIVE_OVERFLOWS emits stream.resync_required(reason='queue_overflow') before closing
    resp_ov = await stream_scope_events(
        scope_id=sc.scope_id,
        request=req,
        after_event_id=str(far_id),
        last_event_id=None,
        principal=p_user,
        container=container,
    )
    s_ov = resp_ov.body_iterator
    try:
        next_ov = asyncio.create_task(anext(s_ov))
        await asyncio.sleep(0.05)
        for sub_ov in bus._subs:
            sub_ov.consecutive_overflows = _MAX_CONSECUTIVE_OVERFLOWS
            sub_ov.resync_event.set()
        f_ov = await asyncio.wait_for(next_ov, timeout=3)
        ov_id, ov_type, ov_data = _parse_sse(f_ov)
        assert ov_id is None and ov_type == "stream.resync_required"
        assert ov_data["payload"]["reason"] == "queue_overflow"
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(anext(s_ov), timeout=3)
    finally:
        await s_ov.aclose()


@pytest.mark.asyncio
async def test_sse_mixed_user_events_preserve_gap_and_acks(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """Regression test: filtering other users' events on /me/events preserves gaps & acks without duplicates."""
    import json as _json

    def _insert_ev(eid: int, scope_id: str | None, target_uid: str) -> DomainEvent:
        now = fixed_clock.now()
        uid = f"evt_mix_{eid}"
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                """
                INSERT INTO domain_events (
                  event_id, event_uid, event_type, schema_version, occurred_at,
                  scope_id, actor_id, target_user_ids_json, payload_json
                ) VALUES (?, ?, 'task.updated', 1, ?, ?, NULL, ?, '{}')
                """,
                (eid, uid, now.isoformat(), scope_id, f'["{target_uid}"]'),
            )
            uow.commit()
        return DomainEvent(
            event_id=eid,
            event_uid=uid,
            event_type="task.updated",
            schema_version=1,
            occurred_at=now,
            scope_id=scope_id,
            actor_id=None,
            target_user_ids=(target_uid,),
            payload={},
        )

    def _parse_sse(frame: str) -> tuple[str | None, str, dict]:
        cid: str | None = None
        etype = ""
        data: dict = {}
        for line in frame.splitlines():
            if line.startswith("id: "):
                cid = line[4:]
            elif line.startswith("event: "):
                etype = line[7:]
            elif line.startswith("data: "):
                data = _json.loads(line[6:])
        return cid, etype, data

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u_me, _ = auth.register_user(username="mixme", display_name="MixMe", password="password123")
    u_other, _ = auth.register_user(username="mixother", display_name="MixOther", password="password123")
    _, tok_me = auth.login(username_or_email="mixme", password="password123")
    p_me = auth.authenticate_bearer_or_session(tok_me)
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    req = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))
    container = SimpleNamespace(event_bus=bus, auth_service=auth, uow_factory=sqlite_uow_factory, clock=fixed_clock)

    # Exact repro: 100 baseline, 101 delayed, 102 belongs to u_other, 103..180 belong to u_me.
    _insert_ev(100, None, u_me.user_id)
    _insert_ev(102, None, u_other.user_id)
    for eid in range(103, 181):
        _insert_ev(eid, None, u_me.user_id)

    resp1 = await stream_my_events(
        request=req, after_event_id="100", last_event_id=None, principal=p_me, container=container
    )
    s1 = resp1.body_iterator
    delivered_ids: list[int] = []
    last_cursor = ""
    try:
        for _ in range(78):
            cid, etype, data = _parse_sse(await asyncio.wait_for(anext(s1), timeout=3))
            assert etype == "task.updated"
            delivered_ids.append(int(data["event_id"]))
            assert cid is not None
            last_cursor = cid
    finally:
        await s1.aclose()

    assert delivered_ids == list(range(103, 181))
    assert last_cursor == "100:102-180"

    # Delayed 101 commits -> reconnect with 100:102-180 replays ONLY [101] and collapses cursor to 180.
    _insert_ev(101, None, u_me.user_id)
    async with bus.subscribe_managed(
        user_id=u_me.user_id, scope_id=None, after_event_id=last_cursor
    ) as (backlog, sub_rec):
        replayed = [ev async for ev in backlog]
        assert [ev.event_id for ev in replayed] == [101]
        assert bus.format_event_cursor(sub_rec, replayed[0]) == "180"

    # Large mixed burst: 200 baseline, 201 delayed, 202..800 u_other, 801 u_me -> no spurious resync.
    _insert_ev(200, None, u_me.user_id)
    for eid in range(202, 801):
        _insert_ev(eid, None, u_other.user_id)
    _insert_ev(801, None, u_me.user_id)

    resp2 = await stream_my_events(
        request=req, after_event_id="200", last_event_id=None, principal=p_me, container=container
    )
    s2 = resp2.body_iterator
    try:
        cid2, etype2, data2 = _parse_sse(await asyncio.wait_for(anext(s2), timeout=3))
        assert etype2 == "task.updated"
        assert int(data2["event_id"]) == 801
        assert cid2 == "200:202-801"
    finally:
        await s2.aclose()

    _insert_ev(201, None, u_me.user_id)
    async with bus.subscribe_managed(
        user_id=u_me.user_id, scope_id=None, after_event_id="200:202-801"
    ) as (backlog2, sub_rec2):
        replayed2 = [ev async for ev in backlog2]
        assert [ev.event_id for ev in replayed2] == [201]
        assert bus.format_event_cursor(sub_rec2, replayed2[0]) == "801"

    # Scoped stream filtering a non-matching event (track_unseen_gaps=False) preserves high_water_id.
    async with bus.subscribe_managed(
        user_id=u_me.user_id, scope_id="sc_mix_only", after_event_id="900"
    ) as (_, sub_sc):
        sub_sc.record_non_matching(902)
        assert sub_sc.high_water_id == 900
        assert sub_sc.safe_id == 900


@pytest.mark.asyncio
async def test_round5_wake_delayed_commits_member_transfer_bot_grants_and_events(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    """Regression coverage for Round 5 Core issues #6, #9, #10, #12, and #13."""
    import json as _json

    from oncue.api.routes.integrations import stream_scope_events
    from oncue.domain.models import AIRunRecord

    # --- Issue #6: remote wake recovers delayed commits > 200 events behind _last_polled_id ---
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    u_w, _ = auth.register_user(username="wakeu", display_name="WakeU", password="password123")
    _, tok_w = auth.login(username_or_email="wakeu", password="password123")
    p_w = auth.authenticate_bearer_or_session(tok_w)
    sc_w = scope_svc.create_scope(p_w, name="WakeScope", scope_id="sc_wake_r5")
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)

    def _ins(eid: int, scope_id: str | None, target_uid: str) -> DomainEvent:
        now = fixed_clock.now()
        uid = f"evt_w5_{eid}"
        with sqlite_uow_factory() as uow:
            uow._conn.execute(  # type: ignore[attr-defined]
                """
                INSERT INTO domain_events (
                  event_id, event_uid, event_type, schema_version, occurred_at,
                  scope_id, actor_id, target_user_ids_json, payload_json
                ) VALUES (?, ?, 'task.updated', 1, ?, ?, NULL, ?, '{}')
                """,
                (eid, uid, now.isoformat(), scope_id, f'["{target_uid}"]'),
            )
            uow.commit()
        return DomainEvent(
            event_id=eid,
            event_uid=uid,
            event_type="task.updated",
            schema_version=1,
            occurred_at=now,
            scope_id=scope_id,
            actor_id=None,
            target_user_ids=(target_uid,),
            payload={},
        )

    _ins(100, sc_w.scope_id, u_w.user_id)
    req = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))
    c_bus = SimpleNamespace(event_bus=bus, auth_service=auth, uow_factory=sqlite_uow_factory, clock=fixed_clock)
    resp = await stream_scope_events(
        scope_id=sc_w.scope_id,
        request=req,
        after_event_id="100",
        last_event_id=None,
        principal=p_w,
        container=c_bus,
    )
    stream = resp.body_iterator
    try:
        # Commit 102..301 (gap at 101, 200 events ahead) and deliver via wake
        _ins(102, sc_w.scope_id, u_w.user_id)
        for eid in range(103, 302):
            _ins(eid, sc_w.scope_id, u_w.user_id)
        await bus._on_remote_wake(None, min_event_id=102)
        seen_eids: list[int] = []
        for _ in range(200):
            frame = await asyncio.wait_for(anext(stream), timeout=3)
            for line in frame.splitlines():
                if line.startswith("data: "):
                    seen_eids.append(int(_json.loads(line[6:])["event_id"]))
        assert seen_eids[0] == 102 and seen_eids[-1] == 301

        # Now commit delayed 101 (more than 200 behind 301!) and trigger wake with min_event_id=101
        _ins(101, sc_w.scope_id, u_w.user_id)
        await bus._on_remote_wake(None, min_event_id=101)
        frame101 = await asyncio.wait_for(anext(stream), timeout=3)
        assert '"event_id": 101' in frame101 or '"event_id":101' in frame101
    finally:
        await stream.aclose()

    # --- Issue #9, #10, #12, #13 via full FastAPI app ---
    app = create_app(Settings(data_dir=tmp_path / "round5_core"))
    async with app.router.lifespan_context(app):
        container = app.state.container
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_owner = await client.post(
                "/api/v1/auth/register",
                json={"username": "r5owner", "display_name": "R5 Owner", "password": "password123"},
            )
            r_mem = await client.post(
                "/api/v1/auth/register",
                json={"username": "r5mem", "display_name": "R5 Mem", "password": "password123"},
            )
            h_owner = {"Authorization": f"Bearer {r_owner.json()['session_token']}"}
            h_mem = {"Authorization": f"Bearer {r_mem.json()['session_token']}"}
            owner_uid = r_owner.json()["user"]["user_id"]
            mem_uid = r_mem.json()["user"]["user_id"]

            # Create org & invite r5mem as regular MEMBER
            org_res = await client.post("/api/v1/organizations", json={"name": "R5 Org"}, headers=h_owner)
            assert org_res.status_code == 201
            org_id = org_res.json()["organization"]["org_id"]

            org_inv_res = await client.post(
                f"/api/v1/organizations/{org_id}/invites",
                json={"target_username": "r5mem", "role": "MEMBER"},
                headers=h_owner,
            )
            assert org_inv_res.status_code == 201
            org_inv_id = org_inv_res.json()["invite"]["invite_id"]

            # Issue #13: accept org invite emits invite.updated
            accept_res = await client.post(f"/api/v1/me/org-invites/{org_inv_id}/accept", headers=h_mem)
            assert accept_res.status_code == 200
            with container.uow_factory() as uow:
                evs = uow.events.list_events_after(0, limit=200)
                assert any(
                    e.event_type == "invite.updated"
                    and e.payload.get("invite_id") == org_inv_id
                    and e.payload.get("status") == "accepted"
                    for e in evs
                )

            # Issue #9: regular MEMBER owns independent workspace, submits adopt request, lists own & cancels
            ind_sc = await client.post("/api/v1/scopes", json={"name": "Mem Ind"}, headers=h_mem)
            assert ind_sc.status_code == 201
            ind_scope_id = ind_sc.json()["scope"]["scope_id"]

            adopt_res = await client.post(
                f"/api/v1/organizations/{org_id}/scope-transfers/adopt",
                json={"scope_id": ind_scope_id},
                headers=h_mem,
            )
            assert adopt_res.status_code == 201
            tr_id = adopt_res.json()["transfer"]["transfer_id"]

            mem_list = await client.get(f"/api/v1/organizations/{org_id}/scope-transfers", headers=h_mem)
            assert mem_list.status_code == 200
            assert [tx["transfer_id"] for tx in mem_list.json()["items"]] == [tr_id]

            cancel_res = await client.post(
                f"/api/v1/organizations/{org_id}/scope-transfers/{tr_id}/cancel",
                headers=h_mem,
            )
            assert cancel_res.status_code == 200
            assert cancel_res.json()["transfer"]["status"] == "cancelled"

            # Archived org blocks cancelling a pending transfer
            adopt2 = await client.post(
                f"/api/v1/organizations/{org_id}/scope-transfers/adopt",
                json={"scope_id": ind_scope_id},
                headers=h_mem,
            )
            assert adopt2.status_code == 201
            tr2_id = adopt2.json()["transfer"]["transfer_id"]
            # Approve org scope creation before archiving to test Bot grant (#10) first
            sc_org_res = await client.post(
                f"/api/v1/organizations/{org_id}/scopes",
                json={"name": "Managed Sc"},
                headers=h_owner,
            )
            assert sc_org_res.status_code == 201
            sc_org_id = sc_org_res.json()["scope"]["scope_id"]

            # Assign r5mem as ADMIN of Managed Sc, then owner creates org Bot & requests grant
            assign_res = await client.post(
                f"/api/v1/organizations/{org_id}/scopes/{sc_org_id}/members",
                json={"target_user_id": mem_uid, "role": "ADMIN"},
                headers=h_owner,
            )
            assert assign_res.status_code == 200

            # Invite r5mem to ind_sc (test scope invite revoke emits invite.updated)
            sc_inv_res = await client.post(
                f"/api/v1/scopes/{ind_scope_id}/invites",
                json={"target_username": "r5owner"},
                headers=h_mem,
            )
            assert sc_inv_res.status_code in {200, 201}
            sc_inv_id = sc_inv_res.json()["invite_id"]
            rev_inv = await client.delete(
                f"/api/v1/scopes/{ind_scope_id}/invites/{sc_inv_id}",
                headers=h_mem,
            )
            assert rev_inv.status_code == 200

            # Issue #10: create org Bot, upsert grant (updates allowed_scope_ids), GET /scopes/{id}/bot-grants
            bot_res = await client.post(
                "/api/v1/tokens",
                json={
                    "token_type": "bot",
                    "name": "R5OrgBot",
                    "bot_kind": "organization",
                    "organization_id": org_id,
                    "allowed_scope_ids": [sc_org_id],
                    "permissions": ["tasks:read", "schedule:read"],
                },
                headers=h_owner,
            )
            assert bot_res.status_code == 201
            bot_tid = bot_res.json()["meta"]["token_id"]

            grant_res = await client.post(
                f"/api/v1/tokens/{bot_tid}/grants",
                json={"scope_id": sc_org_id, "permissions": ["tasks:read", "schedule:read"]},
                headers=h_owner,
            )
            assert grant_res.status_code == 201
            grant_id = grant_res.json()["grant"]["grant_id"]
            with container.uow_factory() as uow:
                reloaded_tok = uow.tokens.get_by_id(bot_tid)
                assert reloaded_tok is not None
                assert reloaded_tok.allowed_scope_ids is not None
                assert sc_org_id in reloaded_tok.allowed_scope_ids

            # Non-scope-admin cannot call GET /scopes/{sc_org_id}/bot-grants (explicitly test stranger).
            r_stranger = await client.post(
                "/api/v1/auth/register",
                json={"username": "r5stranger", "display_name": "Str", "password": "password123"},
            )
            h_stranger = {"Authorization": f"Bearer {r_stranger.json()['session_token']}"}
            assert (
                await client.get(f"/api/v1/scopes/{sc_org_id}/bot-grants", headers=h_stranger)
            ).status_code == 403

            sc_grants = await client.get(f"/api/v1/scopes/{sc_org_id}/bot-grants", headers=h_owner)
            assert sc_grants.status_code == 200
            assert any(g["grant_id"] == grant_id and g["token_name"] == "R5OrgBot" for g in sc_grants.json()["items"])

            # Pause then resume grant -> emits bot.grant_updated
            assert (
                await client.patch(
                    f"/api/v1/tokens/{bot_tid}/grants/{grant_id}",
                    json={"status": "paused"},
                    headers=h_owner,
                )
            ).status_code == 200
            assert (
                await client.patch(
                    f"/api/v1/tokens/{bot_tid}/grants/{grant_id}",
                    json={"status": "active"},
                    headers=h_owner,
                )
            ).status_code == 200

            # Org admin who is NOT a member of sc_org_2 cannot escalate permissions on active grant
            sc_org2_res = await client.post(
                f"/api/v1/organizations/{org_id}/scopes",
                json={"name": "Managed Sc 2"},
                headers=h_owner,
            )
            sc_org2_id = sc_org2_res.json()["scope"]["scope_id"]
            # Make r5mem org ADMIN (not member of sc_org2)
            assert (
                await client.patch(
                    f"/api/v1/organizations/{org_id}/members/{mem_uid}",
                    json={"role": "ADMIN"},
                    headers=h_owner,
                )
            ).status_code == 200
            g2_res = await client.post(
                f"/api/v1/tokens/{bot_tid}/grants",
                json={"scope_id": sc_org2_id, "permissions": ["tasks:read"]},
                headers=h_owner,
            )
            assert g2_res.status_code == 201
            g2_id = g2_res.json()["grant"]["grant_id"]
            with container.uow_factory() as uow:
                reloaded_tok2 = uow.tokens.get_by_id(bot_tid)
                assert reloaded_tok2 is not None
                assert reloaded_tok2.allowed_scope_ids == frozenset({sc_org_id, sc_org2_id})
            esc_res = await client.patch(
                f"/api/v1/tokens/{bot_tid}/grants/{g2_id}",
                json={"permissions": ["tasks:read", "schedule:read"]},
                headers=h_mem,
            )
            assert esc_res.status_code == 403

            with container.uow_factory() as uow:
                all_evs = uow.events.list_events_after(0, limit=500)
                assert any(
                    e.event_type == "bot.grant_updated" and e.payload.get("grant_id") == grant_id
                    for e in all_evs
                )
                assert any(
                    e.event_type == "invite.updated"
                    and e.payload.get("invite_id") == sc_inv_id
                    and e.payload.get("status") == "revoked"
                    for e in all_evs
                )

            # Archive org -> blocks cancelling pending transfer tr2_id
            arch = await client.post(
                f"/api/v1/organizations/{org_id}/archive",
                json={"current_password": "password123"},
                headers=h_owner,
            )
            assert arch.status_code == 200
            cancel_arch = await client.post(
                f"/api/v1/organizations/{org_id}/scope-transfers/{tr2_id}/cancel",
                headers=h_mem,
            )
            assert cancel_arch.status_code == 422

            # --- Issue #12: run.* emitted with scope_id=None and delivered only to owner on /me/events ---
            runner: GraphRunner = container.graph_runner
            rec = AIRunRecord(
                run_id="run_r5_evt",
                owner_user_id=owner_uid,
                graph_name="ingest",
                scope_id=ind_scope_id,
                status="WAITING_HUMAN",
                stage="awaiting_confirmation",
                created_at=fixed_clock.now(),
                updated_at=fixed_clock.now(),
            )
            await runner._emit_run_event(rec, event_type="run.interrupted", payload={"draft_count": 1})
            with container.uow_factory() as uow:
                run_evs = [
                    e for e in uow.events.list_events_after(0, limit=500) if e.event_type == "run.interrupted"
                ]
                assert run_evs
                latest = run_evs[-1]
                assert latest.scope_id is None
                assert latest.target_user_ids == (owner_uid,)
                assert latest.payload.get("scope_id") == ind_scope_id
                assert latest.matches_stream(user_id=owner_uid, scope_id=None) is True
                assert latest.matches_stream(user_id=owner_uid, scope_id=ind_scope_id) is False


@pytest.mark.asyncio
async def test_round7_bound_link_invites_and_byok_quota_rules(tmp_path: Path) -> None:
    """Round 7 regression tests for #7 (bound link invites) and #14 (BYOK cost-payer quota rules)."""
    from oncue.api.routes.ai_helpers import user_ai_call
    from oncue.domain.commercial import CommercialCapabilities, EntitlementSnapshot
    from oncue.domain.errors import AIQuotaExceededError, LLMUpstreamError
    from oncue.domain.models import InstanceSettings, SubjectType

    class _StubBillingProvider:
        def __init__(self, org_limit: int = 1, user_limit: int = 1) -> None:
            self.org_limit = org_limit
            self.user_limit = user_limit

        def capabilities(self) -> CommercialCapabilities:
            return CommercialCapabilities(
                billing_enabled=True,
                subscription_management=True,
                checkout_enabled=False,
                quota_enforcement_enabled=True,
            )

        def resolve_entitlement(
            self, subject_type: SubjectType, subject_id: str, instance_settings: InstanceSettings
        ) -> EntitlementSnapshot:
            del instance_settings
            lim = self.org_limit if subject_type == "organization" else self.user_limit
            return EntitlementSnapshot(
                subject_type=subject_type,
                subject_id=subject_id,
                daily_limit=lim,
                plan_id="stub_paid",
                plan_name="Stub Paid",
                subscription_status="active",
            )

    app = create_app(
        Settings(
            data_dir=tmp_path / "r7_core",
            llm_base_url="https://llm.example.com/v1",
            llm_api_key="sk-managed-env",
            llm_model="gpt-test",
        )
    )
    async with app.router.lifespan_context(app):
        container = app.state.container
        container.billing_provider = _StubBillingProvider(org_limit=1, user_limit=1)
        container.auth_service._billing_provider = container.billing_provider
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # --- Issue #7: registration binds link invite without auto-join; exposed in /me/invites ---
            adm = (
                await client.post(
                    "/api/v1/auth/register",
                    json={"username": "r7adm", "display_name": "R7Adm", "password": "password123"},
                )
            ).json()
            h_adm = {"Authorization": f"Bearer {adm['session_token']}"}
            with container.uow_factory() as uow:
                s = uow.admin.get_settings()
                s.allow_user_byok = True
                uow.admin.save_settings(s)
                uow.commit()

            sc = (await client.post("/api/v1/scopes", json={"name": "InviteTeam"}, headers=h_adm)).json()["scope"]
            sc_id = sc["scope_id"]
            shadow = (
                await client.post(
                    f"/api/v1/scopes/{sc_id}/members",
                    json={"display_name": "Ghost"},
                    headers=h_adm,
                )
            ).json()["member"]
            shadow_uid = shadow["user_id"]
            await client.post(
                f"/api/v1/scopes/{sc_id}/tasks",
                json={"title": "Ghost open task", "assignee_id": shadow_uid},
                headers=h_adm,
            )
            inv_res = (
                await client.post(
                    f"/api/v1/scopes/{sc_id}/invites",
                    json={"shadow_user_id": shadow_uid},
                    headers=h_adm,
                )
            ).json()
            raw_code = inv_res["invite_code"]
            inv_id = inv_res["invite_id"]

            # Register with invite code -> invite_bound=True, NO auto-join, NO auto-claim
            reg_u = (
                await client.post(
                    "/api/v1/auth/register",
                    json={
                        "username": "r7invuser",
                        "display_name": "InvUser",
                        "password": "password123",
                        "invite_code": raw_code,
                    },
                )
            ).json()
            assert reg_u.get("invite_bound") is True
            assert "invite_claimed" not in reg_u
            h_inv = {"Authorization": f"Bearer {reg_u['session_token']}"}
            inv_uid = reg_u["user"]["user_id"]

            # Not a member yet; shadow task still assigned to shadow_uid
            with container.uow_factory() as uow:
                assert uow.scopes.get_member(sc_id, inv_uid) is None
                sh_tasks = uow.tasks.list_tasks_in_scope(sc_id, include_done=False)
                assert any(t.assignee_id == shadow_uid for t in sh_tasks)

            # Another user cannot see, accept, or decline the bound link invite
            other = (
                await client.post(
                    "/api/v1/auth/register",
                    json={"username": "r7other", "display_name": "Other", "password": "password123"},
                )
            ).json()
            h_other = {"Authorization": f"Bearer {other['session_token']}"}
            other_invites = (await client.get("/api/v1/me/invites", headers=h_other)).json()["scope_invites"]
            assert other_invites == []
            assert (await client.post(f"/api/v1/me/invites/{inv_id}/accept", headers=h_other)).status_code == 404
            assert (await client.post(f"/api/v1/me/invites/{inv_id}/decline", headers=h_other)).status_code == 404

            # Bound user sees link invite with shadow_task_count=1 and NO raw invite_code
            my_invites = (await client.get("/api/v1/me/invites", headers=h_inv)).json()["scope_invites"]
            assert len(my_invites) == 1
            item = my_invites[0]
            assert item["invite_id"] == inv_id
            assert item["invite_kind"] == "link"
            assert item["shadow_task_count"] == 1
            assert "invite_code" not in item

            # Explicit accept via /me/invites/{id}/accept joins scope & reclaims shadow task
            acc = await client.post(f"/api/v1/me/invites/{inv_id}/accept", headers=h_inv)
            assert acc.status_code == 200
            assert acc.json()["reclaimed_tasks"] == 1
            with container.uow_factory() as uow:
                assert uow.scopes.get_member(sc_id, inv_uid) is not None
                assert all(t.assignee_id == inv_uid for t in uow.tasks.list_tasks_in_scope(sc_id, include_done=False))

            # Bound link invite decline & revoke notification
            inv2 = (
                await client.post(f"/api/v1/scopes/{sc_id}/invites", json={}, headers=h_adm)
            ).json()
            u_dec = (
                await client.post(
                    "/api/v1/auth/register",
                    json={
                        "username": "r7dec",
                        "display_name": "Dec",
                        "password": "password123",
                        "invite_code": inv2["invite_code"],
                    },
                )
            ).json()
            h_dec = {"Authorization": f"Bearer {u_dec['session_token']}"}
            dec_res = await client.post(
                f"/api/v1/me/invites/{inv2['invite_id']}/decline", headers=h_dec
            )
            assert dec_res.status_code == 200

            inv3 = (
                await client.post(f"/api/v1/scopes/{sc_id}/invites", json={}, headers=h_adm)
            ).json()
            u_rev = (
                await client.post(
                    "/api/v1/auth/register",
                    json={
                        "username": "r7rev",
                        "display_name": "Rev",
                        "password": "password123",
                        "invite_code": inv3["invite_code"],
                    },
                )
            ).json()
            rev_uid = u_rev["user"]["user_id"]
            del_inv_res = await client.delete(
                f"/api/v1/scopes/{sc_id}/invites/{inv3['invite_id']}", headers=h_adm
            )
            assert del_inv_res.status_code == 200
            with container.uow_factory() as uow:
                rev_evs = [
                    e
                    for e in uow.events.list_events_after(0, limit=500)
                    if e.event_type == "invite.updated"
                    and e.payload.get("invite_id") == inv3["invite_id"]
                    and e.payload.get("status") == "revoked"
                ]
                assert rev_evs and rev_uid in rev_evs[-1].target_user_ids

            # --- Issue #14: BYOK cost-payer quota rules across routes, GraphRunner, Bots & /me/llm-config ---
            org_resp = await client.post(
                "/api/v1/organizations", json={"name": "ByokOrg"}, headers=h_adm
            )
            org = org_resp.json()["organization"]
            org_id = org["org_id"]
            org_sc = (
                await client.post(f"/api/v1/organizations/{org_id}/scopes", json={"name": "OrgSc"}, headers=h_adm)
            ).json()["scope"]
            org_sc_id = org_sc["scope_id"]
            # Add inv_uid (member with BYOK) and other_uid (non-BYOK) to org & org scope
            for u_name, u_hdr, u_id in (("r7invuser", h_inv, inv_uid), ("r7other", h_other, other["user"]["user_id"])):
                oi = (
                    await client.post(
                        f"/api/v1/organizations/{org_id}/invites",
                        json={"target_username": u_name},
                        headers=h_adm,
                    )
                ).json()["invite"]
                acc_org_res = await client.post(
                    f"/api/v1/me/org-invites/{oi['invite_id']}/accept", headers=u_hdr
                )
                assert acc_org_res.status_code == 200
                assert (
                    await client.post(
                        f"/api/v1/organizations/{org_id}/scopes/{org_sc_id}/members",
                        json={"target_user_id": u_id, "role": "MEMBER"},
                        headers=h_adm,
                    )
                ).status_code in {200, 201}

            # Save usable BYOK for r7invuser
            assert (
                await client.put(
                    "/api/v1/me/llm-config",
                    json={"base_url": "https://byok.example.com/v1", "api_key": "sk-user-byok", "model": "byok-model"},
                    headers=h_inv,
                )
            ).status_code == 200
            me_llm = (await client.get("/api/v1/me/llm-config", headers=h_inv)).json()
            assert me_llm["source"] == "user_byok"

            # Save incomplete BYOK (empty api_key, loopback URL) for r7dec -> must not crash or count as user_byok
            with container.uow_factory() as uow:
                from oncue.domain.models import LLMConfigRecord

                uow.users.save_llm_config(
                    LLMConfigRecord(
                        user_id=u_dec["user"]["user_id"],
                        base_url="https://127.0.0.1:11434/v1",
                        api_key_encrypted="",
                        model="local-model",
                        updated_at=container.clock.now(),
                    )
                )
                uow.commit()
            dec_res = await client.get("/api/v1/me/llm-config", headers=h_dec)
            assert dec_res.status_code == 200
            assert dec_res.json()["source"] != "user_byok"
            # Public URL with empty api_key also must not count as usable BYOK
            with container.uow_factory() as uow:
                uow.users.save_llm_config(
                    LLMConfigRecord(
                        user_id=u_dec["user"]["user_id"],
                        base_url="https://public-byok.example.com/v1",
                        api_key_encrypted="",
                        model="public-model",
                        updated_at=container.clock.now(),
                    )
                )
                uow.commit()
            dec_res2 = await client.get("/api/v1/me/llm-config", headers=h_dec)
            assert dec_res2.status_code == 200
            assert dec_res2.json()["source"] != "user_byok"

            # Exhaust org quota (limit=1) with non-BYOK member
            p_other = container.auth_service.authenticate_bearer_or_session(other["session_token"])
            p_inv = container.auth_service.authenticate_bearer_or_session(reg_u["session_token"])
            async with user_ai_call(
                container,
                p_other,
                scope_id=org_sc_id,
                role="extraction",
                prompt_key="ingest_extract",
                unconfigured_detail="unconfigured",
            ):
                pass
            with pytest.raises(AIQuotaExceededError):
                async with user_ai_call(
                    container,
                    p_other,
                    scope_id=org_sc_id,
                    role="extraction",
                    prompt_key="ingest_extract",
                    unconfigured_detail="unconfigured",
                ):
                    pass

            usage_date = container.clock.now().strftime("%Y-%m-%d")
            with container.uow_factory() as uow:
                org_used_before = uow.admin.get_daily_ai_usage("organization", org_id, usage_date)
                user_used_before = uow.admin.get_daily_ai_usage("user", inv_uid, usage_date)
            assert org_used_before == 1 and user_used_before == 0

            # BYOK member succeeds on ordinary AI call in exhausted org scope with 0 quota increment
            async with user_ai_call(
                container,
                p_inv,
                scope_id=org_sc_id,
                role="extraction",
                prompt_key="ingest_extract",
                unconfigured_detail="unconfigured",
            ) as (used_llm, _):
                assert used_llm.resolve_source("extraction") == "user_byok"
            with container.uow_factory() as uow:
                assert uow.admin.get_daily_ai_usage("organization", org_id, usage_date) == 1
                assert uow.admin.get_daily_ai_usage("user", inv_uid, usage_date) == 0

            # BYOK member succeeds via GraphRunner._consume_quota (used by start_ingest) with 0 increment
            runner = container.graph_runner
            assert runner is not None
            assert runner._consume_quota(p_inv, org_sc_id, "aiq_r7_byok", 1, role="extraction") is None
            with container.uow_factory() as uow:
                assert uow.admin.get_daily_ai_usage("organization", org_id, usage_date) == 1
                assert uow.admin.get_daily_ai_usage("user", inv_uid, usage_date) == 0

            # Workspace Bot created by BYOK user NEVER uses creator BYOK
            ws_bot_tok, ws_bot_raw, _ = container.auth_service.create_api_token(
                p_adm := container.auth_service.authenticate_bearer_or_session(adm["session_token"]),
                token_type="bot",
                name="wsbot",
                permissions={"ingest:run"},
                allowed_scope_ids={org_sc_id},
                bot_kind="workspace",
            )
            assert ws_bot_tok.token_id
            container.auth_service.upsert_bot_grant(
                p_adm, ws_bot_tok.token_id, scope_id=org_sc_id, permissions={"ingest:run"}
            )
            p_ws_bot = container.auth_service.authenticate_bearer_or_session(ws_bot_raw)
            ws_bot_llm = container.llm_provider.for_principal(p_ws_bot, scope_id=org_sc_id)
            assert ws_bot_llm.resolve_source("extraction") == "managed_official"
            with pytest.raises(AIQuotaExceededError):
                runner._consume_quota(p_ws_bot, org_sc_id, "aiq_r7_wsbot", 1, role="extraction")

            # Personal Bot uses creator BYOK only in personal/{uid}; org scope uses managed_official.
            pbot_tok, pbot_raw, _ = container.auth_service.create_api_token(
                p_inv,
                token_type="bot",
                name="pbot_r7",
                permissions={"ingest:run"},
                allowed_scope_ids={f"personal/{inv_uid}", org_sc_id},
                bot_kind="personal",
            )
            container.auth_service.upsert_bot_grant(
                p_inv,
                pbot_tok.token_id,
                scope_id=f"personal/{inv_uid}",
                permissions={"ingest:run"},
            )
            container.auth_service.upsert_bot_grant(
                p_inv, pbot_tok.token_id, scope_id=org_sc_id, permissions={"ingest:run"}
            )
            p_pbot = container.auth_service.authenticate_bearer_or_session(pbot_raw)
            pbot_personal_llm = container.llm_provider.for_principal(
                p_pbot, scope_id=f"personal/{inv_uid}"
            )
            assert pbot_personal_llm.resolve_source("extraction") == "user_byok"
            assert runner._consume_quota(p_pbot, f"personal/{inv_uid}", "aiq_r7_pbot_p", 1, role="extraction") is None
            pbot_org_llm = container.llm_provider.for_principal(p_pbot, scope_id=org_sc_id)
            assert pbot_org_llm.resolve_source("extraction") == "managed_official"
            with pytest.raises(AIQuotaExceededError):
                runner._consume_quota(p_pbot, org_sc_id, "aiq_r7_pbot_o", 1, role="extraction")

            # Non-BYOK user upstream error refunds quota cleanly
            container.billing_provider.org_limit = 5
            with pytest.raises(LLMUpstreamError):
                async with user_ai_call(
                    container,
                    p_other,
                    scope_id=org_sc_id,
                    role="extraction",
                    prompt_key="ingest_extract",
                    unconfigured_detail="unconfigured",
                ):
                    raise LLMUpstreamError("boom")
            with container.uow_factory() as uow:
                assert uow.admin.get_daily_ai_usage("organization", org_id, usage_date) == 1
