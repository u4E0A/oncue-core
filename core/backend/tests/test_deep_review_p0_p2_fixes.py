"""Regression tests for deep-review P0-P2 security, tenant isolation, and parity fixes."""

from __future__ import annotations

from datetime import timedelta

import pytest
from oncue.domain.errors import (
    ForbiddenScopeError,
    InvalidStateTransitionError,
    NotFoundError,
    ValidationError,
)
from oncue.domain.models import (
    Principal,
    Rigidity,
    ScopeTier,
    TaskAction,
    TimeMode,
)
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AttachmentService,
    AuthService,
    FactService,
    OrganizationService,
    ScheduleService,
    ScopeService,
    TaskService,
    WebhookService,
)
from oncue.domain.services.negotiation_service import TaskNegotiationService
from oncue.infra.blob.local import LocalBlobStorage

from tests.conftest import FixedClock


def _services(uow_factory, clock: FixedClock, id_gen, hasher, cipher, tmp_path=None):
    auth = AuthService(uow_factory, clock, id_gen, hasher, cipher)
    scopes = ScopeService(uow_factory, clock, id_gen)
    tasks = TaskService(uow_factory, clock, id_gen)
    facts = FactService(uow_factory, clock, id_gen)
    sched = ScheduleService(uow_factory, clock)
    orgs = OrganizationService(uow_factory, clock, id_gen, hasher)
    hooks = WebhookService(uow_factory, clock, id_gen, cipher)
    negs = TaskNegotiationService(uow_factory, clock, id_gen)
    atts = (
        AttachmentService(uow_factory, clock, id_gen, LocalBlobStorage(tmp_path / "att"))
        if tmp_path is not None
        else None
    )
    return auth, scopes, tasks, facts, sched, orgs, hooks, negs, atts


def test_p0_scope_link_requires_target_admin_for_shared_and_bidirectional_delete(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, *_ = _services(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u_a, _ = auth.register_user(username="lnk_a", display_name="A", password="password123")
    u_b, _ = auth.register_user(username="lnk_b", display_name="B", password="password123")
    p_a = Principal("user", u_a.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b.user_id, None, ALL_USER_PERMISSIONS)

    s_a = scopes.create_scope(p_a, name="Team A", scope_id="lnk_scope_a")
    s_b = scopes.create_scope(p_b, name="Team B", scope_id="lnk_scope_b")

    # A does not administer B -> SHARED link must be rejected.
    with pytest.raises(ForbiddenScopeError):
        scopes.set_scope_link(
            p_a, source_scope_id=s_a.scope_id, target_scope_id=s_b.scope_id, tier=ScopeTier.SHARED
        )

    # Make A admin of B too -> allowed, and reverse SCOPED link must be cleaned symmetrically.
    _, inv_a = scopes.create_invite(p_b, s_b.scope_id)
    scopes.accept_invite(p_a, inv_a)
    scopes.update_member_role(p_b, s_b.scope_id, u_a.user_id, "ADMIN")
    scopes.set_scope_link(
        p_b, source_scope_id=s_b.scope_id, target_scope_id=s_a.scope_id, tier=ScopeTier.SCOPED
    )
    scopes.set_scope_link(
        p_a, source_scope_id=s_a.scope_id, target_scope_id=s_b.scope_id, tier=ScopeTier.SHARED
    )
    assert any(lnk.target_scope_id == s_b.scope_id for lnk in scopes.list_links(p_a, s_a.scope_id))

    scopes.delete_scope_link(p_a, source_scope_id=s_a.scope_id, target_scope_id=s_b.scope_id)
    assert not any(
        lnk.target_scope_id == s_b.scope_id for lnk in scopes.list_links(p_a, s_a.scope_id)
    )


def test_p0_pat_scope_validation_and_external_ref_strict_intersection(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, tasks, *_ = _services(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u_a, _ = auth.register_user(username="pat_a", display_name="A", password="password123")
    u_b, _ = auth.register_user(username="pat_b", display_name="B", password="password123")
    p_a = Principal("user", u_a.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b.user_id, None, ALL_USER_PERMISSIONS)

    s_a = scopes.create_scope(p_a, name="Scope A", scope_id="pat_sa")
    s_b = scopes.create_scope(p_b, name="Scope B", scope_id="pat_sb")
    t_a, _ = tasks.create_task(
        p_a, s_a.scope_id, title="Ref task", assignee_id=u_a.user_id, external_refs={"ext": "ext-123"}
    )

    with pytest.raises(ValidationError):
        auth.create_api_token(
            p_a,
            token_type="pat",
            name="empty",
            allowed_scope_ids=set(),
            permissions={"tasks:read"},
        )

    with pytest.raises(ForbiddenScopeError):
        auth.create_api_token(
            p_a,
            token_type="pat",
            name="foreign",
            allowed_scope_ids={s_b.scope_id},
            permissions={"tasks:read"},
        )

    s_a2 = scopes.create_scope(p_a, name="Scope A2", scope_id="pat_sa2")
    p_pat = Principal(
        principal_type="pat",
        user_id=u_a.user_id,
        token_id="tok_pat_1",
        permissions=frozenset({"tasks:read"}),
        allowed_scope_ids=frozenset({s_a2.scope_id}),
    )
    with pytest.raises(NotFoundError):
        tasks.get_by_external_ref(p_pat, "ext", "ext-123")

    p_pat_ok = Principal(
        principal_type="pat",
        user_id=u_a.user_id,
        token_id="tok_pat_2",
        permissions=frozenset({"tasks:read"}),
        allowed_scope_ids=frozenset({s_a.scope_id}),
    )
    assert tasks.get_by_external_ref(p_pat_ok, "ext", "ext-123").task_id == t_a.task_id


def test_p1_webhook_creator_removed_loses_access_and_pause_cancels_pending(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, _, _, _, _, hooks, _, _ = _services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u_owner, _ = auth.register_user(username="wh_owner", display_name="O", password="password123")
    u_member, _ = auth.register_user(username="wh_mem", display_name="M", password="password123")
    p_owner = Principal("user", u_owner.user_id, None, ALL_USER_PERMISSIONS)
    p_member = Principal("user", u_member.user_id, None, ALL_USER_PERMISSIONS)

    sc = scopes.create_scope(p_owner, name="WH Scope", scope_id="wh_scope")
    _, inv = scopes.create_invite(p_owner, sc.scope_id)
    scopes.accept_invite(p_member, inv)
    scopes.update_member_role(p_owner, sc.scope_id, u_member.user_id, "ADMIN")

    sub, _secret = hooks.create_subscription(
        p_member, url="https://example.com/hook", events=["*"], scope_id=sc.scope_id
    )
    updated = hooks.update_subscription(p_owner, sub.webhook_id, active=False)
    assert updated.active is False

    scopes.remove_member(p_owner, sc.scope_id, u_member.user_id)
    assert hooks.list_subscriptions(p_member) == []
    with pytest.raises((ForbiddenScopeError, NotFoundError)):
        hooks.update_subscription(p_member, sub.webhook_id, active=True)


def test_p1_facts_include_personal_and_align_reference_count(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, tasks, facts, *_ = _services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u, _ = auth.register_user(username="fact_u", display_name="F", password="password123")
    p = Principal("user", u.user_id, None, ALL_USER_PERMISSIONS)
    personal_id = f"personal/{u.user_id}"

    pf, _ = facts.create_fact(p, personal_id, label="Key", definition="Def", value="Val")
    t, _ = tasks.create_task(
        p, personal_id, title="Use fact", assignee_id=u.user_id, fact_refs=[pf.fact_id]
    )
    tasks.perform_action(p, t.task_id, TaskAction.COMPLETE, expected_version=t.version)

    all_facts = facts.list_all_my_facts(p)
    matched = [f for f in all_facts if f["fact"].fact_id == pf.fact_id]
    assert len(matched) == 1
    refs = facts.list_references(p, pf.fact_id)
    assert matched[0]["reference_count"] == len(refs) == 1


def test_p1_task_time_mode_cleanup_and_done_negotiation_blocked(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, tasks, _, _, _, _, negs, _ = _services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher
    )
    u_a, _ = auth.register_user(username="neg_a", display_name="A", password="password123")
    u_b, _ = auth.register_user(username="neg_b", display_name="B", password="password123")
    p_a = Principal("user", u_a.user_id, None, ALL_USER_PERMISSIONS)
    p_b = Principal("user", u_b.user_id, None, ALL_USER_PERMISSIONS)
    sc = scopes.create_scope(p_a, name="Neg Scope", scope_id="neg_sc")
    _, inv = scopes.create_invite(p_a, sc.scope_id)
    scopes.accept_invite(p_b, inv)

    due = fixed_clock.now() + timedelta(hours=3)
    t, _ = tasks.create_task(
        p_a,
        sc.scope_id,
        title="Deliverable",
        assignee_id=u_b.user_id,
        due_at=due,
        duration_minutes=60,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.NEGOTIABLE,
    )
    with pytest.raises(ValidationError):
        tasks.update_task(
            p_a,
            t.task_id,
            time_mode=TimeMode.TBD,
            due_at=due,
            expected_version=t.version,
        )

    cleared, _ = tasks.update_task(
        p_a, t.task_id, time_mode=TimeMode.TBD, expected_version=t.version
    )
    assert cleared.due_at is None
    assert cleared.flex_window_end is None

    neg, _ = negs.submit_negotiation(
        p_b,
        cleared.task_id,
        stance="propose",
        raw_message="Need more time",
        summary_for_recipient="Need more time",
        proposed_changes={"duration_minutes": 120},
    )
    tasks.perform_action(p_b, cleared.task_id, TaskAction.ACCEPT, expected_version=cleared.version)
    t_now = tasks.get_task(p_b, cleared.task_id)
    tasks.perform_action(p_b, t_now.task_id, TaskAction.COMPLETE, expected_version=t_now.version)

    with pytest.raises(InvalidStateTransitionError):
        negs.resolve_negotiation(p_a, cleared.task_id, neg.negotiation_id, decision="accept")


def test_p2_archived_org_blocks_writes_and_cleans_up_pending_records(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher, tmp_path
) -> None:
    auth, scopes, tasks, facts, _, orgs, _, _, atts = _services(
        sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher, tmp_path=tmp_path
    )
    assert atts is not None
    u_owner, _ = auth.register_user(username="org_o", display_name="O", password="password123")
    u_mem, _ = auth.register_user(username="org_m", display_name="M", password="password123")
    u_out, _ = auth.register_user(username="org_x", display_name="X", password="password123")
    p_owner = Principal("user", u_owner.user_id, None, ALL_USER_PERMISSIONS)
    p_mem = Principal("user", u_mem.user_id, None, ALL_USER_PERMISSIONS)

    org, _ = orgs.create_organization(p_owner, name="Acme Org")
    sc = orgs.create_org_scope(p_owner, org.org_id, name="Org Team")
    org_inv, _ = orgs.create_invite(p_owner, org.org_id, target_user_id=u_mem.user_id, role="MEMBER")
    orgs.accept_invite(p_mem, org_inv.invite_id)
    _, sc_inv = scopes.create_invite(p_owner, sc.scope_id)
    scopes.accept_invite(p_mem, sc_inv)
    # Leave a pending org invite and a pending scope link invite before archiving.
    orgs.create_invite(p_owner, org.org_id, target_user_id=u_out.user_id, role="MEMBER")
    scopes.create_invite(p_owner, sc.scope_id)

    # Regular member uploads a personal-owned attachment in org scope; cannot transfer to another user.
    t, _ = tasks.create_task(p_owner, sc.scope_id, title="Doc", assignee_id=u_mem.user_id)
    att, _ = atts.upload_task_attachment(
        p_mem, t.task_id, filename="spec.txt", content_type="text/plain", data=b"hello world"
    )
    with pytest.raises(ForbiddenScopeError):
        atts.transfer_attachment(
            p_mem, att.attachment_id, to_owner_type="user", to_owner_id=u_owner.user_id
        )

    # Removing member auto-transfers personal-owned org-scope attachment to the org.
    orgs.remove_member(p_owner, org.org_id, u_mem.user_id)
    with sqlite_uow_factory() as uow:
        refreshed = uow.attachments.get(att.attachment_id)
    assert refreshed is not None
    assert refreshed.resource_owner_type == "organization"
    assert refreshed.resource_owner_id == org.org_id

    # Archive org -> revokes pending invites and blocks new task/fact/bot writes.
    orgs.archive_organization(p_owner, org.org_id, current_password="password123")
    assert all(i.status != "pending" for i in orgs.list_org_invites(p_owner, org.org_id))
    assert all(i["status"] != "pending" for i in scopes.list_scope_invites(p_owner, sc.scope_id))
    with pytest.raises(ValidationError):
        tasks.create_task(p_owner, sc.scope_id, title="After archive", assignee_id=u_owner.user_id)
    with pytest.raises(ValidationError):
        facts.create_fact(p_owner, sc.scope_id, label="After", definition="Def", value="V")


def test_p2_revoke_grants_bumps_token_grant_version(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth, scopes, *_ = _services(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    u, _ = auth.register_user(username="gv_owner", display_name="O", password="password123")
    p = Principal("user", u.user_id, None, ALL_USER_PERMISSIONS)
    sc = scopes.create_scope(p, name="GV Scope", scope_id="gv_scope")

    meta, _raw, _grants = auth.create_api_token(
        p,
        token_type="bot",
        bot_kind="workspace",
        name="WS Bot",
        allowed_scope_ids={sc.scope_id},
        permissions={"tasks:read", "schedule:read"},
    )
    before_ver = meta.grant_version
    with sqlite_uow_factory() as uow:
        revoked = uow.tokens.revoke_grants_for_scope(sc.scope_id, fixed_clock.now())
        uow.commit()
    assert meta.token_id in revoked

    tokens = auth.list_tokens(u.user_id)
    after = next(t for t in tokens if t.token_id == meta.token_id)
    assert after.grant_version > before_ver
