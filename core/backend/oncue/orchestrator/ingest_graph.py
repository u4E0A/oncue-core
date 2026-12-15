"""IngestGraph: on-demand archive tool loop, Map-Reduce batch chunking, deterministic reconcile & review."""

from __future__ import annotations

import asyncio
import calendar
import inspect
import json
import re
from collections.abc import Callable
from datetime import date, datetime, timedelta, tzinfo
from typing import Any, Literal, TypedDict, cast

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import (
    DomainEvent,
    DraftTaskProposal,
    PerspectiveMeta,
    Principal,
    PromptKey,
    SourceSpan,
    TimeAnchor,
    TimeMode,
)
from oncue.domain.ports import Clock, EventBus, IdGenerator, LLMProvider, UnitOfWork
from oncue.domain.prompts import PROMPT_SPECS, render_prompt_template
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.services import FactService, TaskService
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


_WEEKDAY_EN = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def should_plan_archive_lookup(raw_text: str, mode: str = "auto") -> bool:
    """Return True only for batch/long-document Map-Reduce runs (short inputs use on-demand tool_requests)."""
    return mode == "batch" or len(raw_text.strip()) > 2000


def format_calendar_reference(now: datetime, *, horizon_days: int = 14) -> str:
    """Format language-neutral ISO calendar, explicit boundary anchors, and 14-day lookup table."""
    today_wd = _WEEKDAY_EN[now.weekday()]
    days_to_sun = 6 - now.weekday()
    this_week_end = (now.date() + timedelta(days=days_to_sun)).isoformat()
    next_week_end = (now.date() + timedelta(days=days_to_sun + 7)).isoformat()
    last_dom = calendar.monthrange(now.year, now.month)[1]
    month_end = date(now.year, now.month, last_dom).isoformat()
    upcoming = [
        f"{(now + timedelta(days=offset)).date().isoformat()}({_WEEKDAY_EN[(now + timedelta(days=offset)).weekday()]})"
        for offset in range(horizon_days)
    ]
    return (
        f"Current datetime: {now.isoformat()} ({today_wd}).\n"
        f"Boundary anchors: This week ends (Sun)={this_week_end}; "
        f"Next week ends (Sun)={next_week_end}; End of current month={month_end}.\n"
        f"Upcoming dates calendar: {', '.join(upcoming)}."
    )


def format_member_roster(members: list[dict[str, Any]]) -> str:
    """Format allowed scope members clearly with user_id, @username handle, display_name, and aliases."""
    if not members:
        return "(none)"
    lines: list[str] = []
    for m in members:
        aliases = m.get("aliases") or []
        alias_str = f" | aliases={aliases}" if aliases else ""
        handle = m.get("username")
        handle_str = f' | handle="@{handle}"' if handle else ""
        status = m.get("status", "ACTIVE")
        lines.append(
            f"- user_id=\"{m.get('user_id', '')}\"{handle_str} | display_name=\"{m.get('display_name', '')}\""
            f"{alias_str} | status={status}"
        )
    return "\n".join(lines)


def load_rendered_prompt(
    uow_factory: Callable[[], UnitOfWork],
    prompt_key: PromptKey,
    variables: dict[str, str],
) -> str:
    """Load active DB prompt override if present (falling back to built-in default) and interpolate cleanly."""
    with uow_factory() as uow:
        override = uow.admin.get_active_prompt(prompt_key)
    template = override.content if override is not None else PROMPT_SPECS[prompt_key].default_content
    return render_prompt_template(template, variables)


def parse_flex_window_end_dt(draft: dict[str, Any], default_tz: tzinfo | None) -> datetime | None:
    """Parse YYYY-MM-DD flexible window deadline from draft dict into end-of-day tz-aware datetime."""
    raw = draft.get("flex_window_end") or (
        draft.get("anchor_date") if str(draft.get("time_mode") or "") == "FLEXIBLE" else None
    )
    if not raw:
        return None
    try:
        parsed_d = date.fromisoformat(str(raw).strip())
    except ValueError:
        return None
    return datetime(parsed_d.year, parsed_d.month, parsed_d.day, 23, 59, tzinfo=default_tz)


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


def _split_chunks(text: str, chunk_size: int = 1600) -> list[str]:
    return split_ingest_chunks(text, chunk_size=chunk_size)


def _item_to_proposal(item: ExtractedTaskItem) -> DraftTaskProposal:
    exact_dt: datetime | None = None
    if item.exact_iso:
        try:
            exact_dt = datetime.fromisoformat(item.exact_iso)
        except ValueError:
            exact_dt = None
    return DraftTaskProposal(
        draft_id=item.draft_id,
        title=item.title,
        checklist=list(item.checklist),
        deliverable=item.deliverable,
        assignee_id=item.assignee_id,
        time_mode=TimeMode(item.time_mode),
        exact_datetime=exact_dt,
        anchor_date=item.anchor_date,
        anchor=TimeAnchor(item.anchor) if item.anchor else None,
        duration_minutes=item.duration_minutes,
        assignee_relation=item.assignee_relation,
        flex_window_end=item.flex_window_end,
        depends_on_draft_ids=list(item.depends_on_draft_ids),
        fact_refs=list(item.fact_refs),
        missing_slots=list(item.missing_slots),
        source_excerpt=item.source_excerpt,
    )


def _proposal_to_dict(p: DraftTaskProposal) -> dict[str, Any]:
    return {
        "draft_id": p.draft_id,
        "title": p.title,
        "checklist": p.checklist,
        "deliverable": p.deliverable,
        "assignee_id": p.assignee_id,
        "assignee_relation": p.assignee_relation,
        "time_mode": p.time_mode.value,
        "exact_datetime": p.exact_datetime.isoformat() if p.exact_datetime else None,
        "anchor_date": p.anchor_date,
        "anchor": p.anchor.value if p.anchor else None,
        "flex_window_end": p.flex_window_end,
        "duration_minutes": p.duration_minutes,
        "depends_on_draft_ids": p.depends_on_draft_ids,
        "depends_on_task_ids": p.depends_on_task_ids,
        "fact_refs": p.fact_refs,
        "missing_slots": p.missing_slots,
        "source_span_id": p.source_span_id,
        "source_excerpt": p.source_excerpt,
    }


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
    uow_factory: Callable[[], UnitOfWork],
    clock: Clock,
    id_gen: IdGenerator,
    llm_factory: Callable[[str | None], LLMProvider],
    task_service: TaskService,
    fact_service: FactService,
    checkpointer: BaseCheckpointSaver[Any],
    event_bus: EventBus | None = None,
    stage_callback: Callable[[str, str], Any] | None = None,
    chunk_size: int = 1600,
    max_chunks: int = 10,
) -> Any:
    tools = DomainTools(uow_factory)
    ctx_builder = ContextBuilder()
    stage_accepts_meta = False
    if stage_callback is not None:
        try:
            sig = inspect.signature(stage_callback)
            pos_params = [
                p
                for p in sig.parameters.values()
                if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
            ]
            has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in sig.parameters.values())
            stage_accepts_meta = has_varargs or "meta" in sig.parameters or len(pos_params) >= 3
        except (TypeError, ValueError):
            stage_accepts_meta = False

    async def _emit_stage(run_id: str, stage: str, meta: dict[str, Any] | None = None) -> None:
        if stage_callback is None:
            return
        if stage_accepts_meta:
            await stage_callback(run_id, stage, meta)  # type: ignore[call-arg]
        else:
            await stage_callback(run_id, stage)

    def _principal_from_state(state: IngestState) -> Principal:
        allowed = state.get("allowed_scope_ids")
        return Principal(
            principal_type="user",
            user_id=state["actor_id"],
            token_id=None,
            permissions=frozenset(state.get("permissions", [])),
            allowed_scope_ids=frozenset(allowed) if allowed is not None else None,
        )

    async def prepare_context(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "reading_context")
        principal = _principal_from_state(state)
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
        principal = _principal_from_state(state)
        hits: list[dict[str, Any]] = list(state.get("archive_hits", []))
        seen_ids = {str(h["task_id"]) for h in hits if "task_id" in h}
        for q in state.get("archive_queries", [])[:3]:
            for item in tools.search_archive_tasks(principal, state["scope_id"], q):
                if item["task_id"] not in seen_ids:
                    seen_ids.add(item["task_id"])
                    hits.append(item)
        return {"archive_hits": hits}

    async def extract_tasks(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "extracting")
        llm = llm_factory(state["actor_id"])
        raw_text = state["raw_text"]
        mode = state.get("mode", "auto")
        is_batch = mode == "batch" or len(raw_text) > 2000
        chunks = split_ingest_chunks(raw_text, chunk_size=chunk_size)[: max(1, max_chunks)] if is_batch else [raw_text]
        ctx = state.get("context_summary", {})
        now = clock.now()
        tool_round = int(state.get("tool_round", 0))

        persp_raw = state.get("perspective", {})
        input_mode = str(persp_raw.get("input_mode") or "self_composer")
        if input_mode not in ("self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"):
            input_mode = "self_composer"
        persp = PerspectiveMeta(
            speaker_id=str(persp_raw.get("speaker_id") or state["actor_id"]),
            addressee_id=persp_raw.get("addressee_id"),
            input_mode=cast(
                Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"],
                input_mode,
            ),
        )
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
                for item in extracted.tasks:
                    norm_title = re.sub(r"\s+", "", item.title).lower()
                    if norm_title in seen_titles:
                        continue
                    seen_titles.add(norm_title)
                    item.draft_id = f"b_{idx}_{item.draft_id}"
                    raw_items.append(item)
                for fc in extracted.fact_candidates:
                    fact_candidates.append(fc.model_dump())
                obsolete_notes.extend(extracted.obsolete_notes)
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

                for item in extracted.tasks:
                    norm_title = re.sub(r"\s+", "", item.title).lower()
                    if norm_title in seen_titles:
                        continue
                    seen_titles.add(norm_title)
                    if is_batch:
                        item.draft_id = f"b_{idx}_{item.draft_id}"
                    raw_items.append(item)
                for fc in extracted.fact_candidates:
                    fact_candidates.append(fc.model_dump())
                obsolete_notes.extend(extracted.obsolete_notes)

        await _emit_stage(state["run_id"], "checking_conflicts")

        with uow_factory() as uow:
            scope = uow.scopes.get_scope(state["scope_id"])
            members = uow.scopes.list_members(state["scope_id"])
            prefs_map = {m.user_id: p for m in members if (p := uow.users.get_preferences(m.user_id)) is not None}
            valid_facts = {f.fact_id for f in uow.facts.list_facts_in_scope(state["scope_id"])}

        reconciled = reconcile_draft_proposals(
            proposals=[_item_to_proposal(it) for it in raw_items],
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
            "drafts": [_proposal_to_dict(d) for d in reconciled],
            "source_spans": spans,
            "fact_candidates": fact_candidates,
            "obsolete_notes": obsolete_notes,
        }

    async def execute_tools(state: IngestState) -> dict[str, Any]:
        await _emit_stage(state["run_id"], "reading_context")
        principal = _principal_from_state(state)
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
        principal = _principal_from_state(state)
        scope_id = state["scope_id"]
        default_tz = clock.now().tzinfo
        committed_facts: list[str] = []
        emitted_events: list[DomainEvent] = []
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

        drafts = list(state.get("drafts", []))
        draft_to_real_id: dict[str, str] = {}
        committed_tasks: list[str] = []

        # Create tasks respecting draft dependencies cleanly
        pending = list(drafts)
        max_passes = len(pending) + 1
        for _ in range(max_passes):
            if not pending:
                break
            progressed = False
            next_pending: list[dict[str, Any]] = []
            for d in pending:
                dep_drafts = [str(x) for x in d.get("depends_on_draft_ids", [])]
                if any(
                    dd not in draft_to_real_id and any(p.get("draft_id") == dd for p in drafts) for dd in dep_drafts
                ):
                    next_pending.append(d)
                    continue
                resolved_deps = [draft_to_real_id[dd] for dd in dep_drafts if dd in draft_to_real_id]
                resolved_deps.extend(str(x) for x in d.get("depends_on_task_ids", []))
                due_dt = datetime.fromisoformat(d["exact_datetime"]) if d.get("exact_datetime") else None
                flex_end_dt = parse_flex_window_end_dt(d, default_tz)
                spans = []
                if d.get("source_excerpt"):
                    spans.append(
                        SourceSpan(
                            span_id=str(d.get("source_span_id") or id_gen.new_id("sp")),
                            start_char=0,
                            end_char=len(str(d["source_excerpt"])),
                            excerpt=str(d["source_excerpt"]),
                        )
                    )
                created, task_events = task_service.create_task(
                    principal,
                    scope_id,
                    title=str(d["title"]),
                    checklist=[str(c) for c in d.get("checklist", [])],
                    deliverable=d.get("deliverable"),
                    assignee_id=str(d.get("assignee_id") or "UNASSIGNED"),
                    due_at=due_dt,
                    duration_minutes=int(d.get("duration_minutes", 60)),
                    time_mode=TimeMode(str(d.get("time_mode") or "TBD")),
                    flex_window_end=flex_end_dt,
                    depends_on=resolved_deps,
                    fact_refs=[str(fid) for fid in d.get("fact_refs", [])],
                    missing_slots=[str(ms) for ms in d.get("missing_slots", [])],
                    source_spans=spans,
                    source_text=str(d.get("source_excerpt") or state["raw_text"][:400]),
                    mark_conflict_on_hard_lock=True,
                )
                emitted_events.extend(task_events)
                draft_to_real_id[str(d["draft_id"])] = created.task_id
                committed_tasks.append(created.task_id)
                progressed = True
            pending = next_pending
            if not progressed:
                break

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
