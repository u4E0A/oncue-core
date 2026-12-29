"""Shared formatting, state conversion, prompt loading, and draft commit helpers for orchestrator graphs."""

from __future__ import annotations

import calendar
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import date, datetime, timedelta, tzinfo
from typing import Any, Literal, cast

from oncue.domain.models import (
    BotKind,
    BotScopeGrant,
    DomainEvent,
    DraftTaskProposal,
    PerspectiveMeta,
    Principal,
    PromptKey,
    Scope,
    ScopeMember,
    SourceSpan,
    SubjectType,
    TimeAnchor,
    TimeMode,
)
from oncue.domain.ports import IdGenerator, UoWFactory
from oncue.domain.prompts import PROMPT_SPECS, render_prompt_template
from oncue.domain.rules.reconcile import reconcile_draft_proposals
from oncue.domain.services import TaskService
from oncue.orchestrator.schemas import ExtractedTaskItem

_WEEKDAY_EN = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_VALID_INPUT_MODES = frozenset(
    {"self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"}
)


def serialize_principal_for_state(principal: Principal) -> dict[str, Any]:
    """Serialize a full domain Principal into JSON-safe LangGraph state fields."""
    grants_payload: dict[str, dict[str, Any]] | None = None
    if principal.bot_scope_grants is not None:
        grants_payload = {
            sid: {
                "grant_id": g.grant_id,
                "token_id": g.token_id,
                "scope_id": g.scope_id,
                "status": g.status,
                "permissions": sorted(g.permissions),
                "resource_owner_type": g.resource_owner_type,
                "resource_owner_id": g.resource_owner_id,
                "granted_by": g.granted_by,
                "approved_by": g.approved_by,
                "expires_at": g.expires_at.isoformat() if g.expires_at else None,
                "grant_version": g.grant_version,
            }
            for sid, g in principal.bot_scope_grants.items()
        }
    return {
        "actor_id": principal.user_id,
        "principal_type": principal.principal_type,
        "token_id": principal.token_id,
        "permissions": sorted(principal.permissions),
        "allowed_scope_ids": (
            sorted(principal.allowed_scope_ids) if principal.allowed_scope_ids is not None else None
        ),
        "bridge_id": principal.bridge_id,
        "is_instance_admin": principal.is_instance_admin,
        "bot_kind": principal.bot_kind,
        "organization_id": principal.organization_id,
        "allow_direct_write": principal.allow_direct_write,
        "grant_version": principal.grant_version,
        "bot_scope_grants": grants_payload,
        "session_id": principal.session_id,
    }


def principal_from_state(
    state: Mapping[str, Any],
    config: Mapping[str, Any] | None = None,
) -> Principal:
    """Build a full domain Principal from LangGraph runtime config or serialized state."""
    if config is not None:
        configurable = config.get("configurable")
        if isinstance(configurable, Mapping):
            live_principal = configurable.get("principal")
            if isinstance(live_principal, Principal):
                return live_principal

    allowed = state.get("allowed_scope_ids")
    raw_type = str(state.get("principal_type") or "user")
    principal_type: Literal["user", "pat", "bot", "bridge"] = (
        cast(Literal["user", "pat", "bot", "bridge"], raw_type)
        if raw_type in {"user", "pat", "bot", "bridge"}
        else "user"
    )
    raw_bot_kind = state.get("bot_kind")
    bot_kind: BotKind | None = (
        cast(BotKind, raw_bot_kind)
        if raw_bot_kind in {"personal", "workspace", "organization"}
        else None
    )
    raw_grants = state.get("bot_scope_grants")
    bot_scope_grants: dict[str, BotScopeGrant] | None = None
    if isinstance(raw_grants, Mapping):
        bot_scope_grants = {}
        for sid, g_raw in raw_grants.items():
            if not isinstance(g_raw, Mapping):
                continue
            exp_raw = g_raw.get("expires_at")
            exp_dt = datetime.fromisoformat(str(exp_raw)) if exp_raw else None
            bot_scope_grants[str(sid)] = BotScopeGrant(
                grant_id=str(g_raw["grant_id"]),
                token_id=str(g_raw["token_id"]),
                scope_id=str(g_raw["scope_id"]),
                status=cast(Any, str(g_raw["status"])),
                permissions=frozenset(g_raw.get("permissions", [])),
                resource_owner_type=cast(SubjectType, str(g_raw["resource_owner_type"])),
                resource_owner_id=str(g_raw["resource_owner_id"]),
                granted_by=str(g_raw["granted_by"]),
                approved_by=str(g_raw["approved_by"]) if g_raw.get("approved_by") is not None else None,
                expires_at=exp_dt,
                grant_version=int(g_raw.get("grant_version", 1)),
            )
    return Principal(
        principal_type=principal_type,
        user_id=state.get("actor_id"),
        token_id=state.get("token_id"),
        permissions=frozenset(state.get("permissions", [])),
        allowed_scope_ids=frozenset(allowed) if allowed is not None else None,
        bridge_id=state.get("bridge_id"),
        is_instance_admin=bool(state.get("is_instance_admin", False)),
        bot_kind=bot_kind,
        organization_id=state.get("organization_id"),
        allow_direct_write=bool(state.get("allow_direct_write", False)),
        grant_version=int(state.get("grant_version", 1)),
        bot_scope_grants=bot_scope_grants,
        session_id=state.get("session_id"),
    )


def perspective_from_state(state: Mapping[str, Any]) -> PerspectiveMeta:
    """Build validated PerspectiveMeta from a graph state dictionary."""
    persp_raw = state.get("perspective", {})
    mode = str(persp_raw.get("input_mode") or "self_composer")
    if mode not in _VALID_INPUT_MODES:
        mode = "self_composer"
    return PerspectiveMeta(
        speaker_id=str(persp_raw.get("speaker_id") or state["actor_id"]),
        addressee_id=persp_raw.get("addressee_id"),
        input_mode=cast(
            Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"],
            mode,
        ),
    )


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
    uow_factory: UoWFactory,
    prompt_key: PromptKey,
    variables: dict[str, str],
) -> str:
    """Load active DB prompt override if present (falling back to built-in default) and interpolate cleanly."""
    with uow_factory() as uow:
        override = uow.admin.get_active_prompt(prompt_key)
    template = override.content if override is not None else PROMPT_SPECS[prompt_key].default_content
    return render_prompt_template(template, variables)


def parse_flex_window_end_dt(draft: dict[str, Any], default_tz: tzinfo | None) -> datetime | None:
    """Parse YYYY-MM-DD or ISO-8601 flexible window deadline from draft dict."""
    if "flex_window_end" in draft:
        raw = draft.get("flex_window_end")
    elif str(draft.get("time_mode") or "") == "FLEXIBLE":
        raw = draft.get("anchor_date")
    else:
        raw = None
    if not raw:
        return None
    text = str(raw).strip()
    if not text:
        return None
    if "T" in text or "t" in text or " " in text:
        try:
            parsed_dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed_dt if parsed_dt.tzinfo is not None else parsed_dt.replace(tzinfo=default_tz)
    try:
        parsed_d = date.fromisoformat(text)
    except ValueError:
        return None
    return datetime(parsed_d.year, parsed_d.month, parsed_d.day, 23, 59, tzinfo=default_tz)


def item_to_proposal(item: ExtractedTaskItem) -> DraftTaskProposal:
    """Convert an LLM-extracted task schema item into a domain DraftTaskProposal."""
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


def proposal_to_dict(p: DraftTaskProposal) -> dict[str, Any]:
    """Serialize a domain DraftTaskProposal into JSON-compatible graph state."""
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


StageCallback = Callable[[str, str, dict[str, Any] | None], Awaitable[None]]


def reconcile_scope_drafts(
    uow_factory: UoWFactory,
    *,
    scope_id: str,
    items: Sequence[ExtractedTaskItem],
    raw_text: str,
    perspective: PerspectiveMeta,
    now: datetime,
) -> tuple[Scope | None, list[ScopeMember], list[DraftTaskProposal]]:
    """Load scope metadata/preferences/facts and run deterministic draft reconciliation."""
    with uow_factory() as uow:
        scope = uow.scopes.get_scope(scope_id)
        members = uow.scopes.list_members(scope_id)
        prefs_map = {m.user_id: p for m in members if (p := uow.users.get_preferences(m.user_id)) is not None}
        valid_facts = {f.fact_id for f in uow.facts.list_facts_in_scope(scope_id)}

    reconciled = reconcile_draft_proposals(
        proposals=[item_to_proposal(it) for it in items],
        raw_text=raw_text,
        perspective=perspective,
        scope=scope,
        scope_members=members,
        prefs_by_user=prefs_map,
        is_personal_scope=scope_id.startswith("personal/"),
        valid_fact_ids=valid_facts,
        now=now,
    )
    return scope, members, reconciled


def build_stage_emitter(
    stage_callback: StageCallback | None,
) -> Callable[[str, str, dict[str, Any] | None], Awaitable[None]]:
    """Build a uniform async stage progress emitter."""

    async def _emit(run_id: str, stage: str, meta: dict[str, Any] | None = None) -> None:
        if stage_callback is not None:
            await stage_callback(run_id, stage, meta)

    return _emit


def _commit_single_draft(
    d: dict[str, Any],
    *,
    task_service: TaskService,
    principal: Principal,
    scope_id: str,
    draft_to_real_id: dict[str, str],
    spans_by_id: dict[str, dict[str, Any]],
    spans_by_draft: dict[str, dict[str, Any]],
    default_tz: tzinfo | None,
    fallback_source_text: str,
    id_gen: IdGenerator | None,
    include_source_spans: bool,
    include_task_deps: bool,
) -> tuple[str, list[DomainEvent]]:
    dep_drafts = [str(x) for x in d.get("depends_on_draft_ids", [])]
    resolved_deps = [draft_to_real_id[dd] for dd in dep_drafts if dd in draft_to_real_id]
    if include_task_deps:
        resolved_deps.extend(str(x) for x in d.get("depends_on_task_ids", []))
    due_dt = datetime.fromisoformat(d["exact_datetime"]) if d.get("exact_datetime") else None
    flex_end_dt = parse_flex_window_end_dt(d, default_tz)

    spans: list[SourceSpan] = []
    if include_source_spans:
        matched_span = (
            spans_by_id.get(str(d.get("source_span_id") or ""))
            or spans_by_draft.get(str(d.get("draft_id") or ""))
        )
        excerpt = str(d.get("source_excerpt") or (matched_span or {}).get("excerpt") or "")
        if excerpt:
            span_id = str(
                d.get("source_span_id")
                or (matched_span or {}).get("span_id")
                or (id_gen.new_id("sp") if id_gen is not None else "sp")
            )
            start_char = matched_span.get("start_char") if matched_span else None
            end_char = matched_span.get("end_char") if matched_span else None
            if not isinstance(start_char, int) or not isinstance(end_char, int) or end_char < start_char:
                found_idx = fallback_source_text.find(excerpt)
                start_char = found_idx if found_idx >= 0 else 0
                end_char = start_char + len(excerpt)
            spans.append(
                SourceSpan(
                    span_id=span_id,
                    start_char=start_char,
                    end_char=end_char,
                    excerpt=excerpt,
                )
            )

    source_text = (
        str(d.get("source_excerpt") or fallback_source_text[:400])
        if include_source_spans
        else fallback_source_text[:400]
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
        source_text=source_text,
        mark_conflict_on_hard_lock=True,
    )
    return created.task_id, task_events


def commit_drafts_in_order(
    *,
    task_service: TaskService,
    principal: Principal,
    scope_id: str,
    drafts: list[dict[str, Any]],
    default_tz: tzinfo | None,
    fallback_source_text: str,
    id_gen: IdGenerator | None = None,
    source_spans: list[dict[str, Any]] | None = None,
    include_source_spans: bool = False,
    include_task_deps: bool = False,
) -> tuple[list[str], list[DomainEvent]]:
    """Create confirmed draft tasks in topological dependency order."""
    known_draft_ids = {str(p["draft_id"]) for p in drafts if p.get("draft_id") is not None}
    spans_by_id: dict[str, dict[str, Any]] = {}
    spans_by_draft: dict[str, dict[str, Any]] = {}
    for sp in source_spans or ():
        if sp.get("span_id") is not None:
            spans_by_id[str(sp["span_id"])] = sp
        if sp.get("draft_id") is not None:
            spans_by_draft[str(sp["draft_id"])] = sp

    draft_to_real_id: dict[str, str] = {}
    committed_tasks: list[str] = []
    emitted_events: list[DomainEvent] = []

    pending = list(drafts)
    for _ in range(len(pending) + 1):
        if not pending:
            break
        progressed = False
        next_pending: list[dict[str, Any]] = []
        for d in pending:
            dep_drafts = [str(x) for x in d.get("depends_on_draft_ids", [])]
            if any(dd not in draft_to_real_id and dd in known_draft_ids for dd in dep_drafts):
                next_pending.append(d)
                continue
            task_id, task_events = _commit_single_draft(
                d,
                task_service=task_service,
                principal=principal,
                scope_id=scope_id,
                draft_to_real_id=draft_to_real_id,
                spans_by_id=spans_by_id,
                spans_by_draft=spans_by_draft,
                default_tz=default_tz,
                fallback_source_text=fallback_source_text,
                id_gen=id_gen,
                include_source_spans=include_source_spans,
                include_task_deps=include_task_deps,
            )
            emitted_events.extend(task_events)
            draft_to_real_id[str(d["draft_id"])] = task_id
            committed_tasks.append(task_id)
            progressed = True
        pending = next_pending
        if not progressed:
            break

    # Break any remaining cyclic dependencies among drafts instead of dropping them silently.
    for d in pending:
        task_id, task_events = _commit_single_draft(
            d,
            task_service=task_service,
            principal=principal,
            scope_id=scope_id,
            draft_to_real_id=draft_to_real_id,
            spans_by_id=spans_by_id,
            spans_by_draft=spans_by_draft,
            default_tz=default_tz,
            fallback_source_text=fallback_source_text,
            id_gen=id_gen,
            include_source_spans=include_source_spans,
            include_task_deps=include_task_deps,
        )
        emitted_events.extend(task_events)
        draft_to_real_id[str(d["draft_id"])] = task_id
        committed_tasks.append(task_id)

    return committed_tasks, emitted_events
