"""L3 orchestrator tests (test-scoped deterministic LLM driver + @pytest.mark.live_llm smoke)."""

from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path
from typing import Any, TypeVar

import pytest
from oncue.domain.models import (
    MemberStatus,
    PerspectiveMeta,
    Principal,
    Rigidity,
    ScopeMember,
    TaskAction,
    TimeMode,
    WorkPreset,
)
from oncue.domain.ports import LLMRole
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    FactService,
    RebalanceService,
    ScopeService,
    TaskService,
)
from oncue.infra.config import Settings
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider, _extract_json_payload
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.orchestrator.ingest_graph import should_plan_archive_lookup
from oncue.orchestrator.planner_graph import enforce_dag_chronology
from oncue.orchestrator.runner import GraphRunner
from oncue.orchestrator.schemas import (
    ArchiveToolRequest,
    ExtractedTaskItem,
    IngestExtractionOutput,
    NegotiationOptionsOutput,
    NegotiationProposalItem,
    PlannerFixOutput,
)
from pydantic import BaseModel
from tests.conftest import FixedClock

TModel = TypeVar("TModel", bound=BaseModel)


class DriverForLangGraphTests:
    """Test-only deterministic structured LLM responder (strictly confined to tests/)."""

    provider_id = "test_structured_driver"

    def __init__(self, responses: list[BaseModel]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    async def generate_structured(
        self,
        *,
        role: LLMRole,
        messages: list[dict[str, str]],
        output_schema: type[TModel],
        temperature: float = 0.0,
        timeout_seconds: float = 45.0,
    ) -> TModel:
        self.calls.append({"role": role, "schema": output_schema.__name__, "messages": messages})
        resp = self._responses.pop(0)
        assert isinstance(resp, output_schema), f"Expected {output_schema}, got {type(resp)}"
        return resp

    async def test_connection(self, *, role: LLMRole = "extraction") -> dict[str, Any]:
        return {"ok": True, "model": "test-driver", "latency_ms": 1}


@pytest.mark.asyncio
async def test_ingest_graph_cold_archive_reconcile_and_interrupt_resume(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_chen, name="开源沙龙", scope_id="scope_salon")
    _, inv = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_wang, inv)

    # Create and complete an archived task so cold-archive lookup finds it
    old_t, _ = task_svc.create_task(p_chen, scope.scope_id, title="确定沙龙场地租借", assignee_id=u_chen.user_id)
    task_svc.perform_action(p_chen, old_t.task_id, TaskAction.COMPLETE)

    driver = DriverForLangGraphTests(
        [
            IngestExtractionOutput(
                tool_requests=[ArchiveToolRequest(tool="search_archive_tasks", query="沙龙场地")]
            ),
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_1",
                        title="测场地投影仪并贴签到码",
                        checklist=["测转接头", "贴二维码"],
                        assignee_relation="delegated_member",
                        assignee_id=u_wang.user_id,
                        time_mode="EXACT",
                        anchor_date="2026-12-03",
                        anchor="WORK_END",
                        missing_slots=["物业联系人"],
                        source_excerpt="小王周四下班前去测投影仪转接头并贴签到码。",
                    ),
                    ExtractedTaskItem(
                        draft_id="d_2",
                        title="安排不明成员核对物料",
                        assignee_relation="ambiguous",
                        assignee_id="hallucinated_outsider",
                        time_mode="EXACT",
                        exact_iso="2026-12-03T18:00:00",  # naive datetime -> reconcile clamps to TBD!
                        depends_on_draft_ids=["d_1"],
                        source_excerpt="另外有人帮忙核对一下物料。",
                    ),
                ]
            ),
        ]
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "ckpt.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: driver,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )

        rec = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="沿用上次沙龙场地，小王周四下班前去测投影仪转接头并贴签到码。另外有人帮忙核对一下物料。",
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, None, "group_chat"),
        )
        assert rec.status == "WAITING_HUMAN"
        assert rec.interrupt_payload is not None
        assert len(driver.calls) == 2
        assert "确定沙龙场地租借" in driver.calls[1]["messages"][0]["content"]
        drafts = rec.interrupt_payload["drafts"]
        assert len(drafts) == 2
        # d_1 resolved WORK_END deterministically to 18:00+08:00
        assert drafts[0]["exact_datetime"].startswith("2026-12-03T18:00:00")
        # d_2 clamped outsider -> UNASSIGNED and naive datetime -> TBD
        assert drafts[1]["assignee_id"] == "UNASSIGNED"
        assert drafts[1]["time_mode"] == "TBD"

        # Human approves after assigning d_2 to Chen
        published_batches: list[Any] = []
        orig_publish = bus.publish

        async def _capture_publish(events: Any) -> None:
            published_batches.extend(list(events))
            await orig_publish(events)

        bus.publish = _capture_publish  # type: ignore[method-assign]
        drafts[1]["assignee_id"] = u_chen.user_id
        resumed = await runner.resume_run(
            p_chen,
            rec.run_id,
            {"approved_tasks": drafts, "approved_facts": []},
            expected_draft_hash=rec.draft_hash,
        )
        assert resumed.status == "COMPLETED"
        assert len(resumed.result["committed_task_ids"]) == 2
        created_events = [ev for ev in published_batches if getattr(ev, "event_type", "") == "task.created"]
        assert len(created_events) == 2
    finally:
        await ckpt.close()


@pytest.mark.asyncio
async def test_planner_graph_verify_fix_loop_and_negotiation_persistence(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_chen, name="沙龙组", scope_id="scope_salon")
    _, inv = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_wang, inv)

    # Wang hard-locks 15:00-17:00
    hard_slot = fixed_clock.now().replace(hour=15, minute=0, second=0, microsecond=0)
    task_svc.create_task(
        p_wang,
        u_wang.personal_scope_id,
        title="医院复查",
        due_at=hard_slot,
        duration_minutes=120,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
    )

    free_slot_iso = (hard_slot + timedelta(hours=3)).isoformat()
    driver = DriverForLangGraphTests(
        [
            # Initial plan collides with Wang's 15:00 HARD_LOCK
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="p_1",
                        title="场地设备巡检",
                        assignee_id=u_wang.user_id,
                        time_mode="EXACT",
                        exact_iso=hard_slot.isoformat(),
                        duration_minutes=60,
                    )
                ]
            ),
            # Fix step shifts to suggested free slot 18:00
            PlannerFixOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="p_1",
                        title="场地设备巡检",
                        assignee_id=u_wang.user_id,
                        time_mode="EXACT",
                        exact_iso=free_slot_iso,
                        duration_minutes=60,
                    )
                ],
                rationale="Moved past HARD_LOCK block.",
            ),
            # NegotiationGraph round 1
            NegotiationOptionsOutput(
                options=[NegotiationProposalItem(option_id="opt_1", strategy="defer", summary="顺延至次日 10:00")]
            ),
            # NegotiationGraph round 2 after Team A reject
            NegotiationOptionsOutput(
                options=[NegotiationProposalItem(option_id="opt_2", strategy="decline", summary="建议团队 B 改期")]
            ),
        ]
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "ckpt2.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: driver,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )

        # PlannerGraph auto-fixes HARD_LOCK before interrupting
        plan_run = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="规划周五沙龙分工",
            mode="plan",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert plan_run.status == "WAITING_HUMAN"
        assert plan_run.interrupt_payload["conflicts"] == []
        assert plan_run.interrupt_payload["drafts"][0]["exact_datetime"] == free_slot_iso
        res_plan = await runner.resume_run(
            p_chen, plan_run.run_id, {}, expected_draft_hash=plan_run.draft_hash
        )
        assert res_plan.status == "COMPLETED"
        assert len(res_plan.result["committed_task_ids"]) == 1

        # NegotiationGraph multi-round interrupt & SqliteSaver resume
        neg_slot = fixed_clock.now().replace(hour=11, minute=0, second=0, microsecond=0)
        t_a, _ = task_svc.create_task(
            p_chen,
            scope.scope_id,
            title="调试推流",
            assignee_id=u_wang.user_id,
            due_at=neg_slot,
            duration_minutes=60,
            time_mode=TimeMode.EXACT,
            rigidity=Rigidity.NEGOTIABLE,
        )
        task_svc.perform_action(p_wang, t_a.task_id, TaskAction.ACCEPT)
        s_b = scope_svc.create_scope(p_chen, name="Project-X", scope_id="scope_px")
        _, inv_b = scope_svc.create_invite(p_chen, s_b.scope_id)
        scope_svc.accept_invite(p_wang, inv_b)
        tx, _ = reb_svc.initiate_rebalance(
            p_chen,
            target_user_id=u_wang.user_id,
            team_b_scope_id=s_b.scope_id,
            team_b_title="紧急修线上故障",
            team_b_start_at=neg_slot,
        )

        neg_run = await runner.start_negotiation(p_wang, rebalance_id=tx.rebalance_id)
        assert neg_run.status == "WAITING_HUMAN"
        # Trigger replan -> hits round 2 interrupt
        neg_run2 = await runner.resume_run(
            p_wang,
            neg_run.run_id,
            {"action": "replan", "reason": "对方不同意"},
            expected_draft_hash=neg_run.draft_hash,
        )
        assert neg_run2.status == "WAITING_HUMAN"
        assert neg_run2.interrupt_payload["round_count"] == 2
        # Finalize decline
        neg_done = await runner.resume_run(
            p_wang,
            neg_run.run_id,
            {"action": "decide", "decision": "decline"},
            expected_draft_hash=neg_run2.draft_hash,
        )
        assert neg_done.status == "COMPLETED"
        assert neg_done.result["final_status"] == "DECLINED"
    finally:
        await ckpt.close()


@pytest.mark.asyncio
async def test_ingest_graph_skips_archive_plan_for_short_non_referential_text(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    assert should_plan_archive_lookup("明天下午三点半和周越开联调会", "auto") is False
    assert should_plan_archive_lookup("沿用上次接口规范，明天整理好", "auto") is False
    assert should_plan_archive_lookup("短文本", "batch") is True
    assert should_plan_archive_lookup("一" * 2001, "auto") is True

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen_fast", display_name="老陈", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_chen, name="默认区", scope_id="scope_fast")

    # Only IngestExtractionOutput should be consumed; ArchiveQueryPlan is bypassed completely
    driver = DriverForLangGraphTests(
        [
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_1",
                        title="和周越开联调会",
                        assignee_id=u_chen.user_id,
                        time_mode="EXACT",
                        exact_iso="2026-12-03T15:30:00+08:00",
                        source_excerpt="明天下午三点半和周越开联调会",
                    )
                ]
            )
        ]
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "fast_ckpt.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: driver,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )
        rec = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="明天下午三点半和周越开联调会",
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert rec.status == "WAITING_HUMAN"
        assert len(driver.calls) == 1
        assert driver.calls[0]["schema"] == "IngestExtractionOutput"
    finally:
        await ckpt.close()


@pytest.mark.asyncio
async def test_openai_compatible_extract_json_payload_and_plain_fallback(
    tmp_path: Path, sqlite_uow_factory, cipher, monkeypatch
) -> None:
    fenced = (
        'Sure! Here is the structured JSON:\n```json\n'
        '{"needs_archive_lookup": true, "search_queries": ["接口"]}\n```\nDone.'
    )
    extracted = _extract_json_payload(fenced)
    assert extracted == '{"needs_archive_lookup": true, "search_queries": ["接口"]}'
    assert _extract_json_payload('  {"ok": 1}  ') == '{"ok": 1}'

    from langchain_core.messages import AIMessage

    class _FakeClient:
        def with_structured_output(self, *_args, **_kwargs):
            class _BrokenRunnable:
                async def ainvoke(self, *_a, **_kw):
                    raise RuntimeError("tool_choice / json_schema unsupported")

            return _BrokenRunnable()

        async def ainvoke(self, messages):
            assert "JSON Schema" in str(messages[0].content)
            return AIMessage(
                content=(
                    "当然，提取结果如下：\n```json\n"
                    '{"tasks": [{"draft_id": "d_1", "title": "接口联调", "time_mode": "EXACT", '
                    '"exact_iso": "2026-12-03T15:30:00+08:00"}], "fact_candidates": [], "obsolete_notes": []}'
                    "\n```"
                )
            )

    settings = Settings(
        data_dir=tmp_path,
        llm_base_url="http://127.0.0.1:11434/v1",
        llm_model="qwen2.5:7b",
    )
    provider = OpenAICompatibleLLMProvider(settings=settings, uow_factory=sqlite_uow_factory, cipher=cipher)
    monkeypatch.setattr(provider, "_build_client", lambda *_args, **_kwargs: (_FakeClient(), "qwen2.5:7b"))

    res = await provider.generate_structured(
        role="extraction",
        messages=[{"role": "system", "content": "Extract tasks."}, {"role": "user", "content": "明天联调"}],
        output_schema=IngestExtractionOutput,
    )
    assert len(res.tasks) == 1
    assert res.tasks[0].title == "接口联调"


@pytest.mark.asyncio
async def test_planner_graph_self_perspective_and_enforce_dag_chronology(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    fixed = enforce_dag_chronology(
        [
            {
                "draft_id": "d_1",
                "title": "执行上线压测",
                "time_mode": "EXACT",
                "exact_datetime": "2026-12-03T09:00:00+08:00",
                "duration_minutes": 60,
                "depends_on_draft_ids": [],
            },
            {
                "draft_id": "d_2",
                "title": "上线前终检",
                "time_mode": "EXACT",
                "exact_datetime": "2026-12-02T18:00:00+08:00",
                "anchor_date": "2026-12-02",
                "anchor": "WORK_END",
                "duration_minutes": 60,
                "depends_on_draft_ids": ["d_1"],
            },
        ]
    )
    assert fixed[1]["exact_datetime"].startswith("2026-12-03T10:00:00")
    assert fixed[1]["anchor_date"] is None
    assert fixed[1]["anchor"] is None

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen_p", display_name="老陈", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_chen, name="家庭计划", scope_id="scope_home")

    # Even if LLM leaves assignee_id UNASSIGNED in self_composer, PlannerGraph attributes "我要..." to actor_id
    driver = DriverForLangGraphTests(
        [
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_prep",
                        title="准备材料",
                        assignee_id="UNASSIGNED",
                        time_mode="EXACT",
                        exact_iso="2026-12-03T11:00:00+08:00",
                        duration_minutes=60,
                        source_excerpt="我明早先准备材料",
                    ),
                    ExtractedTaskItem(
                        draft_id="d_review",
                        title="终审材料",
                        assignee_id="UNASSIGNED",
                        time_mode="EXACT",
                        exact_iso="2026-12-03T09:00:00+08:00",  # earlier than upstream d_prep!
                        duration_minutes=30,
                        depends_on_draft_ids=["d_prep"],
                        source_excerpt="之后我终审材料",
                    ),
                ]
            )
        ]
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "planner_persp.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: driver,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )
        run = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="规划一下我明早准备材料和之后终审的安排",
            mode="plan",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert run.status == "WAITING_HUMAN"
        drafts = run.interrupt_payload["drafts"]
        assert drafts[0]["assignee_id"] == u_chen.user_id
        assert drafts[1]["assignee_id"] == u_chen.user_id
        # Downstream draft pushed chronologically to >= d_prep end (12:00)
        assert drafts[1]["exact_datetime"].startswith("2026-12-03T12:00:00")
    finally:
        await ckpt.close()


@pytest.mark.asyncio
async def test_auto_mode_hands_off_to_planner_with_isolated_checkpoint(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen_auto", display_name="Lin Xi", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    scope = scope_svc.create_scope(p_chen, name="Launch Team", scope_id="scope_auto_plan")

    driver = DriverForLangGraphTests(
        [
            # First call on ingest graph classifies intent as 'plan' -> clean handoff
            IngestExtractionOutput(detected_intent="plan", tasks=[]),
            # Second call runs on PlannerGraph with isolated thread_id `{run_id}:planner`
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="p_en_1",
                        title="Draft Q4 launch plan",
                        assignee_relation="self",
                        assignee_id=u_chen.user_id,
                        time_mode="EXACT",
                        exact_iso="2026-12-04T10:00:00+08:00",
                        duration_minutes=60,
                        source_excerpt="Plan Q4 launch rollout for tomorrow morning",
                    )
                ]
            ),
        ]
    )

    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "auto_handoff_ckpt.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: driver,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )
        run = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="Plan our Q4 launch rollout without schedule conflicts",
            mode="auto",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert run.graph_name == "planner"
        assert run.status == "WAITING_HUMAN"
        assert run.interrupt_payload is not None
        assert run.interrupt_payload["kind"] == "planner_dag"
        assert len(driver.calls) == 2
        assert driver.calls[0]["role"] == "extraction"
        assert driver.calls[1]["role"] == "planning"

        done = await runner.resume_run(
            p_chen, run.run_id, {}, expected_draft_hash=run.draft_hash
        )
        assert done.status == "COMPLETED"
        assert len(done.result["committed_task_ids"]) == 1
    finally:
        await ckpt.close()


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_llm_byok_smoke(tmp_path: Path, sqlite_uow_factory, cipher) -> None:
    base_url = os.environ.get("ONCUE_TEST_LLM_BASE_URL", "")
    model = os.environ.get("ONCUE_TEST_LLM_MODEL", "")
    api_key = os.environ.get("ONCUE_TEST_LLM_API_KEY", "")
    if not base_url or not model:
        pytest.skip("ONCUE_TEST_LLM_BASE_URL / ONCUE_TEST_LLM_MODEL not configured")

    settings = Settings(
        data_dir=tmp_path,
        llm_base_url=base_url,
        llm_model=model,
        llm_api_key=api_key,
    )
    provider = OpenAICompatibleLLMProvider(settings=settings, uow_factory=sqlite_uow_factory, cipher=cipher)
    res = await provider.test_connection()
    assert res["ok"] is True


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_llm_ingest_multi_user_alignment_and_time_anchors(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    base_url = os.environ.get("ONCUE_TEST_LLM_BASE_URL", "")
    model = os.environ.get("ONCUE_TEST_LLM_MODEL", "")
    api_key = os.environ.get("ONCUE_TEST_LLM_API_KEY", "")
    if not base_url or not model:
        pytest.skip("ONCUE_TEST_LLM_BASE_URL / ONCUE_TEST_LLM_MODEL not configured")

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_ww, _ = auth.register_user(username="wangwei", display_name="王伟", password="password123")
    u_wl, _ = auth.register_user(username="wanglei", display_name="王磊", password="password123")
    auth.update_preferences(u_chen.user_id, work_preset=WorkPreset.STANDARD_9_18)
    auth.update_preferences(u_ww.user_id, work_preset=WorkPreset.DEV_10_20)
    auth.update_preferences(u_wl.user_id, work_preset=WorkPreset.STANDARD_9_18)

    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_ww = Principal("user", u_ww.user_id, None, ALL_USER_PERMISSIONS)
    p_wl = Principal("user", u_wl.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_chen, name="沙龙协作群", scope_id="scope_team")
    _, inv_ww = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_ww, inv_ww)
    _, inv_wl = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_wl, inv_wl)

    # Set distinct aliases for colliding surnames & add a SHADOW member 阿杰
    with sqlite_uow_factory() as uow:
        uow.scopes.save_member(ScopeMember(scope.scope_id, u_ww.user_id, "王伟", ["前端小王"], MemberStatus.ACTIVE))
        uow.scopes.save_member(ScopeMember(scope.scope_id, u_wl.user_id, "王磊", ["测试小王"], MemberStatus.ACTIVE))
        uow.commit()
    shadow_aj = scope_svc.add_shadow_member(
        p_chen, scope.scope_id, display_name="阿杰", unique_aliases=["摄影师"]
    )

    settings = Settings(
        data_dir=tmp_path,
        llm_base_url=base_url,
        llm_model=model,
        llm_api_key=api_key,
    )
    provider = OpenAICompatibleLLMProvider(settings=settings, uow_factory=sqlite_uow_factory, cipher=cipher)
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "live_ckpt.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: provider,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )

        # Case 1: self_composer delegating to SHADOW member alias
        r1 = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="让摄影师明天下午下班前把活动摄影样片传我",
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert r1.status == "WAITING_HUMAN"
        d1 = r1.interrupt_payload["drafts"][0]
        print("LIVE CASE 1 DRAFTS:", r1.interrupt_payload["drafts"])
        assert d1["assignee_id"] == shadow_aj.user_id
        assert d1["time_mode"] == "EXACT"
        assert d1["exact_datetime"].startswith("2026-12-04T18:00:00")

        # Case 2: pasted_dm_to_me vs pasted_dm_from_me ("你" + "明天一早" / "明天下班前" + work preset contrast)
        r2_to_me = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="你明天一早把签到表导出来",
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, None, "pasted_dm_to_me"),
        )
        assert r2_to_me.status == "WAITING_HUMAN"
        d2_a = r2_to_me.interrupt_payload["drafts"][0]
        print("LIVE CASE 2A DRAFTS:", r2_to_me.interrupt_payload["drafts"])
        assert d2_a["assignee_id"] == u_chen.user_id
        assert d2_a["exact_datetime"].startswith("2026-12-04T09:00:00")

        r2_from_me = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="你明天下班前把登录页联调好",
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, u_ww.user_id, "pasted_dm_from_me"),
        )
        assert r2_from_me.status == "WAITING_HUMAN"
        d2_b = r2_from_me.interrupt_payload["drafts"][0]
        print("LIVE CASE 2B DRAFTS:", r2_from_me.interrupt_payload["drafts"])
        assert d2_b["assignee_id"] == u_ww.user_id
        # Wang Wei uses DEV_10_20 -> WORK_END resolves deterministically to 20:00!
        assert d2_b["exact_datetime"].startswith("2026-12-04T20:00:00")

        # Case 3: multi-speaker group_chat with exact alias, shared-surname collision, and outsider
        group_log = (
            "老陈: 我周五上午定沙龙主持稿。\n"
            "前端小王 14:20: 我周五下班前把报名表单发布。\n"
            "测试小王: 让老王周五下午核对预算，再找外部设计师当天给海报终稿。"
        )
        r3 = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text=group_log,
            mode="parse",
            perspective=PerspectiveMeta(u_chen.user_id, None, "group_chat"),
        )
        assert r3.status == "WAITING_HUMAN"
        drafts3 = r3.interrupt_payload["drafts"]
        print("LIVE CASE 3 DRAFTS:", drafts3)
        assert len(drafts3) >= 3
        by_assignee = [d["assignee_id"] for d in drafts3]
        assert u_chen.user_id in by_assignee
        assert u_ww.user_id in by_assignee
        assert "UNASSIGNED" in by_assignee
    finally:
        await ckpt.close()


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_llm_planner_zero_hard_conflict(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    base_url = os.environ.get("ONCUE_TEST_LLM_BASE_URL", "")
    model = os.environ.get("ONCUE_TEST_LLM_MODEL", "")
    api_key = os.environ.get("ONCUE_TEST_LLM_API_KEY", "")
    if not base_url or not model:
        pytest.skip("ONCUE_TEST_LLM_BASE_URL / ONCUE_TEST_LLM_MODEL not configured")

    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher)
    scope_svc = ScopeService(sqlite_uow_factory, fixed_clock, id_gen)
    task_svc = TaskService(sqlite_uow_factory, fixed_clock, id_gen)
    fact_svc = FactService(sqlite_uow_factory, fixed_clock, id_gen)
    reb_svc = RebalanceService(sqlite_uow_factory, fixed_clock, id_gen)

    u_chen, _ = auth.register_user(username="chen", display_name="老陈", password="password123")
    u_wang, _ = auth.register_user(username="wang", display_name="小王", password="password123")
    p_chen = Principal("user", u_chen.user_id, None, ALL_USER_PERMISSIONS)
    p_wang = Principal("user", u_wang.user_id, None, ALL_USER_PERMISSIONS)

    scope = scope_svc.create_scope(p_chen, name="发布会组", scope_id="scope_launch")
    _, inv = scope_svc.create_invite(p_chen, scope.scope_id)
    scope_svc.accept_invite(p_wang, inv)

    hard_slot = fixed_clock.now().replace(hour=14, minute=0, second=0, microsecond=0)
    task_svc.create_task(
        p_wang,
        u_wang.personal_scope_id,
        title="私人牙医预约",
        due_at=hard_slot,
        duration_minutes=120,
        time_mode=TimeMode.EXACT,
        rigidity=Rigidity.HARD_LOCK,
    )

    settings = Settings(
        data_dir=tmp_path,
        llm_base_url=base_url,
        llm_model=model,
        llm_api_key=api_key,
    )
    provider = OpenAICompatibleLLMProvider(settings=settings, uow_factory=sqlite_uow_factory, cipher=cipher)
    bus = HybridEventBus(sqlite_uow_factory, fixed_clock, id_gen)
    ckpt = ManagedSQLiteCheckpointer(tmp_path / "live_plan_ckpt.db")
    saver = await ckpt.open()
    try:
        runner = GraphRunner(
            uow_factory=sqlite_uow_factory,
            clock=fixed_clock,
            id_gen=id_gen,
            llm_factory=lambda _p, _s: provider,
            llm_configured_fn=lambda _p, _s: True,
            task_service=task_svc,
            fact_service=fact_svc,
            rebalance_service=reb_svc,
            event_bus=bus,
            checkpointer=saver,
        )
        run = await runner.start_ingest(
            p_chen,
            scope.scope_id,
            raw_text="安排小王今天 14:00 到 15:00 做直播推流联调，并在之后由老陈做开播前检查",
            mode="plan",
            perspective=PerspectiveMeta(u_chen.user_id, None, "self_composer"),
        )
        assert run.status == "WAITING_HUMAN"
        assert run.interrupt_payload["conflicts"] == []
        assert len(run.interrupt_payload["drafts"]) >= 2
    finally:
        await ckpt.close()
