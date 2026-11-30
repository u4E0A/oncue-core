"""Pydantic structured output schemas for LangGraph LLM nodes."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class ArchiveQueryPlan(BaseModel):
    needs_archive_lookup: bool = False
    search_queries: list[str] = Field(default_factory=list, max_length=3)
    fact_keywords: list[str] = Field(default_factory=list, max_length=3)


class ExtractedTaskItem(BaseModel):
    draft_id: str = Field(description="Local draft identifier such as d_1, d_2")
    title: str = Field(description="Verb-first short title <= 15 chars")
    checklist: list[str] = Field(default_factory=list, max_length=3)
    deliverable: str | None = None
    assignee_id: str = Field(default="UNASSIGNED")
    time_mode: Literal["EXACT", "FLEXIBLE", "TBD"] = "TBD"
    exact_iso: str | None = Field(
        default=None, description="ISO8601 datetime WITH timezone offset only if explicitly stated"
    )
    anchor_date: str | None = Field(default=None, description="YYYY-MM-DD when using an explicit work schedule anchor")
    anchor: Literal["WORK_START", "NOON", "WORK_END", "EVENING"] | None = None
    duration_minutes: int = Field(default=60, ge=15, le=480)
    depends_on_draft_ids: list[str] = Field(default_factory=list)
    fact_refs: list[str] = Field(default_factory=list)
    missing_slots: list[str] = Field(default_factory=list, max_length=2)
    source_excerpt: str | None = None


class ExtractedFactCandidate(BaseModel):
    label: str
    definition: str
    value: str


class IngestExtractionOutput(BaseModel):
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
