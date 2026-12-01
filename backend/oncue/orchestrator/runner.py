"""GraphRunner managing lifecycle, SqliteSaver checkpoints, interrupts, and SSE progress events."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.types import Command

from oncue.domain.errors import ForbiddenScopeError, LLMNotConfiguredError, NotFoundError
from oncue.domain.models import PerspectiveMeta, Principal
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, UnitOfWork
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access
from oncue.domain.services import FactService, RebalanceService, TaskService
from oncue.orchestrator.ingest_graph import build_ingest_graph
from oncue.orchestrator.negotiation_graph import build_negotiation_graph
from oncue.orchestrator.planner_graph import build_planner_graph


@dataclass(slots=True)
class RunRecord:
    run_id: str
    graph_name: Literal["ingest", "planner", "negotiation"]
    owner_user_id: str
    scope_id: str | None
    status: Literal["RUNNING", "WAITING_HUMAN", "COMPLETED", "FAILED", "CANCELLED"]
    stage: str
    interrupt_payload: dict[str, Any] | None = None
    result: dict[str, Any] = field(default_factory=dict)
    error_code: str | None = None
    error_detail: str | None = None


class GraphRunner:
    def __init__(
        self,
        *,
        uow_factory: Callable[[], UnitOfWork],
        clock: Clock,
        id_gen: IdGenerator,
        llm_factory: Callable[[str | None], LLMProvider],
        llm_configured_fn: Callable[[str | None], bool],
        quota_check_fn: Callable[[str], Any] | None = None,
        task_service: TaskService,
        fact_service: FactService,
        rebalance_service: RebalanceService,
        event_bus: EventBus,
        checkpointer: BaseCheckpointSaver[Any],
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._llm_configured_fn = llm_configured_fn
        self._quota_check_fn = quota_check_fn
        self._event_bus = event_bus
        self._runs: dict[str, RunRecord] = {}

        self._ingest_graph = build_ingest_graph(
            uow_factory=uow_factory,
            clock=clock,
            id_gen=id_gen,
            llm_factory=llm_factory,
            task_service=task_service,
            fact_service=fact_service,
            checkpointer=checkpointer,
            stage_callback=self._on_stage,
        )
        self._planner_graph = build_planner_graph(
            uow_factory=uow_factory,
            clock=clock,
            llm_factory=llm_factory,
            task_service=task_service,
            checkpointer=checkpointer,
            stage_callback=self._on_stage,
        )
        self._negotiation_graph = build_negotiation_graph(
            uow_factory=uow_factory,
            clock=clock,
            llm_factory=llm_factory,
            rebalance_service=rebalance_service,
            checkpointer=checkpointer,
            stage_callback=self._on_stage,
        )

    async def _on_stage(self, run_id: str, stage: str) -> None:
        rec = self._runs.get(run_id)
        if rec is None:
            return
        rec.stage = stage
        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type="run.stage_changed",
                occurred_at=self._clock.now(),
                scope_id=rec.scope_id,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload={"run_id": run_id, "graph_name": rec.graph_name, "stage": stage},
            )
            uow.commit()
        await self._event_bus.publish([ev])

    async def start_ingest(
        self,
        principal: Principal,
        scope_id: str,
        *,
        raw_text: str,
        mode: Literal["auto", "parse", "plan", "batch"] = "auto",
        perspective: PerspectiveMeta,
    ) -> RunRecord:
        ensure_permission(principal, "ingest:run")
        if not principal.user_id:
            raise ForbiddenScopeError("AI 编排入口需要真实用户主体。")
        with self._uow_factory() as uow:
            is_member = uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

        if not self._llm_configured_fn(principal.user_id):
            raise LLMNotConfiguredError(
                "尚未配置可用服务端大模型，请联系管理员在系统后台配置，或使用零 LLM 结构化直建。"
            )
        if self._quota_check_fn is not None:
            self._quota_check_fn(principal.user_id)

        use_planner = mode == "plan" or (
            mode == "auto" and any(kw in raw_text for kw in ("规划", "分工方案", "沙龙分工"))
        )
        graph_name: Literal["ingest", "planner"] = "planner" if use_planner else "ingest"
        run_id = self._id_gen.new_id("run")
        rec = RunRecord(
            run_id=run_id,
            graph_name=graph_name,
            owner_user_id=principal.user_id,
            scope_id=scope_id,
            status="RUNNING",
            stage="starting",
        )
        self._runs[run_id] = rec
        config = {"configurable": {"thread_id": run_id}}

        try:
            if use_planner:
                out = await self._planner_graph.ainvoke(
                    {
                        "run_id": run_id,
                        "scope_id": scope_id,
                        "actor_id": principal.user_id,
                        "permissions": sorted(principal.permissions),
                        "allowed_scope_ids": (
                            sorted(principal.allowed_scope_ids) if principal.allowed_scope_ids is not None else None
                        ),
                        "goal_text": raw_text,
                        "perspective": {
                            "speaker_id": perspective.speaker_id,
                            "addressee_id": perspective.addressee_id,
                            "input_mode": perspective.input_mode,
                        },
                    },
                    config=config,
                )
            else:
                out = await self._ingest_graph.ainvoke(
                    {
                        "run_id": run_id,
                        "scope_id": scope_id,
                        "actor_id": principal.user_id,
                        "permissions": sorted(principal.permissions),
                        "allowed_scope_ids": (
                            sorted(principal.allowed_scope_ids) if principal.allowed_scope_ids is not None else None
                        ),
                        "raw_text": raw_text,
                        "mode": mode,
                        "perspective": {
                            "speaker_id": perspective.speaker_id,
                            "addressee_id": perspective.addressee_id,
                            "input_mode": perspective.input_mode,
                        },
                    },
                    config=config,
                )
            await self._finalize_invoke_output(rec, out)
        except Exception as exc:
            await self._record_failure(rec, exc)
            raise
        return rec

    async def start_negotiation(
        self,
        principal: Principal,
        *,
        rebalance_id: str,
    ) -> RunRecord:
        ensure_permission(principal, "rebalance:act")
        if not principal.user_id:
            raise ForbiddenScopeError("协商编排需要真实用户身份。")
        if not self._llm_configured_fn(principal.user_id):
            raise LLMNotConfiguredError("尚未配置可用服务端大模型。")
        if self._quota_check_fn is not None:
            self._quota_check_fn(principal.user_id)

        run_id = self._id_gen.new_id("run")
        rec = RunRecord(
            run_id=run_id,
            graph_name="negotiation",
            owner_user_id=principal.user_id,
            scope_id=None,
            status="RUNNING",
            stage="starting",
        )
        self._runs[run_id] = rec
        config = {"configurable": {"thread_id": run_id}}
        try:
            out = await self._negotiation_graph.ainvoke(
                {
                    "run_id": run_id,
                    "rebalance_id": rebalance_id,
                    "actor_id": principal.user_id,
                    "permissions": sorted(principal.permissions),
                },
                config=config,
            )
            await self._finalize_invoke_output(rec, out)
        except Exception as exc:
            await self._record_failure(rec, exc)
            raise
        return rec

    def get_run(self, principal: Principal, run_id: str) -> RunRecord:
        rec = self._runs.get(run_id)
        if rec is None:
            raise NotFoundError("编排运行记录不存在。")
        if rec.owner_user_id != principal.user_id:
            raise ForbiddenScopeError("无权查看他人编排运行记录。")
        return rec

    async def resume_run(
        self,
        principal: Principal,
        run_id: str,
        resume_payload: dict[str, Any],
    ) -> RunRecord:
        rec = self.get_run(principal, run_id)
        graph = (
            self._planner_graph
            if rec.graph_name == "planner"
            else (self._negotiation_graph if rec.graph_name == "negotiation" else self._ingest_graph)
        )
        config = {"configurable": {"thread_id": run_id}}
        rec.status = "RUNNING"
        effective_resume = resume_payload if resume_payload else {"confirmed": True}
        try:
            out = await graph.ainvoke(Command(resume=effective_resume), config=config)
            await self._finalize_invoke_output(rec, out)
        except Exception as exc:
            await self._record_failure(rec, exc)
            raise
        return rec

    async def cancel_run(self, principal: Principal, run_id: str) -> RunRecord:
        rec = self.get_run(principal, run_id)
        rec.status = "CANCELLED"
        rec.stage = "cancelled"
        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type="run.cancelled",
                occurred_at=self._clock.now(),
                scope_id=rec.scope_id,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload={"run_id": rec.run_id, "graph_name": rec.graph_name},
            )
            uow.commit()
        await self._event_bus.publish([ev])
        return rec

    async def _finalize_invoke_output(self, rec: RunRecord, out: dict[str, Any]) -> None:
        interrupts = out.get("__interrupt__")
        if interrupts:
            first = interrupts[0]
            payload = getattr(first, "value", first)
            rec.status = "WAITING_HUMAN"
            rec.stage = "waiting_human"
            rec.interrupt_payload = payload if isinstance(payload, dict) else {"value": payload}
            ev_type = "run.interrupted"
            ev_payload: dict[str, Any] = {
                "run_id": rec.run_id,
                "graph_name": rec.graph_name,
                "interrupt": rec.interrupt_payload,
            }
        else:
            rec.status = "COMPLETED"
            rec.stage = "completed"
            rec.interrupt_payload = None
            rec.result = {
                "committed_task_ids": out.get("committed_task_ids", []),
                "committed_fact_ids": out.get("committed_fact_ids", []),
                "final_status": out.get("final_status"),
            }
            ev_type = "run.completed"
            ev_payload = {"run_id": rec.run_id, "graph_name": rec.graph_name, "result": rec.result}

        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type=ev_type,
                occurred_at=self._clock.now(),
                scope_id=rec.scope_id,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload=ev_payload,
            )
            uow.commit()
        await self._event_bus.publish([ev])

    async def _record_failure(self, rec: RunRecord, exc: Exception) -> None:
        rec.status = "FAILED"
        rec.stage = "failed"
        rec.error_code = getattr(exc, "code", "ORCHESTRATOR_ERROR")
        rec.error_detail = str(exc)
        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type="run.failed",
                occurred_at=self._clock.now(),
                scope_id=rec.scope_id,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload={
                    "run_id": rec.run_id,
                    "graph_name": rec.graph_name,
                    "error_code": rec.error_code,
                    "detail": rec.error_detail,
                },
            )
            uow.commit()
        await self._event_bus.publish([ev])
