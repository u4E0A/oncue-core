"""IngestGraph: cold-archive tool loop, Map-Reduce batch chunking, deterministic reconcile, and interrupt review."""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any, TypedDict

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from oncue.domain.context_builder import ContextBuilder
from oncue.domain.models import (
    DraftTaskProposal,
    PerspectiveMeta,
    Principal,
    SourceSpan,
    TimeAnchor,
    TimeMode,
)
from oncue.domain.ports import Clock, IdGenerator, LLMProvider, UnitOfWork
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
    is_batch: bool
    drafts: list[dict[str, Any]]
    source_spans: list[dict[str, Any]]
    fact_candidates: list[dict[str, Any]]
    obsolete_notes: list[str]
    committed_task_ids: list[str]
    committed_fact_ids: list[str]
    stage: str


_WEEKDAY_ZH = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
_ARCHIVE_LOOKUP_CUES_RE = re.compile(
    r"(?:沿用|上次|之前|历史|归档|参考|旧版|继续|接着|前面|同上|群里|纪要|复用|对照|按照|依据|资料|口径|预算|地址|链接|文档|规范|老规矩)"
)


def should_plan_archive_lookup(raw_text: str, mode: str = "auto") -> bool:
    """Return True only when context/archive lookup adds value (saves 1 LLM round-trip on quick captures)."""
    stripped = raw_text.strip()
    if mode == "batch" or len(stripped) > 160:
        return True
    return bool(_ARCHIVE_LOOKUP_CUES_RE.search(stripped))


def format_calendar_reference(now: datetime, *, horizon_days: int = 14) -> str:
    """Format current datetime and upcoming 14-day weekday lookup table for LLM prompts."""
    today_wd = _WEEKDAY_ZH[now.weekday()]
    upcoming = [
        f"{(now + timedelta(days=offset)).date().isoformat()}({_WEEKDAY_ZH[(now + timedelta(days=offset)).weekday()]})"
        for offset in range(horizon_days)
    ]
    return (
        f"Current datetime: {now.isoformat()} ({today_wd}).\n"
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


def _split_chunks(text: str, chunk_size: int = 1600) -> list[str]:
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
        "time_mode": p.time_mode.value,
        "exact_datetime": p.exact_datetime.isoformat() if p.exact_datetime else None,
        "anchor_date": p.anchor_date,
        "anchor": p.anchor.value if p.anchor else None,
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
    stage_callback: Callable[[str, str], Any] | None = None,
) -> Any:
    tools = DomainTools(uow_factory)
    ctx_builder = ContextBuilder()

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
        if stage_callback:
            await stage_callback(state["run_id"], "reading_context")
        principal = _principal_from_state(state)
        with uow_factory() as uow:
            ctx = ctx_builder.build_for_scope(uow, principal, state["scope_id"])

        archive_queries: list[str] = []
        fact_hits: list[dict[str, Any]] = []
        if should_plan_archive_lookup(state["raw_text"], state.get("mode", "auto")):
            llm = llm_factory(state["actor_id"])
            plan = await llm.generate_structured(
                role="extraction",
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "Decide whether the user text references historical completed tasks or "
                            "project facts that need lookup before extraction. Keep queries concise."
                        ),
                    },
                    {"role": "user", "content": state["raw_text"][:1500]},
                ],
                output_schema=ArchiveQueryPlan,
            )
            archive_queries = plan.search_queries if plan.needs_archive_lookup else []
            if plan.fact_keywords:
                fact_hits = [
                    hit for kw in plan.fact_keywords for hit in tools.lookup_fact(state["scope_id"], kw)
                ]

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
        }

    def route_archive(state: IngestState) -> str:
        return "lookup_archive" if state.get("archive_queries") else "extract_tasks"

    async def lookup_archive(state: IngestState) -> dict[str, Any]:
        principal = _principal_from_state(state)
        hits: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for q in state.get("archive_queries", [])[:3]:
            for item in tools.search_archive_tasks(principal, state["scope_id"], q):
                if item["task_id"] not in seen_ids:
                    seen_ids.add(item["task_id"])
                    hits.append(item)
        return {"archive_hits": hits}

    async def extract_tasks(state: IngestState) -> dict[str, Any]:
        if stage_callback:
            await stage_callback(state["run_id"], "extracting")
        llm = llm_factory(state["actor_id"])
        raw_text = state["raw_text"]
        is_batch = state.get("mode") == "batch" or len(raw_text) > 2000
        chunks = _split_chunks(raw_text) if is_batch else [raw_text]
        ctx = state.get("context_summary", {})
        now = clock.now()

        raw_items: list[ExtractedTaskItem] = []
        fact_candidates: list[dict[str, Any]] = []
        obsolete_notes: list[str] = []
        seen_titles: set[str] = set()
        persp_raw = state.get("perspective", {})
        persp = PerspectiveMeta(
            speaker_id=persp_raw.get("speaker_id", state["actor_id"]),
            addressee_id=persp_raw.get("addressee_id"),
            input_mode=persp_raw.get("input_mode", "self_composer"),
        )
        cal_ref = format_calendar_reference(now)
        roster_text = format_member_roster(list(ctx.get("members", [])))

        for idx, chunk in enumerate(chunks):
            sys_prompt = (
                f"{cal_ref}\n"
                f"Target scope: {state['scope_id']}.\n"
                f"Input perspective: mode={persp.input_mode}, speaker_id={persp.speaker_id}, "
                f"addressee_id={persp.addressee_id}.\n"
                f"Allowed members:\n{roster_text}\n"
                f"Canonical facts (ONLY valid fact_id values): {ctx.get('facts', [])}\n"
                f"Archive context: {state.get('archive_hits', [])}\n"
                "Strict extraction rules:\n"
                "1. Title: concise verb-first title <= 15 chars; <= 3 checklist items (<= 25 chars); "
                "<= 2 missing_slots.\n"
                "2. assignee_id: MUST copy exact user_id from Allowed members OR 'UNASSIGNED'. "
                "If a surname/honorific ('小王'/'老王') is ambiguous or names an outsider, output 'UNASSIGNED'. "
                "For vocative or help requests addressing a team member ('小周帮我...', '那个小周啊...帮我...', "
                "'麻烦周越...'), assign THAT addressed member (NOT speaker_id) and include their name in source_excerpt. "
                "Otherwise for '我' in self_composer, assign speaker_id.\n"
                "3. Time fields: resolve relative dates ('明天','周四','下周一') to YYYY-MM-DD using the calendar. "
                "For anchors ('一早/上班前'->WORK_START, '中午前'->NOON, '下班前'->WORK_END, '晚上'->EVENING), "
                "MUST set time_mode='EXACT', anchor_date='YYYY-MM-DD', anchor='...', exact_iso=null so the backend "
                "resolves personal work hours. Only set exact_iso (+08:00) for explicit clock hours like 15:00. "
                "For flexible deadlines/errands without an exact clock hour ('这周内','月底前','有空再弄','抽空','顺便'), "
                "MUST set time_mode='FLEXIBLE', exact_iso=null, anchor=null (and set anchor_date='YYYY-MM-DD' to the window end if mentioned). "
                "Otherwise use TBD.\n"
                "4. fact_refs: ONLY copy existing fact_id strings from Canonical facts (never fake IDs like f_1); "
                "put new discovered facts into fact_candidates.\n"
                "5. source_excerpt: copy a verbatim contiguous substring per task, "
                "preserving any speaker prefix ('老陈: ...')."
            )
            extracted = await llm.generate_structured(
                role="extraction",
                messages=[
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": chunk},
                ],
                output_schema=IngestExtractionOutput,
            )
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

        if stage_callback:
            await stage_callback(state["run_id"], "checking_conflicts")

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
            "drafts": [_proposal_to_dict(d) for d in reconciled],
            "source_spans": spans,
            "fact_candidates": fact_candidates,
            "obsolete_notes": obsolete_notes,
        }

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
        committed_facts: list[str] = []
        for fc in state.get("fact_candidates", []):
            if not fc.get("label") or not fc.get("value"):
                continue
            fact, _ = fact_service.create_fact(
                principal,
                scope_id,
                label=str(fc["label"]),
                definition=str(fc.get("definition") or fc["label"]),
                value=str(fc["value"]),
            )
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
                created, _ = task_service.create_task(
                    principal,
                    scope_id,
                    title=str(d["title"]),
                    checklist=[str(c) for c in d.get("checklist", [])],
                    deliverable=d.get("deliverable"),
                    assignee_id=str(d.get("assignee_id") or "UNASSIGNED"),
                    due_at=due_dt,
                    duration_minutes=int(d.get("duration_minutes", 60)),
                    time_mode=TimeMode(str(d.get("time_mode") or "TBD")),
                    depends_on=resolved_deps,
                    fact_refs=[str(fid) for fid in d.get("fact_refs", [])],
                    missing_slots=[str(ms) for ms in d.get("missing_slots", [])],
                    source_spans=spans,
                    source_text=str(d.get("source_excerpt") or state["raw_text"][:400]),
                    mark_conflict_on_hard_lock=True,
                )
                draft_to_real_id[str(d["draft_id"])] = created.task_id
                committed_tasks.append(created.task_id)
                progressed = True
            pending = next_pending
            if not progressed:
                break

        return {
            "stage": "completed",
            "committed_task_ids": committed_tasks,
            "committed_fact_ids": committed_facts,
        }

    builder = StateGraph(IngestState)
    builder.add_node("prepare_context", prepare_context)
    builder.add_node("lookup_archive", lookup_archive)
    builder.add_node("extract_tasks", extract_tasks)
    builder.add_node("human_review", human_review)
    builder.add_node("commit_approved", commit_approved)

    builder.add_edge(START, "prepare_context")
    builder.add_conditional_edges(
        "prepare_context",
        route_archive,
        {"lookup_archive": "lookup_archive", "extract_tasks": "extract_tasks"},
    )
    builder.add_edge("lookup_archive", "extract_tasks")
    builder.add_edge("extract_tasks", "human_review")
    builder.add_edge("human_review", "commit_approved")
    builder.add_edge("commit_approved", END)

    return builder.compile(checkpointer=checkpointer)
