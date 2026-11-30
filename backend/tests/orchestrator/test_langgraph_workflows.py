"""L3 orchestrator tests (test-scoped deterministic LLM driver + @pytest.mark.live_llm smoke)."""

from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path
from typing import Any, TypeVar

import pytest
from oncue.domain.models import (
    AuthMode,
    PerspectiveMeta,
    Principal,
    Rigidity,
    TaskAction,
    TimeMode,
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
from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.orchestrator.runner import GraphRunner
from oncue.orchestrator.schemas import (
    ArchiveQueryPlan,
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
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher, AuthMode.MULTI_USER)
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
            ArchiveQueryPlan(needs_archive_lookup=True, search_queries=["沙龙场地"], fact_keywords=[]),
            IngestExtractionOutput(
                tasks=[
                    ExtractedTaskItem(
                        draft_id="d_1",
                        title="测场地投影仪并贴签到码",
                        checklist=["测转接头", "贴二维码"],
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
            llm_factory=lambda _uid: driver,
            llm_configured_fn=lambda _uid: True,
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
        drafts = rec.interrupt_payload["drafts"]
        assert len(drafts) == 2
        # d_1 resolved WORK_END deterministically to 18:00+08:00
        assert drafts[0]["exact_datetime"].startswith("2026-12-03T18:00:00")
        # d_2 clamped outsider -> UNASSIGNED and naive datetime -> TBD
        assert drafts[1]["assignee_id"] == "UNASSIGNED"
        assert drafts[1]["time_mode"] == "TBD"

        # Human approves after assigning d_2 to Chen
        drafts[1]["assignee_id"] = u_chen.user_id
        resumed = await runner.resume_run(p_chen, rec.run_id, {"approved_tasks": drafts, "approved_facts": []})
        assert resumed.status == "COMPLETED"
        assert len(resumed.result["committed_task_ids"]) == 2
    finally:
        await ckpt.close()


@pytest.mark.asyncio
async def test_planner_graph_verify_fix_loop_and_negotiation_persistence(
    tmp_path: Path, sqlite_uow_factory, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    auth = AuthService(sqlite_uow_factory, fixed_clock, id_gen, hasher, cipher, AuthMode.MULTI_USER)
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
            llm_factory=lambda _uid: driver,
            llm_configured_fn=lambda _uid: True,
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
        res_plan = await runner.resume_run(p_chen, plan_run.run_id, {})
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
        neg_run2 = await runner.resume_run(p_wang, neg_run.run_id, {"action": "replan", "reason": "对方不同意"})
        assert neg_run2.status == "WAITING_HUMAN"
        assert neg_run2.interrupt_payload["round_count"] == 2
        # Finalize decline
        neg_done = await runner.resume_run(p_wang, neg_run.run_id, {"action": "decide", "decision": "decline"})
        assert neg_done.status == "COMPLETED"
        assert neg_done.result["final_status"] == "DECLINED"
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
