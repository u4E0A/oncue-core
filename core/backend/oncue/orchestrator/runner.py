"""Durable GraphRunner backed by SQL `ai_runs`, LangGraph checkpoints, and idempotent quota ledger."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import threading
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.types import Command

from oncue.domain.errors import (
    DomainError,
    ForbiddenScopeError,
    LLMNotConfiguredError,
    LLMUpstreamError,
    NotFoundError,
    RateLimitedError,
    UnauthorizedError,
    ValidationError,
    VersionConflictError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    BATCH_THRESHOLD_CHARS,
    AIRunRecord,
    BotAuditLog,
    BotKind,
    PerspectiveMeta,
    Principal,
)
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, LLMRole, UoWFactory
from oncue.domain.rules.privacy import ensure_permission, is_personal_scope
from oncue.domain.services import FactService, RebalanceService, TaskService
from oncue.domain.services.auth.credentials import resolve_active_bot_principal_in_uow
from oncue.domain.services.common import require_scope_access
from oncue.domain.services.resource_owner import resolve_scope_resource_owner
from oncue.orchestrator.common import serialize_principal_for_state
from oncue.orchestrator.ingest_graph import build_ingest_graph, split_ingest_chunks
from oncue.orchestrator.negotiation_graph import build_negotiation_graph
from oncue.orchestrator.planner_graph import build_planner_graph

logger = logging.getLogger(__name__)


def _compute_draft_hash(payload: dict[str, Any] | None) -> str | None:
    if payload is None:
        return None
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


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
    initiator_principal_type: Literal["user", "pat", "bot", "bridge"] = "user"
    initiator_token_id: str | None = None
    initiator_bot_kind: BotKind | None = None
    quota_request_id: str | None = None
    charged_units: int = 0
    draft_hash: str | None = None

    @classmethod
    def from_sql(cls, row: AIRunRecord) -> RunRecord:
        return cls(
            run_id=row.run_id,
            graph_name=row.graph_name,
            owner_user_id=row.owner_user_id,
            scope_id=row.scope_id,
            status=row.status,
            stage=row.stage,
            interrupt_payload=row.interrupt_payload,
            result=dict(row.result),
            error_code=row.error_code,
            error_detail=row.error_detail,
            initiator_principal_type=row.initiator_principal_type,
            initiator_token_id=row.initiator_token_id,
            initiator_bot_kind=row.initiator_bot_kind,
            quota_request_id=row.quota_request_id,
            charged_units=row.charged_units,
            draft_hash=row.draft_hash,
        )


class GraphRunner:
    def __init__(
        self,
        *,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        llm_factory: Callable[[Principal, str | None], LLMProvider],
        llm_configured_fn: Callable[[Principal, str | None], bool],
        quota_check_fn: Callable[..., str] | None = None,
        quota_refund_fn: Callable[[str | None], Any] | None = None,
        slot_acquire_fn: Callable[[str, str], bool] | None = None,
        slot_release_fn: Callable[[str, str], None] | None = None,
        remote_cancel_fn: Callable[[str], Awaitable[None]] | None = None,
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
        self._slot_acquire_fn = slot_acquire_fn
        self._slot_release_fn = slot_release_fn
        self._remote_cancel_fn = remote_cancel_fn
        self._event_bus = event_bus
        self._runs: dict[str, RunRecord] = {}
        self._active_tasks: dict[str, asyncio.Task[Any]] = {}
        self._ingest_max_chars = max(500, int(ingest_max_chars))
        self._plan_max_chars = max(200, int(plan_max_chars))
        self._ingest_chunk_size = max(400, int(ingest_chunk_size))
        self._ingest_max_chunks = max(1, int(ingest_max_chunks))
        self._ai_max_concurrency_per_user = max(1, int(ai_max_concurrency_per_user))
        self._max_cached_runs = max(20, int(max_cached_runs))
        # Track active principal context per run so graphs resolve Bot-isolated LLM providers.
        self._run_principals: dict[str, tuple[Principal, str | None]] = {}
        self._local_slot_lock = threading.Lock()
        self._local_slots: dict[str, set[str]] = {}

        self._llm_factory_principal = llm_factory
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
        self._graphs: dict[str, Any] = {
            "ingest": self._ingest_graph,
            "planner": self._planner_graph,
            "negotiation": self._negotiation_graph,
        }

    def _persist_run(self, rec: RunRecord) -> None:
        now = self._clock.now()
        with self._uow_factory() as uow:
            uow.ai_runs.save(
                AIRunRecord(
                    run_id=rec.run_id,
                    graph_name=rec.graph_name,
                    owner_user_id=rec.owner_user_id,
                    initiator_principal_type=rec.initiator_principal_type,
                    initiator_token_id=rec.initiator_token_id,
                    initiator_bot_kind=rec.initiator_bot_kind,
                    scope_id=rec.scope_id,
                    quota_request_id=rec.quota_request_id,
                    charged_units=rec.charged_units,
                    status=rec.status,
                    stage=rec.stage,
                    interrupt_payload=rec.interrupt_payload,
                    draft_hash=rec.draft_hash,
                    result=rec.result,
                    error_code=rec.error_code,
                    error_detail=rec.error_detail,
                    created_at=now,
                    updated_at=now,
                )
            )
            uow.commit()

    def handle_remote_cancel(self, run_id: str) -> None:
        active_task = self._active_tasks.pop(run_id, None)
        rec = self._runs.get(run_id)
        if rec is not None:
            rec.status = "CANCELLED"
            rec.stage = "cancelled"
        if active_task is not None and not active_task.done() and active_task is not asyncio.current_task():
            active_task.cancel()

    async def _emit_run_event(
        self,
        rec: RunRecord,
        *,
        event_type: str,
        payload: dict[str, Any],
    ) -> None:
        enriched = {"scope_id": rec.scope_id, "status": rec.status, **payload}
        with self._uow_factory() as uow:
            ev = uow.events.append_event(
                event_uid=self._id_gen.new_id("evt"),
                event_type=event_type,
                occurred_at=self._clock.now(),
                scope_id=None,
                actor_id=rec.owner_user_id,
                target_user_ids=(rec.owner_user_id,),
                payload=enriched,
            )
            uow.commit()
        await self._event_bus.publish([ev])

    async def _on_stage(self, run_id: str, stage: str, meta: dict[str, Any] | None = None) -> None:
        rec = self._runs.get(run_id)
        if rec is None:
            return
        rec.stage = stage
        self._persist_run(rec)
        payload: dict[str, Any] = {"run_id": run_id, "graph_name": rec.graph_name, "stage": stage}
        if meta:
            payload.update(meta)
        await self._emit_run_event(rec, event_type="run.stage_changed", payload=payload)

    def _consume_quota(
        self,
        principal: Principal,
        scope_id: str | None,
        request_id: str,
        units: int,
        *,
        role: LLMRole = "extraction",
    ) -> str | None:
        if self._quota_check_fn is None:
            return None
        llm = self._llm_factory_principal(principal, scope_id)
        resolve_source_fn = getattr(llm, "resolve_source", None)
        actual_source = resolve_source_fn(role) if callable(resolve_source_fn) else None
        if actual_source == "user_byok":
            return None
        with self._uow_factory() as uow:
            owner_type, owner_id = resolve_scope_resource_owner(
                uow, scope_id, principal=principal, fallback_user_id=principal.user_id
            )
        if not owner_id:
            return None
        allow_byok = (
            False
            if actual_source == "managed_official"
            else (
                principal.principal_type != "bot"
                or (principal.bot_kind == "personal" and scope_id == f"personal/{principal.user_id}")
            )
        )
        req_id = self._quota_check_fn(
            owner_id=owner_id,
            owner_type=owner_type,
            request_id=request_id,
            units=units,
            scope_id=scope_id,
            actor_user_id=principal.user_id,
            token_id=principal.token_id,
            allow_byok=allow_byok,
        )
        return req_id or None

    def _refund_quota_safe(self, quota_request_id: str | None) -> None:
        if self._quota_refund_fn is None or not quota_request_id:
            return
        try:
            self._quota_refund_fn(quota_request_id)
        except Exception:
            logger.warning("Failed to refund AI quota request %s", quota_request_id, exc_info=True)

    def _acquire_user_slot(self, user_id: str, run_id: str) -> None:
        if self._slot_acquire_fn is not None:
            ok = self._slot_acquire_fn(user_id, run_id)
        else:
            with self._local_slot_lock:
                holders = self._local_slots.setdefault(user_id, set())
                if run_id in holders or len(holders) < self._ai_max_concurrency_per_user:
                    holders.add(run_id)
                    ok = True
                else:
                    ok = False
        if not ok:
            raise RateLimitedError(
                t("orch.concurrency_limit"),
                meta={
                    "limit": self._ai_max_concurrency_per_user,
                    "window_seconds": 3,
                    "retry_after_seconds": 3,
                },
            )

    def _release_user_slot(self, user_id: str, run_id: str) -> None:
        if self._slot_release_fn is not None:
            self._slot_release_fn(user_id, run_id)
            return
        with self._local_slot_lock:
            holders = self._local_slots.get(user_id)
            if holders is not None:
                holders.discard(run_id)
                if not holders:
                    self._local_slots.pop(user_id, None)

    def _evict_runs_if_needed(self, keep_run_id: str) -> None:
        if len(self._runs) <= self._max_cached_runs:
            return
        for rid in list(self._runs.keys()):
            if len(self._runs) <= self._max_cached_runs:
                break
            if rid != keep_run_id and self._runs[rid].status in {"COMPLETED", "FAILED", "CANCELLED"}:
                del self._runs[rid]

    async def _execute_graph_run(
        self,
        *,
        run_id: str,
        principal: Principal,
        graph_name: Literal["ingest", "planner", "negotiation"],
        user_id: str,
        scope_id: str | None,
        required_units: int,
        invoke_fn: Callable[[RunRecord], Awaitable[dict[str, Any]]],
    ) -> RunRecord:
        rec: RunRecord | None = None
        quota_req_id: str | None = None
        self._acquire_user_slot(user_id, run_id)
        cur_task = asyncio.current_task()
        if cur_task is not None:
            self._active_tasks[run_id] = cur_task
        self._run_principals[run_id] = (principal, scope_id)
        try:
            candidate_req_id = f"aiq_{run_id}"
            quota_role: LLMRole = (
                "planning"
                if graph_name == "planner"
                else ("negotiation" if graph_name == "negotiation" else "extraction")
            )
            quota_req_id = self._consume_quota(
                principal, scope_id, candidate_req_id, required_units, role=quota_role
            )
            rec = RunRecord(
                run_id=run_id,
                graph_name=graph_name,
                owner_user_id=user_id,
                scope_id=scope_id,
                status="RUNNING",
                stage="starting",
                initiator_principal_type=principal.principal_type,
                initiator_token_id=principal.token_id,
                initiator_bot_kind=principal.bot_kind,
                quota_request_id=quota_req_id,
                charged_units=required_units if quota_req_id else 0,
            )
            self._runs[run_id] = rec
            self._persist_run(rec)
            self._evict_runs_if_needed(run_id)
            out = await invoke_fn(rec)
            if rec.status == "CANCELLED":
                return rec
            await self._finalize_invoke_output(rec, out)
        except asyncio.CancelledError:
            self._refund_quota_safe(quota_req_id)
            latest = self._runs.get(run_id)
            if (rec is not None and rec.status == "CANCELLED") or (
                latest is not None and latest.status == "CANCELLED"
            ):
                return latest or rec  # type: ignore[return-value]
            if rec is not None:
                rec.status = "CANCELLED"
                rec.stage = "cancelled"
                self._persist_run(rec)
            raise
        except Exception as exc:
            if isinstance(exc, LLMUpstreamError) and quota_req_id:
                self._refund_quota_safe(quota_req_id)
            if rec is not None:
                await self._record_failure(rec, exc)
            raise
        finally:
            self._active_tasks.pop(run_id, None)
            self._run_principals.pop(run_id, None)
            self._release_user_slot(user_id, run_id)
        return rec

    async def start_ingest(
        self,
        principal: Principal,
        scope_id: str,
        *,
        raw_text: str,
        mode: Literal["auto", "parse", "plan", "batch"] = "auto",
        perspective: PerspectiveMeta,
    ) -> RunRecord:
        ensure_permission(principal, "ingest:run", scope_id=scope_id)
        if not principal.user_id:
            raise ForbiddenScopeError(t("orch.ingest_user_required"))
        with self._uow_factory() as uow:
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=(principal.principal_type != "bot" or principal.allow_direct_write),
                require_exists=False,
            )

        if not raw_text.strip():
            raise ValidationError(t("orch.input_empty"))
        max_chars = self._plan_max_chars if mode == "plan" else self._ingest_max_chars
        if len(raw_text) > max_chars:
            raise DomainError(
                t("orch.input_too_large", actual=len(raw_text), limit=max_chars),
                code="INPUT_TOO_LARGE",
                http_status=413,
                title="Input text exceeds maximum allowed length",
                meta={"max_chars": max_chars, "actual_chars": len(raw_text), "mode": mode},
            )

        required_units = 1
        if mode != "plan" and (mode == "batch" or len(raw_text) > BATCH_THRESHOLD_CHARS):
            chunks = split_ingest_chunks(raw_text, chunk_size=self._ingest_chunk_size)
            if len(chunks) > self._ingest_max_chunks:
                raise DomainError(
                    t("orch.chunks_too_many", actual=len(chunks), limit=self._ingest_max_chunks),
                    code="INPUT_TOO_LARGE",
                    http_status=413,
                    title="Input exceeds maximum chunk limit",
                    meta={"max_chunks": self._ingest_max_chunks, "actual_chunks": len(chunks)},
                )
            required_units = len(chunks)

        if not self._llm_configured_fn(principal, scope_id):
            raise LLMNotConfiguredError(t("orch.llm_unconfigured"))

        use_planner = mode == "plan"
        graph_name: Literal["ingest", "planner"] = "planner" if use_planner else "ingest"
        run_id = self._id_gen.new_id("run")
        common_state: dict[str, Any] = {
            "run_id": run_id,
            "scope_id": scope_id,
            **serialize_principal_for_state(principal),
            "perspective": {
                "speaker_id": perspective.speaker_id,
                "addressee_id": perspective.addressee_id,
                "input_mode": perspective.input_mode,
            },
        }

        if principal.principal_type == "bot" and principal.token_id and principal.bot_kind:
            with self._uow_factory() as uow:
                uow.tokens.append_bot_audit(
                    BotAuditLog(
                        log_id=self._id_gen.new_id("baud"),
                        token_id=principal.token_id,
                        bot_kind=principal.bot_kind,
                        org_id=principal.organization_id,
                        scope_id=scope_id,
                        actor_user_id=principal.user_id,
                        action="bot.ingest_started",
                        target_id=run_id,
                        grant_version=principal.grant_version,
                        decision="allowed",
                        summary=f"Started {graph_name} run {run_id}",
                        created_at=self._clock.now(),
                    )
                )
                uow.commit()

        async def _invoke(rec: RunRecord) -> dict[str, Any]:
            if use_planner:
                return cast(
                    dict[str, Any],
                    await self._planner_graph.ainvoke(
                        {**common_state, "goal_text": raw_text},
                        config={"configurable": {"thread_id": f"{run_id}:planner", "principal": principal}},
                    ),
                )
            out = await self._ingest_graph.ainvoke(
                {**common_state, "raw_text": raw_text, "mode": mode},
                config={"configurable": {"thread_id": f"{run_id}:ingest", "principal": principal}},
            )
            if mode == "auto" and out.get("handoff_to_planner"):
                rec.graph_name = "planner"
                self._persist_run(rec)
                out = await self._planner_graph.ainvoke(
                    {**common_state, "goal_text": raw_text},
                    config={"configurable": {"thread_id": f"{run_id}:planner", "principal": principal}},
                )
            return cast(dict[str, Any], out)

        return await self._execute_graph_run(
            run_id=run_id,
            principal=principal,
            graph_name=graph_name,
            user_id=principal.user_id,
            scope_id=scope_id,
            required_units=required_units,
            invoke_fn=_invoke,
        )

    async def start_negotiation(
        self,
        principal: Principal,
        *,
        rebalance_id: str,
    ) -> RunRecord:
        ensure_permission(principal, "rebalance:act")
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("rb.bot_denied"))
        if not principal.user_id:
            raise ForbiddenScopeError(t("orch.neg_user_required"))
        if not self._llm_configured_fn(principal, None):
            raise LLMNotConfiguredError(t("orch.llm_unconfigured_short"))

        run_id = self._id_gen.new_id("run")
        user_id = principal.user_id

        async def _invoke(_rec: RunRecord) -> dict[str, Any]:
            return cast(
                dict[str, Any],
                await self._negotiation_graph.ainvoke(
                    {
                        "run_id": run_id,
                        "rebalance_id": rebalance_id,
                        **serialize_principal_for_state(principal),
                    },
                    config={"configurable": {"thread_id": f"{run_id}:negotiation", "principal": principal}},
                ),
            )

        return await self._execute_graph_run(
            run_id=run_id,
            principal=principal,
            graph_name="negotiation",
            user_id=user_id,
            scope_id=None,
            required_units=1,
            invoke_fn=_invoke,
        )

    @staticmethod
    def _effective_allowed_run_scopes(principal: Principal) -> frozenset[str] | None:
        if not principal.user_id or (principal.principal_type == "bot" and principal.bot_kind != "personal"):
            raise ForbiddenScopeError(
                t("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED"
            )
        if principal.principal_type == "bot":
            return principal.allowed_scope_ids or frozenset()
        if principal.principal_type == "pat":
            return principal.allowed_scope_ids
        return None

    def list_runs(
        self,
        principal: Principal,
        *,
        status: str | None = None,
        limit: int = 30,
    ) -> list[RunRecord]:
        allowed_scopes = self._effective_allowed_run_scopes(principal)
        assert principal.user_id is not None
        with self._uow_factory() as uow:
            rows = uow.ai_runs.list_for_owner(
                principal.user_id,
                status=status,
                allowed_scope_ids=sorted(allowed_scopes) if allowed_scopes is not None else None,
                limit=limit,
            )
            return [RunRecord.from_sql(r) for r in rows]

    def get_run(self, principal: Principal, run_id: str) -> RunRecord:
        allowed_scopes = self._effective_allowed_run_scopes(principal)
        with self._uow_factory() as uow:
            sql_row = uow.ai_runs.get(run_id)
        if sql_row is not None:
            rec = RunRecord.from_sql(sql_row)
            self._runs[run_id] = rec
        else:
            cached = self._runs.get(run_id)
            if cached is None:
                raise NotFoundError(t("orch.run_not_found"))
            rec = cached
        if rec.owner_user_id != principal.user_id:
            raise ForbiddenScopeError(t("orch.run_forbidden"))
        if allowed_scopes is not None and (not rec.scope_id or rec.scope_id not in allowed_scopes):
            raise ForbiddenScopeError(t("orch.run_forbidden"))
        return rec

    @staticmethod
    def _is_cancelled(rec: RunRecord) -> bool:
        return rec.status == "CANCELLED"

    def _verify_originating_bot_for_resume(self, principal: Principal, rec: RunRecord) -> None:
        if rec.initiator_principal_type != "bot":
            return
        now = self._clock.now()
        with self._uow_factory() as uow:
            tok = uow.tokens.get_by_id(rec.initiator_token_id) if rec.initiator_token_id else None
            bot_principal: Principal | None = None
            denied_reason: str | None = None
            if tok is None:
                denied_reason = "origin_token_missing"
            else:
                try:
                    bot_principal = resolve_active_bot_principal_in_uow(uow, tok, now)
                except UnauthorizedError as exc:
                    denied_reason = exc.code or "origin_token_invalid"
                else:
                    if (
                        not rec.scope_id
                        or bot_principal.allowed_scope_ids is None
                        or rec.scope_id not in bot_principal.allowed_scope_ids
                    ):
                        denied_reason = "origin_scope_revoked"
                    elif not bot_principal.has_perm("ingest:run", scope_id=rec.scope_id):
                        denied_reason = "origin_perm_revoked"
            if denied_reason is not None:
                if tok is not None and tok.bot_kind in {"personal", "workspace", "organization"}:
                    uow.tokens.append_bot_audit(
                        BotAuditLog(
                            log_id=self._id_gen.new_id("baud"),
                            token_id=tok.token_id,
                            bot_kind=tok.bot_kind,
                            org_id=tok.organization_id,
                            scope_id=rec.scope_id,
                            actor_user_id=principal.user_id,
                            action="bot.draft_approved",
                            target_id=rec.run_id,
                            grant_version=tok.grant_version,
                            decision="denied",
                            summary=f"Denied resuming draft {rec.run_id}: {denied_reason}",
                            meta={"reason": denied_reason},
                            created_at=now,
                        )
                    )
                    uow.commit()
                raise ForbiddenScopeError(t("orch.bot_origin_revoked"), code="BOT_GRANT_REVOKED")
            assert tok is not None and bot_principal is not None and tok.bot_kind is not None
            uow.tokens.append_bot_audit(
                BotAuditLog(
                    log_id=self._id_gen.new_id("baud"),
                    token_id=tok.token_id,
                    bot_kind=tok.bot_kind,
                    org_id=tok.organization_id,
                    scope_id=rec.scope_id,
                    actor_user_id=principal.user_id,
                    action="bot.draft_approved",
                    target_id=rec.run_id,
                    grant_version=bot_principal.grant_version,
                    decision="allowed",
                    summary=f"Approved draft {rec.run_id}",
                    created_at=now,
                )
            )
            uow.commit()

    async def resume_run(
        self,
        principal: Principal,
        run_id: str,
        resume_payload: dict[str, Any],
        *,
        expected_draft_hash: str | None = None,
    ) -> RunRecord:
        # Personal Bots and all other Bots are strictly forbidden from self-approving/resuming drafts.
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(
                t("orch.bot_self_approval_denied"),
                code="BOT_SELF_APPROVAL_DENIED",
            )
        rec = self.get_run(principal, run_id)
        if rec.status != "WAITING_HUMAN":
            raise ValidationError(t("orch.run_not_waiting"))
        if rec.draft_hash is not None:
            if not expected_draft_hash or not hmac.compare_digest(expected_draft_hash, rec.draft_hash):
                raise VersionConflictError(t("orch.draft_hash_mismatch"), code="DRAFT_HASH_MISMATCH")
        elif expected_draft_hash is not None:
            raise VersionConflictError(t("orch.draft_hash_mismatch"), code="DRAFT_HASH_MISMATCH")

        # Enforce caller permissions for committing drafts (prevents read-only PAT escalation).
        if rec.graph_name in {"ingest", "planner"}:
            ensure_permission(principal, "tasks:write", scope_id=rec.scope_id)
            if rec.graph_name == "ingest" and isinstance(resume_payload, dict):
                approved_facts = resume_payload.get("approved_facts")
                if isinstance(approved_facts, list) and any(
                    isinstance(fc, dict) and fc.get("label") and fc.get("value") for fc in approved_facts
                ):
                    ensure_permission(principal, "facts:write", scope_id=rec.scope_id)
        else:
            ensure_permission(principal, "rebalance:act")

        # Re-verify current scope access and originating Bot grant before committing drafts (fail-closed).
        if rec.scope_id:
            with self._uow_factory() as uow:
                require_scope_access(
                    uow,
                    principal,
                    rec.scope_id,
                    write=True,
                    require_exists=not is_personal_scope(rec.scope_id),
                )
        self._verify_originating_bot_for_resume(principal, rec)

        graph = self._graphs[rec.graph_name]
        config = {"configurable": {"thread_id": f"{run_id}:{rec.graph_name}", "principal": principal}}
        effective_resume = resume_payload if resume_payload else {"confirmed": True}
        self._acquire_user_slot(rec.owner_user_id, run_id)
        claimed = False
        try:
            with self._uow_factory() as uow:
                claimed = uow.ai_runs.claim_for_resume(
                    run_id,
                    self._clock.now(),
                    expected_draft_hash=rec.draft_hash,
                )
                if claimed:
                    uow.commit()
                else:
                    latest = uow.ai_runs.get(run_id)
                    if latest is not None and latest.status != "WAITING_HUMAN":
                        raise ValidationError(t("orch.run_not_waiting"))
                    raise VersionConflictError(t("orch.draft_hash_mismatch"), code="DRAFT_HASH_MISMATCH")

            rec.status = "RUNNING"
            rec.stage = "resuming"
            self._runs[run_id] = rec
            cur_task = asyncio.current_task()
            if cur_task is not None:
                self._active_tasks[run_id] = cur_task
            out = await graph.ainvoke(Command(resume=effective_resume), config=config)
            if self._is_cancelled(rec):
                return rec
            await self._finalize_invoke_output(rec, out)
        except asyncio.CancelledError:
            if claimed and not self._is_cancelled(rec):
                rec.status = "CANCELLED"
                rec.stage = "cancelled"
                self._persist_run(rec)
                with suppress(Exception):
                    await self._emit_run_event(
                        rec,
                        event_type="run.cancelled",
                        payload={"run_id": rec.run_id, "graph_name": rec.graph_name},
                    )
            raise
        except Exception as exc:
            if claimed:
                await self._record_failure(rec, exc)
            raise
        finally:
            self._active_tasks.pop(run_id, None)
            self._release_user_slot(rec.owner_user_id, run_id)
        return rec

    async def cancel_run(self, principal: Principal, run_id: str) -> RunRecord:
        rec = self.get_run(principal, run_id)
        if principal.principal_type == "bot" and (
            rec.initiator_principal_type != "bot" or rec.initiator_token_id != principal.token_id
        ):
            raise ForbiddenScopeError(t("orch.bot_cancel_denied"), code="BOT_CANCEL_DENIED")
        was_running = rec.status == "RUNNING"
        with self._uow_factory() as uow:
            changed = uow.ai_runs.mark_cancelled(run_id, self._clock.now())
            if not changed:
                latest = uow.ai_runs.get(run_id)
                return RunRecord.from_sql(latest) if latest is not None else rec
            uow.commit()
        rec.status = "CANCELLED"
        rec.stage = "cancelled"
        self._runs[run_id] = rec
        active_task = self._active_tasks.pop(run_id, None)
        if active_task is not None and not active_task.done() and active_task is not asyncio.current_task():
            active_task.cancel()
        if was_running and rec.quota_request_id:
            self._refund_quota_safe(rec.quota_request_id)
        if self._remote_cancel_fn is not None:
            await self._remote_cancel_fn(run_id)
        await self._emit_run_event(
            rec,
            event_type="run.cancelled",
            payload={"run_id": rec.run_id, "graph_name": rec.graph_name},
        )
        return rec

    async def _finalize_invoke_output(self, rec: RunRecord, out: dict[str, Any]) -> None:
        interrupts = out.get("__interrupt__")
        if interrupts:
            first = interrupts[0]
            payload = getattr(first, "value", first)
            rec.status = "WAITING_HUMAN"
            rec.stage = "waiting_human"
            rec.interrupt_payload = payload if isinstance(payload, dict) else {"value": payload}
            rec.draft_hash = _compute_draft_hash(rec.interrupt_payload)
            ev_type = "run.interrupted"
            ev_payload: dict[str, Any] = {
                "run_id": rec.run_id,
                "graph_name": rec.graph_name,
                "interrupt": rec.interrupt_payload,
                "draft_hash": rec.draft_hash,
            }
        else:
            rec.status = "COMPLETED"
            rec.stage = "completed"
            rec.interrupt_payload = None
            rec.draft_hash = None
            rec.result = {
                "committed_task_ids": out.get("committed_task_ids", []),
                "committed_fact_ids": out.get("committed_fact_ids", []),
                "final_status": out.get("final_status"),
            }
            ev_type = "run.completed"
            ev_payload = {"run_id": rec.run_id, "graph_name": rec.graph_name, "result": rec.result}

        self._persist_run(rec)
        await self._emit_run_event(rec, event_type=ev_type, payload=ev_payload)

    async def _record_failure(self, rec: RunRecord, exc: Exception) -> None:
        rec.status = "FAILED"
        rec.stage = "failed"
        rec.error_code = getattr(exc, "code", "ORCHESTRATOR_ERROR")
        rec.error_detail = str(exc)
        self._persist_run(rec)
        await self._emit_run_event(
            rec,
            event_type="run.failed",
            payload={
                "run_id": rec.run_id,
                "graph_name": rec.graph_name,
                "error_code": rec.error_code,
                "detail": rec.error_detail,
            },
        )
