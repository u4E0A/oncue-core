"""GraphRunner managing lifecycle, SqliteSaver checkpoints, interrupts, and SSE progress events."""

from __future__ import annotations

import asyncio
import contextlib
import inspect
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.types import Command

from oncue.domain.errors import (
    DomainError,
    ForbiddenScopeError,
    LLMNotConfiguredError,
    LLMUpstreamError,
    NotFoundError,
    RateLimitedError,
    ValidationError,
)
from oncue.domain.models import PerspectiveMeta, Principal
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, UnitOfWork
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access
from oncue.domain.services import FactService, RebalanceService, TaskService
from oncue.orchestrator.ingest_graph import build_ingest_graph, split_ingest_chunks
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
        quota_refund_fn: Callable[[str, int], Any] | None = None,
        task_service: TaskService,
        fact_service: FactService,
        rebalance_service: RebalanceService,
        event_bus: EventBus,
        checkpointer: BaseCheckpointSaver[Any],
        ingest_max_chars: int = 30_000,
        plan_max_chars: int = 4_000,
        ingest_chunk_size: int = 1_600,
        ingest_max_chunks: int = 10,
        ai_max_concurrency_per_user: int = 2,
        max_cached_runs: int = 500,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._llm_configured_fn = llm_configured_fn
        self._quota_check_fn = quota_check_fn
        self._quota_refund_fn = quota_refund_fn
        self._quota_accepts_units = False
        if quota_check_fn is not None:
            try:
                sig = inspect.signature(quota_check_fn)
                params = [
                    p
                    for p in sig.parameters.values()
                    if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
                ]
                has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in sig.parameters.values())
                has_units_kw = "units" in sig.parameters
                self._quota_accepts_units = has_varargs or has_units_kw or len(params) >= 2
            except (TypeError, ValueError):
                self._quota_accepts_units = False
        self._event_bus = event_bus
        self._runs: dict[str, RunRecord] = {}
        self._active_runs_by_user: dict[str, int] = {}
        self._active_tasks: dict[str, asyncio.Task[Any]] = {}
        self._ingest_max_chars = max(500, int(ingest_max_chars))
        self._plan_max_chars = max(200, int(plan_max_chars))
        self._ingest_chunk_size = max(400, int(ingest_chunk_size))
        self._ingest_max_chunks = max(1, int(ingest_max_chunks))
        self._ai_max_concurrency_per_user = max(1, int(ai_max_concurrency_per_user))
        self._max_cached_runs = max(20, int(max_cached_runs))

        self._ingest_graph = build_ingest_graph(
            uow_factory=uow_factory,
            clock=clock,
            id_gen=id_gen,
            llm_factory=llm_factory,
            task_service=task_service,
            fact_service=fact_service,
            checkpointer=checkpointer,
            event_bus=event_bus,
            stage_callback=self._on_stage,
            chunk_size=self._ingest_chunk_size,
            max_chunks=self._ingest_max_chunks,
        )
        self._planner_graph = build_planner_graph(
            uow_factory=uow_factory,
            clock=clock,
            llm_factory=llm_factory,
            task_service=task_service,
            checkpointer=checkpointer,
            event_bus=event_bus,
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

    async def _on_stage(self, run_id: str, stage: str, meta: dict[str, Any] | None = None) -> None:
        rec = self._runs.get(run_id)
        if rec is None:
            return
        rec.stage = stage
        payload: dict[str, Any] = {"run_id": run_id, "graph_name": rec.graph_name, "stage": stage}
        if meta:
            payload.update(meta)
        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type="run.stage_changed",
                occurred_at=self._clock.now(),
                scope_id=rec.scope_id,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload=payload,
            )
            uow.commit()
        await self._event_bus.publish([ev])

    def _consume_quota(self, user_id: str, units: int) -> None:
        if self._quota_check_fn is None:
            return
        if self._quota_accepts_units:
            self._quota_check_fn(user_id, units)  # type: ignore[call-arg]
        else:
            self._quota_check_fn(user_id)

    def _refund_quota_safe(self, user_id: str, units: int) -> None:
        if self._quota_refund_fn is None or units <= 0:
            return
        with contextlib.suppress(Exception):
            self._quota_refund_fn(user_id, units)

    def _acquire_user_slot(self, user_id: str) -> None:
        active = self._active_runs_by_user.get(user_id, 0)
        if active >= self._ai_max_concurrency_per_user:
            raise RateLimitedError(
                "当前有多个 AI 分析任务正在处理，请稍候再试。",
                meta={
                    "limit": self._ai_max_concurrency_per_user,
                    "window_seconds": 3,
                    "retry_after_seconds": 3,
                },
            )
        self._active_runs_by_user[user_id] = active + 1

    def _release_user_slot(self, user_id: str) -> None:
        cur = self._active_runs_by_user.get(user_id, 0)
        if cur <= 1:
            self._active_runs_by_user.pop(user_id, None)
        else:
            self._active_runs_by_user[user_id] = cur - 1

    def _evict_runs_if_needed(self, keep_run_id: str) -> None:
        if len(self._runs) <= self._max_cached_runs:
            return
        terminal_ids = [
            rid
            for rid, rec in self._runs.items()
            if rid != keep_run_id and rec.status in {"COMPLETED", "FAILED", "CANCELLED"}
        ]
        for rid in terminal_ids:
            if len(self._runs) <= self._max_cached_runs:
                break
            del self._runs[rid]
        if len(self._runs) <= self._max_cached_runs:
            return
        for rid in list(self._runs.keys()):
            if len(self._runs) <= self._max_cached_runs:
                break
            if rid != keep_run_id and self._runs[rid].status != "RUNNING":
                del self._runs[rid]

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
            raise ForbiddenScopeError("AI 拆解需要登录用户身份。")
        with self._uow_factory() as uow:
            is_member = uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)

        if not raw_text.strip():
            raise ValidationError("输入内容不能为空。")
        max_chars = self._plan_max_chars if mode == "plan" else self._ingest_max_chars
        if len(raw_text) > max_chars:
            raise DomainError(
                f"输入文本超出单次上限（{len(raw_text)}/{max_chars} 字），请分段后再提交。",
                code="INPUT_TOO_LARGE",
                http_status=413,
                title="Input text exceeds maximum allowed length",
                meta={"max_chars": max_chars, "actual_chars": len(raw_text), "mode": mode},
            )

        required_units = 1
        if mode != "plan" and (mode == "batch" or len(raw_text) > 2000):
            chunks = split_ingest_chunks(raw_text, chunk_size=self._ingest_chunk_size)
            if len(chunks) > self._ingest_max_chunks:
                raise DomainError(
                    f"输入文本分段数超出单次上限（{len(chunks)}/{self._ingest_max_chunks} 段），请拆分后再导入。",
                    code="INPUT_TOO_LARGE",
                    http_status=413,
                    title="Input exceeds maximum chunk limit",
                    meta={"max_chunks": self._ingest_max_chunks, "actual_chunks": len(chunks)},
                )
            required_units = len(chunks)

        if not self._llm_configured_fn(principal.user_id):
            raise LLMNotConfiguredError(
                "尚未配置可用 AI 模型，请联系管理员在系统后台配置，或使用「直接创建」。"
            )

        use_planner = mode == "plan"
        graph_name: Literal["ingest", "planner"] = "planner" if use_planner else "ingest"
        run_id = self._id_gen.new_id("run")
        persp_dict = {
            "speaker_id": perspective.speaker_id,
            "addressee_id": perspective.addressee_id,
            "input_mode": perspective.input_mode,
        }
        common_state: dict[str, Any] = {
            "run_id": run_id,
            "scope_id": scope_id,
            "actor_id": principal.user_id,
            "permissions": sorted(principal.permissions),
            "allowed_scope_ids": (
                sorted(principal.allowed_scope_ids) if principal.allowed_scope_ids is not None else None
            ),
            "perspective": persp_dict,
        }

        rec: RunRecord | None = None
        charged_units = 0
        self._acquire_user_slot(principal.user_id)
        cur_task = asyncio.current_task()
        if cur_task is not None:
            self._active_tasks[run_id] = cur_task
        try:
            self._consume_quota(principal.user_id, required_units)
            charged_units = required_units
            rec = RunRecord(
                run_id=run_id,
                graph_name=graph_name,
                owner_user_id=principal.user_id,
                scope_id=scope_id,
                status="RUNNING",
                stage="starting",
            )
            self._runs[run_id] = rec
            self._evict_runs_if_needed(run_id)
            if use_planner:
                out = await self._planner_graph.ainvoke(
                    {**common_state, "goal_text": raw_text},
                    config={"configurable": {"thread_id": f"{run_id}:planner"}},
                )
            else:
                out = await self._ingest_graph.ainvoke(
                    {**common_state, "raw_text": raw_text, "mode": mode},
                    config={"configurable": {"thread_id": f"{run_id}:ingest"}},
                )
                if mode == "auto" and out.get("handoff_to_planner"):
                    rec.graph_name = "planner"
                    out = await self._planner_graph.ainvoke(
                        {**common_state, "goal_text": raw_text},
                        config={"configurable": {"thread_id": f"{run_id}:planner"}},
                    )
            if rec.status == "CANCELLED":
                return rec
            await self._finalize_invoke_output(rec, out)
        except asyncio.CancelledError:
            self._refund_quota_safe(principal.user_id, charged_units)
            if rec is not None and rec.status == "CANCELLED":
                return rec
            if rec is not None:
                rec.status = "CANCELLED"
                rec.stage = "cancelled"
            raise
        except Exception as exc:
            if isinstance(exc, LLMUpstreamError) and charged_units > 0:
                self._refund_quota_safe(principal.user_id, charged_units)
            if rec is not None:
                await self._record_failure(rec, exc)
            raise
        finally:
            self._active_tasks.pop(run_id, None)
            self._release_user_slot(principal.user_id)
        return rec

    async def start_negotiation(
        self,
        principal: Principal,
        *,
        rebalance_id: str,
    ) -> RunRecord:
        ensure_permission(principal, "rebalance:act")
        if not principal.user_id:
            raise ForbiddenScopeError("协商分析需要登录用户身份。")
        if not self._llm_configured_fn(principal.user_id):
            raise LLMNotConfiguredError("尚未配置可用 AI 模型。")

        run_id = self._id_gen.new_id("run")
        rec: RunRecord | None = None
        charged_units = 0
        self._acquire_user_slot(principal.user_id)
        cur_task = asyncio.current_task()
        if cur_task is not None:
            self._active_tasks[run_id] = cur_task
        try:
            self._consume_quota(principal.user_id, 1)
            charged_units = 1
            rec = RunRecord(
                run_id=run_id,
                graph_name="negotiation",
                owner_user_id=principal.user_id,
                scope_id=None,
                status="RUNNING",
                stage="starting",
            )
            self._runs[run_id] = rec
            self._evict_runs_if_needed(run_id)
            config = {"configurable": {"thread_id": f"{run_id}:negotiation"}}
            out = await self._negotiation_graph.ainvoke(
                {
                    "run_id": run_id,
                    "rebalance_id": rebalance_id,
                    "actor_id": principal.user_id,
                    "permissions": sorted(principal.permissions),
                },
                config=config,
            )
            if rec.status == "CANCELLED":
                return rec
            await self._finalize_invoke_output(rec, out)
        except asyncio.CancelledError:
            self._refund_quota_safe(principal.user_id, charged_units)
            if rec is not None and rec.status == "CANCELLED":
                return rec
            if rec is not None:
                rec.status = "CANCELLED"
                rec.stage = "cancelled"
            raise
        except Exception as exc:
            if isinstance(exc, LLMUpstreamError) and charged_units > 0:
                self._refund_quota_safe(principal.user_id, charged_units)
            if rec is not None:
                await self._record_failure(rec, exc)
            raise
        finally:
            self._active_tasks.pop(run_id, None)
            self._release_user_slot(principal.user_id)
        return rec

    def get_run(self, principal: Principal, run_id: str) -> RunRecord:
        rec = self._runs.get(run_id)
        if rec is None:
            raise NotFoundError("处理记录不存在。")
        if rec.owner_user_id != principal.user_id:
            raise ForbiddenScopeError("无权查看他人的处理记录。")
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
        config = {"configurable": {"thread_id": f"{run_id}:{rec.graph_name}"}}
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
        active_task = self._active_tasks.pop(run_id, None)
        if active_task is not None and not active_task.done() and active_task is not asyncio.current_task():
            active_task.cancel()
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
