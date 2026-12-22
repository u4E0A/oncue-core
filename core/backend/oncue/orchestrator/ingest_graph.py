"""IngestGraph: on-demand archive tool loop, Map-Reduce batch chunking, deterministic reconcile & review."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Callable
from typing import Any, TypedDict

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import BATCH_THRESHOLD_CHARS, DraftTaskProposal
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, UoWFactory
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.services import FactService, TaskService
from oncue.orchestrator.common import (
    build_stage_emitter,
    commit_drafts_in_order,
    format_calendar_reference,
    format_member_roster,
    item_to_proposal,
    load_rendered_prompt,
    perspective_from_state,
    principal_from_state,
    proposal_to_dict,
)
from oncue.orchestrator.common import (
    parse_flex_window_end_dt as parse_flex_window_end_dt,
)
from oncue.orchestrator.schemas import ArchiveQueryPlan, ExtractedTaskItem, IngestExtractionOutput
from oncue.orchestrator.tools import DomainTools


class IngestState(TypedDict, total=False):
    run_id: str
    scope_id: str
    actor_id: str
    permissions: list[str]
    allowed_scope_ids: list[str] | None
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


def build_ingest_graph(
    *,
    uow_factory: UoWFactory,
    clock: Clock,
    id_gen: IdGenerator,
    llm_factory: Callable[[str | None], LLMProvider],
    task_service: TaskService,
    fact_service: FactService,
    checkpointer: BaseCheckpointSaver[Any],
    event_bus: EventBus | None = None,
    stage_callback: Callable[..., Any] | None = None,
    chunk_size: int = 1600,
    max_chunks: int = 10,
) -> Any:
    tools = DomainTools(uow_factory)
    ctx_builder = ContextBuilder()
    _emit_stage = build_stage_emitter(stage_callback)

    async def prepare_context(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "reading_context", None)
        principal = principal_from_state(state)
        with uow_factory() as uow:
            ctx = ctx_builder.build_for_scope(uow, principal, state["scope_id"])

        archive_queries: list[str] = []
        fact_hits: list[dict[str, Any]] = []
        if should_plan_archive_lookup(state["raw_text"], state.get("mode", "auto")):
            llm = llm_factory(state["actor_id"])
            sys_plan = load_rendered_prompt(
                uow_factory,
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
            if plan.fact_keywords:
                seen_fids: set[str] = set()
                for kw in plan.fact_keywords:
                    for hit in tools.lookup_fact(state["scope_id"], kw):
                        if hit["fact_id"] not in seen_fids:
                            seen_fids.add(hit["fact_id"])
                            fact_hits.append(hit)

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

    def route_archive(state: IngestState) -> str:
        return "lookup_archive" if state.get("archive_queries") else "extract_tasks"

    async def lookup_archive(state: IngestState) -> dict[str, Any]:
        principal = principal_from_state(state)
        hits: list[dict[str, Any]] = list(state.get("archive_hits", []))
        seen_ids = {str(h["task_id"]) for h in hits if "task_id" in h}
        for q in state.get("archive_queries", [])[:3]:
            for item in tools.search_archive_tasks(principal, state["scope_id"], q):
                if item["task_id"] not in seen_ids:
                    seen_ids.add(item["task_id"])
                    hits.append(item)
        return {"archive_hits": hits}

    async def extract_tasks(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "extracting", None)
        llm = llm_factory(state["actor_id"])
        raw_text = state["raw_text"]
        mode = state.get("mode", "auto")
        is_batch = mode == "batch" or len(raw_text) > BATCH_THRESHOLD_CHARS
        chunks = split_ingest_chunks(raw_text, chunk_size=chunk_size)[: max(1, max_chunks)] if is_batch else [raw_text]
        ctx = state.get("context_summary", {})
        now = clock.now()
        tool_round = int(state.get("tool_round", 0))
        persp = perspective_from_state(state)
        cal_ref = format_calendar_reference(now)
        roster_text = format_member_roster(list(ctx.get("members", [])))
        archive_context_obj = {
            "archive_tasks": state.get("archive_hits", []),
            "fact_hits": state.get("fact_hits", []),
        }
        canonical_facts_str = json.dumps(ctx.get("facts", []), ensure_ascii=False)
        archive_context_str = json.dumps(archive_context_obj, ensure_ascii=False)

        raw_items: list[ExtractedTaskItem] = []
        fact_candidates: list[dict[str, Any]] = []
        obsolete_notes: list[str] = []
        seen_titles: set[str] = set()

        def _render_extract_prompt() -> str:
            return load_rendered_prompt(
                uow_factory,
                "ingest_extract",
                {
                    "calendar_ref": cal_ref,
                    "scope_id": state["scope_id"],
                    "input_mode": persp.input_mode,
                    "speaker_id": persp.speaker_id,
                    "addressee_id": str(persp.addressee_id or "None"),
                    "mode": mode,
                    "roster_text": roster_text,
                    "canonical_facts": canonical_facts_str,
                    "archive_context": archive_context_str,
                    "tool_round": str(tool_round),
                },
            )

        if is_batch and len(chunks) > 1:
            total_chunks = len(chunks)
            await _emit_stage(
                state["run_id"],
                "extracting",
                {"completed_chunks": 0, "total_chunks": total_chunks},
            )
            sem = asyncio.Semaphore(3)
            completed_chunks = 0
            sys_prompt = _render_extract_prompt()

            async def _extract_one(idx: int, chunk_text: str) -> IngestExtractionOutput:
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
                await _emit_stage(
                    state["run_id"],
                    "extracting",
                    {"completed_chunks": completed_chunks, "total_chunks": total_chunks},
                )
                return extracted

            chunk_outputs = await asyncio.gather(*[_extract_one(idx, c) for idx, c in enumerate(chunks)])
            for idx, extracted in enumerate(chunk_outputs):
                _merge_extraction_output(
                    extracted,
                    chunk_idx=idx,
                    is_batch=True,
                    seen_titles=seen_titles,
                    raw_items=raw_items,
                    fact_candidates=fact_candidates,
                    obsolete_notes=obsolete_notes,
                )
        else:
            for idx, chunk in enumerate(chunks):
                sys_prompt = _render_extract_prompt()
                extracted = await llm.generate_structured(
                    role="extraction",
                    messages=[
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": chunk},
                    ],
                    output_schema=IngestExtractionOutput,
                )

                if not is_batch:
                    if mode == "auto" and extracted.detected_intent == "plan":
                        return {
                            "detected_intent": "plan",
                            "handoff_to_planner": True,
                            "pending_tool_requests": [],
                            "stage": "handoff_to_planner",
                        }
                    if tool_round == 0 and extracted.tool_requests:
                        return {
                            "pending_tool_requests": [r.model_dump() for r in extracted.tool_requests[:3]],
                            "tool_round": 1,
                            "handoff_to_planner": False,
                            "detected_intent": "extract",
                        }

                _merge_extraction_output(
                    extracted,
                    chunk_idx=idx,
                    is_batch=is_batch,
                    seen_titles=seen_titles,
                    raw_items=raw_items,
                    fact_candidates=fact_candidates,
                    obsolete_notes=obsolete_notes,
                )

        await _emit_stage(state["run_id"], "checking_conflicts", None)

        with uow_factory() as uow:
            scope = uow.scopes.get_scope(state["scope_id"])
            members = uow.scopes.list_members(state["scope_id"])
            prefs_map = {m.user_id: p for m in members if (p := uow.users.get_preferences(m.user_id)) is not None}
            valid_facts = {f.fact_id for f in uow.facts.list_facts_in_scope(state["scope_id"])}

        reconciled = reconcile_draft_proposals(
            proposals=[item_to_proposal(it) for it in raw_items],
            raw_text=raw_text,
            perspective=persp,
            scope=scope,
            scope_members=members,
            prefs_by_user=prefs_map,
            is_personal_scope=state["scope_id"].startswith("personal/"),
            valid_fact_ids=valid_facts,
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

    async def execute_tools(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "reading_context", None)
        principal = principal_from_state(state)
        archive_hits = list(state.get("archive_hits", []))
        seen_task_ids = {str(h["task_id"]) for h in archive_hits if "task_id" in h}
        fact_hits = list(state.get("fact_hits", []))
        seen_fact_ids = {str(h["fact_id"]) for h in fact_hits if "fact_id" in h}

        for req in state.get("pending_tool_requests", [])[:3]:
            tool_name = str(req.get("tool") or "")
            query = str(req.get("query") or "").strip()
            if not query:
                continue
            if tool_name == "search_archive_tasks":
                for item in tools.search_archive_tasks(principal, state["scope_id"], query):
                    if item["task_id"] not in seen_task_ids:
                        seen_task_ids.add(item["task_id"])
                        archive_hits.append(item)
            elif tool_name == "lookup_fact":
                for fitem in tools.lookup_fact(state["scope_id"], query):
                    if fitem["fact_id"] not in seen_fact_ids:
                        seen_fact_ids.add(fitem["fact_id"])
                        fact_hits.append(fitem)

        return {
            "archive_hits": archive_hits,
            "fact_hits": fact_hits,
            "pending_tool_requests": [],
        }

    def route_after_extract(state: IngestState) -> str:
        if state.get("handoff_to_planner"):
            return "handoff_end"
        if state.get("pending_tool_requests"):
            return "execute_tools"
        return "human_review"

    async def human_review(state: IngestState) -> dict[str, Any]:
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
        # Normalise resume payload
        if isinstance(resume_val, dict):
            return {
                "drafts": resume_val.get("approved_tasks", state.get("drafts", [])),
                "fact_candidates": resume_val.get("approved_facts", []),
            }
        return {}

    async def commit_approved(state: IngestState) -> dict[str, Any]:
        principal = principal_from_state(state)
        scope_id = state["scope_id"]
        default_tz = clock.now().tzinfo
        committed_facts: list[str] = []
        emitted_events = []
        for fc in state.get("fact_candidates", []):
            if not fc.get("label") or not fc.get("value"):
                continue
            fact, fact_events = fact_service.create_fact(
                principal,
                scope_id,
                label=str(fc["label"]),
                definition=str(fc.get("definition") or fc["label"]),
                value=str(fc["value"]),
            )
            emitted_events.extend(fact_events)
            committed_facts.append(fact.fact_id)

        committed_tasks, task_events = commit_drafts_in_order(
            task_service=task_service,
            principal=principal,
            scope_id=scope_id,
            drafts=list(state.get("drafts", [])),
            default_tz=default_tz,
            fallback_source_text=state["raw_text"],
            id_gen=id_gen,
            source_spans=list(state.get("source_spans", [])),
            include_source_spans=True,
            include_task_deps=True,
        )
        emitted_events.extend(task_events)

        if event_bus is not None and emitted_events:
            await event_bus.publish(emitted_events)

        return {
            "stage": "completed",
            "committed_task_ids": committed_tasks,
            "committed_fact_ids": committed_facts,
        }

    builder = StateGraph(IngestState)
    builder.add_node("prepare_context", prepare_context)
    builder.add_node("lookup_archive", lookup_archive)
    builder.add_node("extract_tasks", extract_tasks)
    builder.add_node("execute_tools", execute_tools)
    builder.add_node("human_review", human_review)
    builder.add_node("commit_approved", commit_approved)

    builder.add_edge(START, "prepare_context")
    builder.add_conditional_edges(
        "prepare_context",
        route_archive,
        {"lookup_archive": "lookup_archive", "extract_tasks": "extract_tasks"},
    )
    builder.add_edge("lookup_archive", "extract_tasks")
    builder.add_conditional_edges(
        "extract_tasks",
        route_after_extract,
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
