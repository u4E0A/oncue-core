"""L1 domain tests: 4-scenario perspective matrix, work-preset time resolution, privacy & isolation."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from oncue.domain.context_builder import ContextBuilder
from oncue.domain.errors import ForbiddenScopeError
from oncue.domain.models import (
    DraftTaskProposal,
    MemberStatus,
    PerspectiveMeta,
    Principal,
    Rigidity,
    ScopeMember,
    ScopeTier,
    TimeAnchor,
    TimeMode,
    WorkPreset,
)
from oncue.domain.rules.perspective import needs_perspective_prompt, resolve_deterministic_assignee
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.rules.state_machine import validate_task_invariants
from oncue.domain.rules.text_width import truncate_visual_width, visual_width
from oncue.domain.rules.time_resolver import resolve_anchor_datetime
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    FactService,
    ScheduleService,
    ScopeService,
    TaskService,
)
from tests.conftest import FixedClock


def test_four_scenario_perspective_matrix() -> None:
    members = [
        ScopeMember("s1", "u_wang", "小王", ["王工"], MemberStatus.ACTIVE),
        ScopeMember("s1", "u_chen", "老陈", [], MemberStatus.ACTIVE),
    ]
    # 1. Self composer: imperative -> Me; "你..." without @ -> UNASSIGNED; @mention -> target
    assert (
        resolve_deterministic_assignee(
            text="明天测投影仪",
            candidate_assignee="u_chen",
            perspective=PerspectiveMeta("u_wang", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_wang"
    )
    assert (
        resolve_deterministic_assignee(
            text="你明天把报告发我",
            candidate_assignee="u_wang",
            perspective=PerspectiveMeta("u_wang", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "UNASSIGNED"
    )
    assert (
        resolve_deterministic_assignee(
            text="明天请 @王工 测接口",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_chen", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_wang"
    )

    # 2. IM DM hard UID mapping
    assert (
        resolve_deterministic_assignee(
            text="你周四下班前提交",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_chen", "u_wang", "im_dm"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_wang"
    )

    # 3. Pasted DM capsule
    assert needs_perspective_prompt("你记得明天带上投影仪线") is True
    assert needs_perspective_prompt("老陈: 你记得明天带上投影仪线") is False
    assert (
        resolve_deterministic_assignee(
            text="你记得明天带上投影仪线",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_wang", None, "pasted_dm_to_me"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_wang"
    )

    # 4. Group chat ambiguity -> UNASSIGNED
    assert (
        resolve_deterministic_assignee(
            text="大家记得明天核对数据",
            candidate_assignee="non_member_uid",
            perspective=PerspectiveMeta("u_chen", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "UNASSIGNED"
    )


def test_time_anchor_resolution_and_reconcile_clamps_llm_drift(fixed_clock: FixedClock) -> None:
    from oncue.domain.models import Scope, UserPreferences

    prefs = UserPreferences(user_id="u_wang", work_preset=WorkPreset.DEV_10_20, timezone="Asia/Shanghai")
    scope = Scope("s1", "沙龙", None, "u_chen", default_work_preset=WorkPreset.STANDARD_9_18)

    resolved = resolve_anchor_datetime(
        anchor_date=date(2026, 12, 3),
        anchor=TimeAnchor.WORK_END,
        prefs=prefs,
        scope=scope,
    )
    assert resolved == datetime(2026, 12, 3, 20, 0, tzinfo=ZoneInfo("Asia/Shanghai"))

    # LLM illegally outputs a naive datetime & out-of-scope user -> reconcile clamps cleanly
    proposals = [
        DraftTaskProposal(
            draft_id="d1",
            title="这是一个超过十五个字符限制的非常啰嗦且不精简的标题",
            checklist=["条目一", "条目二", "条目三", "条目四超标"],
            deliverable=None,
            assignee_id="hacker_outsider",
            time_mode=TimeMode.EXACT,
            exact_datetime=datetime(2026, 12, 3, 18, 0),  # naive!
            anchor_date=None,
            anchor=None,
            duration_minutes=60,
            missing_slots=["槽1", "槽2", "槽3"],
        )
    ]
    out = reconcile_draft_proposals(
        proposals=proposals,
        raw_text="有人去弄下投影仪",
        perspective=PerspectiveMeta("u_chen", None, "group_chat"),
        scope=scope,
        scope_members=[ScopeMember("s1", "u_wang", "小王")],
        prefs_by_user={"u_wang": prefs},
        is_personal_scope=False,
        valid_fact_ids=set(),
        now=fixed_clock.now(),
    )
    assert out[0].assignee_id == "UNASSIGNED"
    assert out[0].time_mode == TimeMode.TBD
    assert out[0].exact_datetime is None
    assert len(out[0].title) <= 15
    assert len(out[0].checklist) == 3
    assert len(out[0].missing_slots) == 2


def test_sanitized_radar_bot_personal_ban_and_three_tier_context_builder(
    sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    sched_svc = ScheduleService(sqlite_uow_factory, fixed_clock)

    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_vendor, _ = auth.register_user(username="vendor", display_name="外部设计师", password="password123")

    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_vendor = Principal("user", u_vendor.user_id, None, ALL_USER_PERMISSIONS)

    s_fe = scope_svc.create_scope(p_chen, name="前端组", scope_id="scope_fe")
    s_be = scope_svc.create_scope(p_wang, name="后端组", scope_id="scope_be")
    s_ext = scope_svc.create_scope(p_vendor, name="外包组", scope_id="scope_ext")

    _, inv_w = scope_svc.create_invite(p_chen, s_fe.scope_id)
    scope_svc.accept_invite(p_wang, inv_w)

    scope_svc.set_scope_link(
        p_chen, source_scope_id=s_fe.scope_id, target_scope_id=s_be.scope_id, tier=ScopeTier.SCOPED
    )
    scope_svc.set_scope_link(
        p_chen, source_scope_id=s_fe.scope_id, target_scope_id=s_ext.scope_id, tier=ScopeTier.FEDERATED
    )

    fact_svc.create_fact(p_vendor, s_ext.scope_id, label="外包保密规范", definition="外包内部规范", value="secret")

    # Wang adds a private hospital appointment
    slot = fixed_clock.now().replace(hour=15, minute=0, second=0, microsecond=0)
    task_svc.create_task(
        p_wang,
        u_wang.personal_scope_id,
        title="秘密医院复查",
        due_at=slot,
        duration_minutes=90,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
    )

    # Radar query by Chen must NOT reveal "秘密医院复查" or "personal/"
    radar = sched_svc.get_member_radar(p_chen, s_fe.scope_id, u_wang.user_id, from_at=slot - timedelta(hours=2))
    assert len(radar.blocks) == 1
    assert radar.blocks[0].rigidity == Rigidity.HARD_LOCK
    assert not hasattr(radar.blocks[0], "title")
    assert "医院" not in str(radar)

    # Bot token is strictly forbidden from reading personal scope (unless explicitly authorized personal Bot)
    bot_tok, _, _ = auth.create_api_token(
        p_chen,
        token_type="bot",
        bot_kind="workspace",
        name="ci-bot",
        permissions={"schedule:read", "tasks:read"},
        allowed_scope_ids={s_fe.scope_id},
    )
    bot_principal = Principal("bot", None, bot_tok.token_id, bot_tok.permissions, bot_tok.allowed_scope_ids)
    with pytest.raises(ForbiddenScopeError):
        task_svc.create_task(bot_principal, u_wang.personal_scope_id, title="illegal")

    # ContextBuilder for s_fe must NOT load FEDERATED s_ext facts or members
    with sqlite_uow_factory() as uow:
        ctx = ContextBuilder().build_for_scope(uow, p_chen, s_fe.scope_id)
        assert u_vendor.user_id not in ctx.allowed_member_ids
        assert all(f["label"] != "外包保密规范" for f in ctx.facts)
        assert ctx.estimated_tokens <= ContextBuilder.MAX_BUDGET_TOKENS


def test_multi_user_alias_surname_ambiguity_and_anchor_resolution(fixed_clock: FixedClock) -> None:
    from oncue.domain.models import Scope, UserPreferences

    members = [
        ScopeMember("s1", "u_chen", "老陈", ["陈哥"], MemberStatus.ACTIVE),
        ScopeMember("s1", "u_ww", "王伟", ["前端小王"], MemberStatus.ACTIVE),
        ScopeMember("s1", "u_wl", "王磊", ["测试小王"], MemberStatus.ACTIVE),
        ScopeMember("s1", "u_shd_aj", "阿杰", ["摄影师"], MemberStatus.SHADOW),
    ]

    # 1. LLM returns display_name / alias / @alias instead of opaque user_id -> resolved deterministically
    assert (
        resolve_deterministic_assignee(
            text="让摄影师明天下午交照片",
            candidate_assignee="摄影师",
            perspective=PerspectiveMeta("u_chen", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_shd_aj"
    )
    assert (
        resolve_deterministic_assignee(
            text="前端小王明天修登录页",
            candidate_assignee="@前端小王",
            perspective=PerspectiveMeta("u_chen", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "u_ww"
    )

    # 2. Same-surname ambiguity ("小王"/"老王" when 王伟 and 王磊 coexist) MUST clamp to UNASSIGNED
    assert (
        resolve_deterministic_assignee(
            text="小王周五前提交周报",
            candidate_assignee="u_ww",  # even if LLM guesses u_ww!
            perspective=PerspectiveMeta("u_chen", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "UNASSIGNED"
    )
    assert (
        resolve_deterministic_assignee(
            text="让老王核对报销单",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_chen", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "UNASSIGNED"
    )

    # 3. Unknown outsider delegation in self_composer/group_chat -> UNASSIGNED (never falls back to speaker)
    assert (
        resolve_deterministic_assignee(
            text="让外部设计师周五出终稿",
            candidate_assignee="外部设计师",
            perspective=PerspectiveMeta("u_chen", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
        )
        == "UNASSIGNED"
    )

    # 4. Multi-speaker group chat header attribution for "我" via full_raw_text
    raw_log = "老陈: 我明天一早定场地\n王伟 14:20: 我周五负责压测页面\n未知路人: 我去买水"
    assert (
        resolve_deterministic_assignee(
            text="我明天一早定场地",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_ww", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text=raw_log,
        )
        == "u_chen"
    )
    assert (
        resolve_deterministic_assignee(
            text="我周五负责压测页面",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_chen", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text=raw_log,
        )
        == "u_ww"
    )

    # 5. reconcile resolves (anchor_date, anchor) even if LLM picked FLEXIBLE or guessed clock hour
    scope = Scope("s1", "团队", None, "u_chen", default_work_preset=WorkPreset.STANDARD_9_18)
    prefs_ww = UserPreferences(user_id="u_ww", work_preset=WorkPreset.DEV_10_20, timezone="Asia/Shanghai")
    reconciled = reconcile_draft_proposals(
        proposals=[
            DraftTaskProposal(
                draft_id="d_anchor",
                title="测接口回归",
                checklist=[],
                deliverable=None,
                assignee_id="前端小王",
                time_mode=TimeMode.FLEXIBLE,
                exact_datetime=datetime(2026, 12, 4, 18, 0, tzinfo=ZoneInfo("Asia/Shanghai")),
                anchor_date="2026-12-04",
                anchor=TimeAnchor.WORK_END,
                duration_minutes=60,
                source_excerpt="前端小王周五下班前测接口回归",
            )
        ],
        raw_text="前端小王周五下班前测接口回归",
        perspective=PerspectiveMeta("u_chen", None, "group_chat"),
        scope=scope,
        scope_members=members,
        prefs_by_user={"u_ww": prefs_ww},
        is_personal_scope=False,
        valid_fact_ids=set(),
        now=fixed_clock.now(),
    )
    assert reconciled[0].assignee_id == "u_ww"
    assert reconciled[0].time_mode == TimeMode.EXACT
    assert reconciled[0].exact_datetime == datetime(2026, 12, 4, 20, 0, tzinfo=ZoneInfo("Asia/Shanghai"))

    # 6. @username handle mentions and handle candidates resolve deterministically
    members_with_handles = [
        ScopeMember("s1", "u_linxi", "林希", [], MemberStatus.ACTIVE, username="linxi"),
        ScopeMember("s1", "u_zhou", "周越", [], MemberStatus.ACTIVE, username="zhouyue"),
    ]
    assert (
        resolve_deterministic_assignee(
            text="让 @zhouyue 明天把支付回调测试完",
            candidate_assignee="UNASSIGNED",
            perspective=PerspectiveMeta("u_linxi", None, "self_composer"),
            scope_members=members_with_handles,
            is_personal_scope=False,
        )
        == "u_zhou"
    )
    assert (
        resolve_deterministic_assignee(
            text="zhouyue 周五检查发布日志",
            candidate_assignee="@zhouyue",
            perspective=PerspectiveMeta("u_linxi", None, "group_chat"),
            scope_members=members_with_handles,
            is_personal_scope=False,
        )
        == "u_zhou"
    )


def test_vocative_help_delegation_flexible_promotion_and_overlap_guard(fixed_clock: FixedClock) -> None:
    from oncue.domain.models import Scope

    members = [
        ScopeMember("s1", "u_lin", "林希", ["老林"], MemberStatus.ACTIVE, username="linxi"),
        ScopeMember("s1", "u_zhou", "周越", ["小周"], MemberStatus.ACTIVE, username="zhouyue"),
    ]
    full_voice = (
        "那个小周啊明天早上不对后天吧后天大清早帮我把体检报告去医院打一下单子"
        "噢对了我儿子说上午九点半要带我去复查血压那个就先别冲突了"
        "还有下午三四点钟记得给居委会王大姐回个电话问下社保卡啥时候能领顺便帮我买两斤鸡蛋回家"
    )
    # Schema-First vocative delegation: LLM sets assignee_relation="delegated_member" & candidate_assignee="u_zhou";
    # backend verifies u_zhou is grounded in full_raw_text even when excerpt omits "小周"
    assert (
        resolve_deterministic_assignee(
            text="后天大清早帮我把体检报告去医院打一下单子",
            candidate_assignee="u_zhou",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text=full_voice,
            assignee_relation="delegated_member",
        )
        == "u_zhou"
    )
    # Topic without delegation to Zhou stays with speaker when relation is "self"
    assert (
        resolve_deterministic_assignee(
            text="顺便帮我买两斤鸡蛋回家",
            candidate_assignee="u_lin",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text=full_voice,
            assignee_relation="self",
        )
        == "u_lin"
    )

    scope = Scope("s1", "家务群", None, "u_lin", default_work_preset=WorkPreset.STANDARD_9_18)
    anchor_dt = datetime(2026, 12, 3, 9, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    fixed_dt = datetime(2026, 12, 3, 9, 30, tzinfo=ZoneInfo("Asia/Shanghai"))
    overlap_dt = datetime(2026, 12, 3, 10, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    reconciled = reconcile_draft_proposals(
        proposals=[
            DraftTaskProposal(
                draft_id="d_flex",
                title="缴纳物业费",
                checklist=[],
                deliverable=None,
                assignee_id="u_lin",
                assignee_relation="self",
                time_mode=TimeMode.TBD,
                exact_datetime=None,
                anchor_date=None,
                anchor=None,
                flex_window_end="2026-12-31",
                duration_minutes=30,
                source_excerpt="还有 物业费 这月底之前 交了 就行，啥时候有空啥时候弄",
            ),
            DraftTaskProposal(
                draft_id="d_early_anchor",
                title="打体检单",
                checklist=[],
                deliverable=None,
                assignee_id="u_lin",
                time_mode=TimeMode.EXACT,
                exact_datetime=anchor_dt,
                anchor_date="2026-12-03",
                anchor=TimeAnchor.WORK_START,
                duration_minutes=90,
                source_excerpt="后天大清早打体检单",
            ),
            DraftTaskProposal(
                draft_id="d_fixed",
                title="复查血压",
                checklist=[],
                deliverable=None,
                assignee_id="u_lin",
                time_mode=TimeMode.EXACT,
                exact_datetime=fixed_dt,
                anchor_date=None,
                anchor=None,
                duration_minutes=60,
                source_excerpt="上午九点半复查血压",
            ),
            DraftTaskProposal(
                draft_id="d_clash",
                title="领体检报告",
                checklist=[],
                deliverable=None,
                assignee_id="u_lin",
                time_mode=TimeMode.EXACT,
                exact_datetime=overlap_dt,
                anchor_date=None,
                anchor=None,
                duration_minutes=30,
                source_excerpt="上午十点领体检报告",
            ),
        ],
        raw_text="综合排期",
        perspective=PerspectiveMeta("u_lin", None, "self_composer"),
        scope=scope,
        scope_members=members,
        prefs_by_user={},
        is_personal_scope=False,
        valid_fact_ids=set(),
        now=fixed_clock.now(),
    )
    by_id = {d.draft_id: d for d in reconciled}
    # Month-end phrase promotes TBD -> FLEXIBLE with Dec 31 deadline anchor
    assert by_id["d_flex"].time_mode == TimeMode.FLEXIBLE
    assert by_id["d_flex"].anchor_date == "2026-12-31"
    # Anchor draft (09:00, 90m) is trimmed cleanly to 30m before explicit 09:30 task
    assert by_id["d_early_anchor"].duration_minutes == 30
    # Unresolvable explicit overlap (09:30 60m vs 10:00) flags missing_slots clearly
    assert "Overlaps same-day event" in by_id["d_clash"].missing_slots


def test_multilingual_schema_first_attribution_and_visual_width(fixed_clock: FixedClock) -> None:
    from oncue.domain.errors import ValidationError
    from oncue.domain.models import Scope, TaskCard, TaskState

    # 1. Visual width parity: 15 CJK chars == 30 Latin chars == 30 visual units
    assert visual_width("Prepare Q4 launch deck") == 22
    assert visual_width("测试十五个字以内的中文标题") == 26
    assert visual_width(truncate_visual_width("a" * 35, 30)) == 30
    assert visual_width(truncate_visual_width("一" * 16, 30)) == 30

    en_task = TaskCard(
        task_id="t_en",
        scope_id="s1",
        creator_id="u_lin",
        assignee_id="u_lin",
        state=TaskState.READY,
        title="Prepare Q4 launch deck",
        checklist=["Review SLA & pricing metrics before final sign-off"],
    )
    validate_task_invariants(en_task)

    with pytest.raises(ValidationError):
        validate_task_invariants(
            TaskCard(
                task_id="t_bad_cjk",
                scope_id="s1",
                creator_id="u_lin",
                assignee_id="u_lin",
                state=TaskState.READY,
                title="一" * 16,  # 32 visual units > 30
            )
        )

    # 2. Multilingual perspective capsule triggers
    assert needs_perspective_prompt("Can you send me the slides tomorrow?") is True
    assert needs_perspective_prompt("Alex Chen: Can you send me the slides tomorrow?") is False
    assert needs_perspective_prompt("あなたは明日確認できますか？") is True

    # 3. English/Japanese Schema-First attribution + anti-hallucination/ambiguity hard guards
    members = [
        ScopeMember("s1", "u_lin", "Lin Xi", [], MemberStatus.ACTIVE, username="linxi"),
        ScopeMember("s1", "u_alex_c", "Alex Chen", [], MemberStatus.ACTIVE, username="alexchen"),
        ScopeMember("s1", "u_alex_k", "Alex Kim", [], MemberStatus.ACTIVE, username="alexkim"),
        ScopeMember("s1", "u_sato", "佐藤健司", ["佐藤"], MemberStatus.ACTIVE, username="satokenji"),
        ScopeMember("s1", "u_sam", "Sam Taylor", ["Sammy"], MemberStatus.ACTIVE, username="samtaylor"),
    ]

    # Unambiguous English delegation to unique member token "Sam" -> resolved
    assert (
        resolve_deterministic_assignee(
            text="Please ask Sam to finish deployment by tomorrow EOD",
            candidate_assignee="u_sam",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            assignee_relation="delegated_member",
        )
        == "u_sam"
    )
    # Shared Latin first-name ambiguity ("Alex" shared by Alex Chen & Alex Kim) -> UNASSIGNED
    assert (
        resolve_deterministic_assignee(
            text="Ask Alex to review the invoice on Friday",
            candidate_assignee="u_alex_c",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            assignee_relation="delegated_member",
        )
        == "UNASSIGNED"
    )
    # Hallucinated delegation where member is NOT mentioned anywhere in raw text -> UNASSIGNED
    assert (
        resolve_deterministic_assignee(
            text="Deploy staging build tomorrow",
            candidate_assignee="u_sam",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text="Deploy staging build tomorrow",
            assignee_relation="delegated_member",
        )
        == "UNASSIGNED"
    )
    # Explicit outsider relation always clamps to UNASSIGNED even if LLM populated candidate_assignee
    assert (
        resolve_deterministic_assignee(
            text="Have the external agency send draft slides",
            candidate_assignee="u_sam",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            assignee_relation="outsider",
        )
        == "UNASSIGNED"
    )
    # Japanese polite request grounded in text -> u_sato
    assert (
        resolve_deterministic_assignee(
            text="佐藤さん、明日の定時までにAPI仕様書を更新してください",
            candidate_assignee="u_sato",
            perspective=PerspectiveMeta("u_lin", None, "self_composer"),
            scope_members=members,
            is_personal_scope=False,
            assignee_relation="delegated_member",
        )
        == "u_sato"
    )
    # Group chat unknown speaker prefix with 1st-person -> UNASSIGNED
    assert (
        resolve_deterministic_assignee(
            text="Unknown Guest: I will bring drinks",
            candidate_assignee="u_lin",
            perspective=PerspectiveMeta("u_lin", None, "group_chat"),
            scope_members=members,
            is_personal_scope=False,
            full_raw_text="Unknown Guest: I will bring drinks",
        )
        == "UNASSIGNED"
    )

    # 4. English title survives up to 30 chars through reconcile
    scope = Scope("s1", "Product", None, "u_lin")
    rec_en = reconcile_draft_proposals(
        proposals=[
            DraftTaskProposal(
                draft_id="d_en",
                title="Prepare Q4 launch deck",
                checklist=[],
                deliverable=None,
                assignee_id="u_sam",
                assignee_relation="delegated_member",
                time_mode=TimeMode.TBD,
                exact_datetime=None,
                anchor_date=None,
                anchor=None,
                flex_window_end="2026-12-31",
                duration_minutes=60,
                source_excerpt="Sam should prepare Q4 launch deck before month end",
            )
        ],
        raw_text="Sam should prepare Q4 launch deck before month end",
        perspective=PerspectiveMeta("u_lin", None, "self_composer"),
        scope=scope,
        scope_members=members,
        prefs_by_user={},
        is_personal_scope=False,
        valid_fact_ids=set(),
        now=fixed_clock.now(),
    )
    assert rec_en[0].title == "Prepare Q4 launch deck"
    assert rec_en[0].assignee_id == "u_sam"
    assert rec_en[0].time_mode == TimeMode.FLEXIBLE
    assert rec_en[0].flex_window_end == "2026-12-31"
