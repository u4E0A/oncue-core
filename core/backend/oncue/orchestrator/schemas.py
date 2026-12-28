"""Pydantic structured output schemas for LangGraph LLM nodes."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from oncue.domain.models import MAX_TASK_DURATION_MINUTES


class ArchiveQueryPlan(BaseModel):
    needs_archive_lookup: bool = False
    search_queries: list[str] = Field(default_factory=list, max_length=3)
    fact_keywords: list[str] = Field(default_factory=list, max_length=3)


class ArchiveToolRequest(BaseModel):
    tool: Literal["search_archive_tasks", "lookup_fact"]
    query: str = Field(min_length=1, max_length=120)


class ExtractedTaskItem(BaseModel):
    draft_id: str = Field(description="Local draft identifier such as d_1, d_2")
    title: str = Field(
        description=(
            "Verb-first short title <= 30 visual units (<= 15 CJK chars or <= 30 Latin chars) in the input language"
        )
    )
    checklist: list[str] = Field(default_factory=list, max_length=3)
    deliverable: str | None = None
    assignee_relation: Literal["self", "addressee", "delegated_member", "outsider", "ambiguous", "unspecified"] = (
        Field(
            default="unspecified",
            description="Semantic ownership relation: self, addressee, delegated_member, outsider, ambiguous, etc.",
        )
    )
    assignee_id: str = Field(default="UNASSIGNED")
    time_mode: Literal["EXACT", "FLEXIBLE", "TBD"] = "TBD"
    exact_iso: str | None = Field(
        default=None, description="ISO8601 datetime WITH timezone offset only if an explicit clock hour is stated"
    )
    anchor_date: str | None = Field(default=None, description="YYYY-MM-DD when using an explicit work schedule anchor")
    anchor: Literal["WORK_START", "NOON", "WORK_END", "EVENING"] | None = None
    flex_window_end: str | None = Field(
        default=None, description="YYYY-MM-DD deadline window end ONLY for time_mode='FLEXIBLE', null otherwise"
    )
    duration_minutes: int = Field(default=60, ge=15, le=MAX_TASK_DURATION_MINUTES)
    depends_on_draft_ids: list[str] = Field(default_factory=list)
    fact_refs: list[str] = Field(default_factory=list)
    missing_slots: list[str] = Field(default_factory=list, max_length=2)
    source_excerpt: str | None = None


class ExtractedFactCandidate(BaseModel):
    label: str
    definition: str
    value: str


class IngestExtractionOutput(BaseModel):
    detected_intent: Literal["extract", "plan"] = Field(
        default="extract",
        description="Set 'plan' ONLY when mode=='auto' and user asks to plan/schedule a multi-step goal",
    )
    tool_requests: list[ArchiveToolRequest] = Field(
        default_factory=list,
        max_length=3,
        description="Only request historical task/fact lookups in tool_round==0 when genuinely needed",
    )
    tasks: list[ExtractedTaskItem] = Field(default_factory=list)
    fact_candidates: list[ExtractedFactCandidate] = Field(default_factory=list)
    obsolete_notes: list[str] = Field(default_factory=list)


class PlannerFixOutput(BaseModel):
    tasks: list[ExtractedTaskItem] = Field(default_factory=list)
    rationale: str = ""


class NegotiationProposalItem(BaseModel):
    option_id: str
    strategy: Literal["defer", "handoff", "decline"]
    target_start_iso: str | None = None
    handoff_to_user_id: str | None = None
    summary: str


class NegotiationOptionsOutput(BaseModel):
    options: list[NegotiationProposalItem] = Field(default_factory=list, max_length=3)


class TaskNegotiationParseOutput(BaseModel):
    stance: Literal["COUNTER_TERMS", "PROPOSE_CHANGES", "REQUEST_REASSIGN", "SUGGEST_CANCEL"] = "PROPOSE_CHANGES"
    proposed_due_at: str | None = Field(
        default=None,
        description="ISO8601 datetime WITH timezone offset when proposing a specific date & clock time, else null",
    )
    proposed_anchor_date: str | None = Field(
        default=None,
        description="YYYY-MM-DD when using an explicit work schedule anchor instead of exact hour, else null",
    )
    proposed_anchor: Literal["WORK_START", "NOON", "WORK_END", "EVENING"] | None = None
    proposed_duration_minutes: int | None = Field(default=None, ge=15, le=MAX_TASK_DURATION_MINUTES)
    proposed_time_mode: Literal["EXACT", "FLEXIBLE", "TBD"] | None = None
    proposed_deliverable: str | None = None
    proposed_checklist: list[str] | None = Field(default=None, max_length=3)
    suggested_assignee_id: str | None = Field(
        default=None,
        description="Exact user_id copied from Allowed workspace members or 'UNASSIGNED', else null",
    )
    summary_for_recipient: str = Field(
        default="",
        description="Concise structured summary (<= 160 chars) for the task creator in the assignee's language",
    )


class AINegotiationSuggestionItem(BaseModel):
    label: str = Field(min_length=1, max_length=24)
    description: str = Field(default="", max_length=80)
    stance: Literal["COUNTER_TERMS", "PROPOSE_CHANGES", "REQUEST_REASSIGN", "SUGGEST_CANCEL"] = "COUNTER_TERMS"
    proposed_due_at: str | None = None
    proposed_anchor_date: str | None = None
    proposed_anchor: Literal["WORK_START", "NOON", "WORK_END", "EVENING"] | None = None
    proposed_duration_minutes: int | None = Field(default=None, ge=15, le=MAX_TASK_DURATION_MINUTES)
    proposed_time_mode: Literal["EXACT", "FLEXIBLE", "TBD"] | None = None
    proposed_deliverable: str | None = None
    proposed_checklist: list[str] | None = Field(default=None, max_length=3)
    suggested_assignee_id: str | None = None
    raw_message: str = Field(default="", max_length=300)
    summary_for_recipient: str = Field(default="", max_length=160)


class AINegotiationSuggestionsOutput(BaseModel):
    items: list[AINegotiationSuggestionItem] = Field(default_factory=list, max_length=3)


class AITaskSuggestionItem(BaseModel):
    title: str = Field(min_length=1, max_length=30)
    checklist: list[str] = Field(default_factory=list, max_length=3)
    deliverable: str | None = None
    suggested_assignee_id: str | None = None
    time_mode: Literal["EXACT", "FLEXIBLE", "TBD"] = "FLEXIBLE"
    proposed_due_at: str | None = None
    duration_minutes: int = Field(default=60, ge=15, le=MAX_TASK_DURATION_MINUTES)
    description: str = Field(default="", max_length=80)


class AITaskSuggestionsOutput(BaseModel):
    items: list[AITaskSuggestionItem] = Field(default_factory=list, max_length=4)
