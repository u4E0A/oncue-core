"""IngestGraph: on-demand archive tool loop, Map-Reduce batch chunking, deterministic reconcile & review."""

import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import BATCH_THRESHOLD_CHARS, DomainEvent, DraftTaskProposal, Principal
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, UoWFactory
from oncue.domain.services import FactService, TaskService
from oncue.orchestrator.common import (
    StageCallback,
    build_stage_emitter,
    commit_drafts_in_order,
    format_calendar_reference,
    format_member_roster,
    load_rendered_prompt,
    perspective_from_state,
    principal_from_state,
    proposal_to_dict,
    reconcile_scope_drafts,
)
from oncue.orchestrator.schemas import ArchiveQueryPlan, ExtractedTaskItem, IngestExtractionOutput
from oncue.orchestrator.tools import DomainTools


class IngestState(TypedDict, total=False):
    run_id: str
    scope_id: str
    actor_id: str | None
    principal_type: str
    token_id: str | None
    permissions: list[str]
    allowed_scope_ids: list[str] | None
    bridge_id: str | None
    is_instance_admin: bool
    bot_kind: str | None
    organization_id: str | None
    allow_direct_write: bool
    grant_version: int
    bot_scope_grants: dict[str, dict[str, Any]] | None
    session_id: str | None
    raw_text: str
    mode: str
    perspective: dict[str, Any]
    context_summary: dict[str, Any]
    archive_queries: list[str]
    archive_hits: list[dict[str, Any]]
    fact_hits: list[dict[str, Any]]
    tool_round: int
    pending_tool_requests: list[dict[str, Any]]
    detected_intent: str
    handoff_to_planner: bool
    is_batch: bool
    drafts: list[dict[str, Any]]
    source_spans: list[dict[str, Any]]
    fact_candidates: list[dict[str, Any]]
    obsolete_notes: list[str]
    committed_task_ids: list[str]
    committed_fact_ids: list[str]
    stage: str


def should_plan_archive_lookup(raw_text: str, mode: str = "auto") -> bool:
    """Return True only for batch/long-document Map-Reduce runs (short inputs use on-demand tool_requests)."""
    return mode == "batch" or len(raw_text.strip()) > BATCH_THRESHOLD_CHARS


def split_ingest_chunks(text: str, *, chunk_size: int = 1600) -> list[str]:
    if len(text) <= chunk_size:
        return [text]
    paragraphs = re.split(r"\n{2,}", text)
    chunks: list[str] = []
    current = ""
    for para in paragraphs:
        if len(current) + len(para) + 2 <= chunk_size:
            current = f"{current}\n\n{para}".strip()
        else:
            if current:
                chunks.append(current)
            if len(para) <= chunk_size:
                current = para
            else:
                for idx in range(0, len(para), chunk_size):
                    chunks.append(para[idx : idx + chunk_size])
                current = ""
    if current:
        chunks.append(current)
    return chunks or [text]


def _merge_extraction_output(
    extracted: IngestExtractionOutput,
    *,
    chunk_idx: int,
    is_batch: bool,
    seen_titles: set[str],
    raw_items: list[ExtractedTaskItem],
    fact_candidates: list[dict[str, Any]],
    obsolete_notes: list[str],
) -> None:
    for item in extracted.tasks:
        norm_title = re.sub(r"\s+", "", item.title).lower()
        if norm_title in seen_titles:
            continue
        seen_titles.add(norm_title)
        if is_batch:
            item.draft_id = f"b_{chunk_idx}_{item.draft_id}"
        raw_items.append(item)
    for fc in extracted.fact_candidates:
        fact_candidates.append(fc.model_dump())
    obsolete_notes.extend(extracted.obsolete_notes)


def _append_unique_hits(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    id_key: str,
) -> list[dict[str, Any]]:
    seen = {str(item[id_key]) for item in existing if id_key in item}
    out = list(existing)
    for item in incoming:
        key_val = str(item.get(id_key) or "")
        if key_val and key_val not in seen:
            seen.add(key_val)
            out.append(item)
    return out


def _build_source_spans(raw_text: str, drafts: list[DraftTaskProposal]) -> list[dict[str, Any]]:
    spans: list[dict[str, Any]] = []
    cursor = 0
    for idx, d in enumerate(drafts):
        excerpt = (d.source_excerpt or "").strip()
        pos = raw_text.find(excerpt, cursor) if excerpt else -1
        if pos == -1 and excerpt:
            pos = raw_text.find(excerpt)
        if pos >= 0 and excerpt:
            end = pos + len(excerpt)
            cursor = end
        else:
            pos = 0
            end = min(len(raw_text), 80)
            excerpt = raw_text[pos:end]
        span_id = f"span_{idx + 1}"
        d.source_span_id = span_id
        spans.append(
            {
                "span_id": span_id,
                "draft_id": d.draft_id,
                "start_char": pos,
                "end_char": end,
                "excerpt": excerpt,
            }
        )
    return spans


class _IngestNodes:
    """Stateless node implementations for IngestGraph."""

    def __init__(
        self,
        *,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        llm_factory: Callable[[Principal, str | None], LLMProvider],
        task_service: TaskService,
        fact_service: FactService,
        event_bus: EventBus | None,
        emit_stage: Callable[[str, str, dict[str, Any] | None], Awaitable[None]],
        chunk_size: int,
        max_chunks: int,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._llm_factory = llm_factory
        self._task_service = task_service
        self._fact_service = fact_service
        self._event_bus = event_bus
        self._emit_stage = emit_stage
        self._tools = DomainTools(uow_factory)
        self._ctx_builder = ContextBuilder()
        self._chunk_size = chunk_size
        self._max_chunks = max_chunks

    async def prepare_context(self, state: IngestState, config: RunnableConfig | None = None) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "reading_context", None)
        principal = principal_from_state(state, config)
        with self._uow_factory() as uow:
            ctx = self._ctx_builder.build_for_scope(uow, principal, state["scope_id"])

        archive_queries: list[str] = []
        fact_hits: list[dict[str, Any]] = []
        if should_plan_archive_lookup(state["raw_text"], state.get("mode", "auto")):
            llm = self._llm_factory(principal, state.get("scope_id"))
            sys_plan = load_rendered_prompt(
                self._uow_factory,
                "ingest_archive_plan",
                {"scope_id": state["scope_id"]},
            )
            plan = await llm.generate_structured(
                role="extraction",
                messages=[
                    {"role": "system", "content": sys_plan},
                    {"role": "user", "content": state["raw_text"][:1500]},
                ],
                output_schema=ArchiveQueryPlan,
            )
            archive_queries = plan.search_queries if plan.needs_archive_lookup else []
            for kw in plan.fact_keywords:
                fact_hits = _append_unique_hits(
                    fact_hits,
                    self._tools.lookup_fact(state["scope_id"], kw),
                    "fact_id",
                )

        return {
            "stage": "reading_context",
            "context_summary": {
                "tier": ctx.tier_summary,
                "members": list(ctx.members),
                "facts": list(ctx.facts),
                "hot_tasks": list(ctx.hot_tasks),
            },
            "archive_queries": archive_queries,
            "fact_hits": fact_hits,
            "archive_hits": [],
            "tool_round": 0,
            "pending_tool_requests": [],
            "handoff_to_planner": False,
        }

    @staticmethod
    def route_archive(state: IngestState) -> str:
        return "lookup_archive" if state.get("archive_queries") else "extract_tasks"

    async def lookup_archive(self, state: IngestState, config: RunnableConfig | None = None) -> dict[str, Any]:
        principal = principal_from_state(state, config)
        hits = list(state.get("archive_hits", []))
        for q in state.get("archive_queries", [])[:3]:
            hits = _append_unique_hits(
                hits,
                self._tools.search_archive_tasks(principal, state["scope_id"], q),
                "task_id",
            )
        return {"archive_hits": hits}

    def _render_extract_prompt(self, state: IngestState, now: Any) -> str:
        ctx = state.get("context_summary", {})
        persp = perspective_from_state(state)
        archive_context = {
            "archive_tasks": state.get("archive_hits", []),
            "fact_hits": state.get("fact_hits", []),
        }
        return load_rendered_prompt(
            self._uow_factory,
            "ingest_extract",
            {
                "calendar_ref": format_calendar_reference(now),
                "scope_id": state["scope_id"],
                "input_mode": persp.input_mode,
                "speaker_id": persp.speaker_id,
                "addressee_id": str(persp.addressee_id or "None"),
                "mode": state.get("mode", "auto"),
                "roster_text": format_member_roster(list(ctx.get("members", []))),
                "canonical_facts": json.dumps(ctx.get("facts", []), ensure_ascii=False),
                "archive_context": json.dumps(archive_context, ensure_ascii=False),
                "tool_round": str(int(state.get("tool_round", 0))),
            },
        )

    async def _extract_chunks_parallel(
        self,
        llm: LLMProvider,
        run_id: str,
        sys_prompt: str,
        chunks: list[str],
    ) -> list[IngestExtractionOutput]:
        total_chunks = len(chunks)
        await self._emit_stage(run_id, "extracting", {"completed_chunks": 0, "total_chunks": total_chunks})
        sem = asyncio.Semaphore(3)
        completed_chunks = 0

        async def _run_chunk(chunk_text: str) -> IngestExtractionOutput:
            nonlocal completed_chunks
            async with sem:
                extracted = await llm.generate_structured(
                    role="extraction",
                    messages=[
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": chunk_text},
                    ],
                    output_schema=IngestExtractionOutput,
                )
            completed_chunks += 1
            await self._emit_stage(
                run_id,
                "extracting",
                {"completed_chunks": completed_chunks, "total_chunks": total_chunks},
            )
            return extracted

        return await asyncio.gather(*[_run_chunk(chunk) for chunk in chunks])

    async def extract_tasks(self, state: IngestState, config: RunnableConfig | None = None) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "extracting", None)
        principal = principal_from_state(state, config)
        llm = self._llm_factory(principal, state.get("scope_id"))
        raw_text = state["raw_text"]
        mode = state.get("mode", "auto")
        is_batch = mode == "batch" or len(raw_text) > BATCH_THRESHOLD_CHARS
        chunks = (
            split_ingest_chunks(raw_text, chunk_size=self._chunk_size)[: max(1, self._max_chunks)]
            if is_batch
            else [raw_text]
        )
        now = self._clock.now()
        tool_round = int(state.get("tool_round", 0))
        sys_prompt = self._render_extract_prompt(state, now)

        if is_batch and len(chunks) > 1:
            chunk_outputs = await self._extract_chunks_parallel(llm, state["run_id"], sys_prompt, chunks)
        else:
            single = await llm.generate_structured(
                role="extraction",
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": chunks[0]},
                ],
                output_schema=IngestExtractionOutput,
            )
            if not is_batch:
                if mode == "auto" and single.detected_intent == "plan":
                    return {
                        "detected_intent": "plan",
                        "handoff_to_planner": True,
                        "pending_tool_requests": [],
                        "stage": "handoff_to_planner",
                    }
                if tool_round == 0 and single.tool_requests:
                    return {
                        "pending_tool_requests": [r.model_dump() for r in single.tool_requests[:3]],
                        "tool_round": 1,
                        "handoff_to_planner": False,
                        "detected_intent": "extract",
                    }
            chunk_outputs = [single]

        raw_items: list[ExtractedTaskItem] = []
        fact_candidates: list[dict[str, Any]] = []
        obsolete_notes: list[str] = []
        seen_titles: set[str] = set()
        for idx, extracted in enumerate(chunk_outputs):
            _merge_extraction_output(
                extracted,
                chunk_idx=idx,
                is_batch=is_batch,
                seen_titles=seen_titles,
                raw_items=raw_items,
                fact_candidates=fact_candidates,
                obsolete_notes=obsolete_notes,
            )

        await self._emit_stage(state["run_id"], "checking_conflicts", None)
        _, _, reconciled = reconcile_scope_drafts(
            self._uow_factory,
            scope_id=state["scope_id"],
            items=raw_items,
            raw_text=raw_text,
            perspective=perspective_from_state(state),
            now=now,
        )
        spans = _build_source_spans(raw_text, reconciled)
        return {
            "stage": "awaiting_human",
            "is_batch": is_batch,
            "detected_intent": "extract",
            "handoff_to_planner": False,
            "pending_tool_requests": [],
            "drafts": [proposal_to_dict(d) for d in reconciled],
            "source_spans": spans,
            "fact_candidates": fact_candidates,
            "obsolete_notes": obsolete_notes,
        }

    async def execute_tools(self, state: IngestState, config: RunnableConfig | None = None) -> dict[str, Any]:
        await self._emit_stage(state["run_id"], "reading_context", None)
        principal = principal_from_state(state, config)
        archive_hits = list(state.get("archive_hits", []))
        fact_hits = list(state.get("fact_hits", []))

        for req in state.get("pending_tool_requests", [])[:3]:
            tool_name = str(req.get("tool") or "")
            query = str(req.get("query") or "").strip()
            if not query:
                continue
            if tool_name == "search_archive_tasks":
                archive_hits = _append_unique_hits(
                    archive_hits,
                    self._tools.search_archive_tasks(principal, state["scope_id"], query),
                    "task_id",
                )
            elif tool_name == "lookup_fact":
                fact_hits = _append_unique_hits(
                    fact_hits,
                    self._tools.lookup_fact(state["scope_id"], query),
                    "fact_id",
                )

        return {
            "archive_hits": archive_hits,
            "fact_hits": fact_hits,
            "pending_tool_requests": [],
        }

    @staticmethod
    def route_after_extract(state: IngestState) -> str:
        if state.get("handoff_to_planner"):
            return "handoff_end"
        if state.get("pending_tool_requests"):
            return "execute_tools"
        return "human_review"

    async def human_review(self, state: IngestState) -> dict[str, Any]:
        resume_val = interrupt(
            {
                "kind": "staging_inbox" if state.get("is_batch") else "review_mode",
                "run_id": state["run_id"],
                "scope_id": state["scope_id"],
                "drafts": state.get("drafts", []),
                "source_spans": state.get("source_spans", []),
                "fact_candidates": state.get("fact_candidates", []),
                "obsolete_notes": state.get("obsolete_notes", []),
            }
        )
        if isinstance(resume_val, dict):
            return {
                "drafts": resume_val.get("approved_tasks", state.get("drafts", [])),
                "fact_candidates": resume_val.get("approved_facts", []),
            }
        return {}

    async def commit_approved(self, state: IngestState, config: RunnableConfig | None = None) -> dict[str, Any]:
        principal = principal_from_state(state, config)
        scope_id = state["scope_id"]
        default_tz = self._clock.now().tzinfo
        committed_facts: list[str] = []
        emitted_events: list[DomainEvent] = []
        for fc in state.get("fact_candidates", []):
            if not fc.get("label") or not fc.get("value"):
                continue
            fact, fact_events = self._fact_service.create_fact(
                principal,
                scope_id,
                label=str(fc["label"]),
                definition=str(fc.get("definition") or fc["label"]),
                value=str(fc["value"]),
            )
            emitted_events.extend(fact_events)
            committed_facts.append(fact.fact_id)

        committed_tasks, task_events = commit_drafts_in_order(
            task_service=self._task_service,
            principal=principal,
            scope_id=scope_id,
            drafts=list(state.get("drafts", [])),
            default_tz=default_tz,
            fallback_source_text=state["raw_text"],
            id_gen=self._id_gen,
            source_spans=list(state.get("source_spans", [])),
            include_source_spans=True,
            include_task_deps=True,
        )
        emitted_events.extend(task_events)

        if self._event_bus is not None and emitted_events:
            await self._event_bus.publish(emitted_events)

        return {
            "stage": "completed",
            "committed_task_ids": committed_tasks,
            "committed_fact_ids": committed_facts,
        }


def build_ingest_graph(
    *,
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    llm_factory: Callable[[Principal, str | None], LLMProvider],
    task_service: TaskService,
    fact_service: FactService,
    checkpointer: BaseCheckpointSaver[Any],
    event_bus: EventBus | None = None,
    stage_callback: StageCallback | None = None,
    chunk_size: int = 1600,
    max_chunks: int = 10,
) -> Any:
    nodes = _IngestNodes(
        uow_factory=uow_factory,
        clock=clock,
        id_gen=id_gen,
        llm_factory=llm_factory,
        task_service=task_service,
        fact_service=fact_service,
        event_bus=event_bus,
        emit_stage=build_stage_emitter(stage_callback),
        chunk_size=chunk_size,
        max_chunks=max_chunks,
    )
    builder = StateGraph(IngestState)
    builder.add_node("prepare_context", nodes.prepare_context)
    builder.add_node("lookup_archive", nodes.lookup_archive)
    builder.add_node("extract_tasks", nodes.extract_tasks)
    builder.add_node("execute_tools", nodes.execute_tools)
    builder.add_node("human_review", nodes.human_review)
    builder.add_node("commit_approved", nodes.commit_approved)

    builder.add_edge(START, "prepare_context")
    builder.add_conditional_edges(
        "prepare_context",
        nodes.route_archive,
        {"lookup_archive": "lookup_archive", "extract_tasks": "extract_tasks"},
    )
    builder.add_edge("lookup_archive", "extract_tasks")
    builder.add_conditional_edges(
        "extract_tasks",
        nodes.route_after_extract,
        {
            "handoff_end": END,
            "execute_tools": "execute_tools",
            "human_review": "human_review",
        },
    )
    builder.add_edge("execute_tools", "extract_tasks")
    builder.add_edge("human_review", "commit_approved")
    builder.add_edge("commit_approved", END)

    return builder.compile(checkpointer=checkpointer)
