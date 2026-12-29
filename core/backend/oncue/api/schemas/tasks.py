"""Task, negotiation, action, ripple, and canonical fact request schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from oncue.domain.models import (
    MAX_TASK_DURATION_MINUTES,
    Rigidity,
    TaskAction,
    TaskNegotiationLeaderDecision,
    TaskNegotiationParseSource,
    TaskNegotiationStance,
    TimeMode,
)


class CreateTaskRequest(BaseModel):
    title: str = Field(min_length=1, max_length=30)
    checklist: list[str] = Field(default_factory=list, max_length=3)
    deliverable: str | None = Field(default=None, max_length=500)
    assignee_id: str | None = None
    due_at: datetime | None = None
    duration_minutes: int = Field(default=60, ge=1, le=MAX_TASK_DURATION_MINUTES)
    time_mode: TimeMode = TimeMode.TBD
    flex_window_end: datetime | None = None
    rigidity: Rigidity = Rigidity.NEGOTIABLE
    depends_on: list[str] = Field(default_factory=list, max_length=50)
    fact_refs: list[str] = Field(default_factory=list, max_length=50)
    missing_slots: list[str] = Field(default_factory=list, max_length=2)
    source_text: str | None = Field(default=None, max_length=4000)
    external_refs: dict[str, str] = Field(default_factory=dict)
    extensions: dict[str, dict[str, Any]] = Field(default_factory=dict)
    mark_conflict_on_hard_lock: bool = False


class UpdateTaskRequest(BaseModel):
    expected_version: int | None = None
    title: str | None = Field(default=None, max_length=60)
    checklist: list[str] | None = Field(default=None, max_length=3)
    deliverable: str | None = Field(default=None, max_length=500)
    clear_deliverable: bool = False
    due_at: datetime | None = None
    clear_due_at: bool = False
    duration_minutes: int | None = Field(default=None, ge=1, le=MAX_TASK_DURATION_MINUTES)
    time_mode: TimeMode | None = None
    flex_window_end: datetime | None = None
    clear_flex_window_end: bool = False
    depends_on: list[str] | None = Field(default=None, max_length=50)
    fact_refs: list[str] | None = Field(default=None, max_length=50)
    unlock_fields: list[str] | None = None
    extensions: dict[str, dict[str, Any]] | None = None
    external_refs: dict[str, str] | None = None
    assignee_id: str | None = None


class ParseTaskNegotiationRequest(BaseModel):
    message: str = Field(min_length=1, max_length=800)


class SubmitTaskNegotiationRequest(BaseModel):
    raw_message: str = Field(default="", max_length=800)
    stance: TaskNegotiationStance | None = None
    summary_for_recipient: str | None = Field(default=None, max_length=240)
    proposed_changes: dict[str, Any] = Field(default_factory=dict)
    parse_source: TaskNegotiationParseSource = "manual"


class ResolveTaskNegotiationRequest(BaseModel):
    decision: TaskNegotiationLeaderDecision
    reply: str = Field(default="", max_length=400)
    assignee_id: str | None = None
    due_at: datetime | None = None
    clear_due_at: bool = False
    duration_minutes: int | None = Field(default=None, ge=1, le=MAX_TASK_DURATION_MINUTES)
    time_mode: TimeMode | None = None
    flex_window_end: datetime | None = None
    clear_flex_window_end: bool = False
    deliverable: str | None = None
    checklist: list[str] | None = Field(default=None, max_length=3)


class AIScopeSuggestionsRequest(BaseModel):
    assignee_id: str | None = None
    hint: str = Field(default="", max_length=200)


class TaskActionRequest(BaseModel):
    action: TaskAction
    payload: dict[str, Any] = Field(default_factory=dict)
    expected_version: int | None = None


class RipplePreviewRequest(BaseModel):
    proposed_due_at: datetime
    proposed_duration_minutes: int | None = Field(default=None, ge=1, le=MAX_TASK_DURATION_MINUTES)


class CreateFactRequest(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    definition: str = Field(min_length=1, max_length=240)
    value: str = Field(min_length=1, max_length=4000)
    fact_id: str | None = Field(default=None, max_length=64)
    extensions: dict[str, dict[str, Any]] = Field(default_factory=dict)


class UpdateFactRequest(BaseModel):
    update_mode: Literal["value_only", "semantic_definition"]
    value: str | None = Field(default=None, max_length=4000)
    definition: str | None = Field(default=None, max_length=240)
    label: str | None = Field(default=None, max_length=40)
    expected_version: int | None = None
