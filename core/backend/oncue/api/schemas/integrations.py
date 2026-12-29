"""Orchestration, cross-team rebalance, webhook, federation bridge, and calendar sync request schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from oncue.domain.models import MAX_TASK_DURATION_MINUTES, Rigidity


class PerspectivePayload(BaseModel):
    speaker_id: str | None = None
    addressee_id: str | None = None
    input_mode: Literal["self_composer", "im_dm", "pasted_dm_to_me", "pasted_dm_from_me", "group_chat"] = (
        "self_composer"
    )


class IngestRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=200000)
    mode: Literal["auto", "parse", "plan", "batch"] = "auto"
    perspective_meta: PerspectivePayload = Field(default_factory=PerspectivePayload)


class ResumeRunRequest(BaseModel):
    resume: dict[str, object] = Field(default_factory=dict)
    draft_hash: str | None = Field(default=None, max_length=128)


class InitiateRebalanceRequest(BaseModel):
    target_user_id: str
    team_b_scope_id: str
    team_b_title: str = Field(min_length=1, max_length=30)
    team_b_checklist: list[str] = Field(default_factory=list, max_length=3)
    team_b_start_at: datetime
    team_b_duration_minutes: int = Field(default=60, ge=1, le=MAX_TASK_DURATION_MINUTES)


class RebalanceDecideRequest(BaseModel):
    decision: Literal["defer", "handoff", "decline"]
    handoff_to_user_id: str | None = None
    reason: str | None = Field(default=None, max_length=400)


class RebalanceTeamARespondRequest(BaseModel):
    decision: Literal["approve", "reject"]
    reason: str | None = Field(default=None, max_length=400)


class CreateWebhookRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    events: list[str] = Field(default_factory=lambda: ["*"], max_length=50)
    scope_id: str | None = None


class UpdateWebhookRequest(BaseModel):
    active: bool | None = None
    events: list[str] | None = Field(default=None, max_length=50)


class CreateBridgeRequest(BaseModel):
    contract_title: str = Field(min_length=1, max_length=30)
    due_at: datetime | None = None
    deliverable: str | None = Field(default=None, max_length=500)
    peer_endpoint_url: str | None = Field(default=None, max_length=2048)


class ExternalSlotInput(BaseModel):
    external_event_id: str = Field(min_length=1, max_length=128)
    start_at: datetime
    end_at: datetime
    default_rigidity: Rigidity = Rigidity.HARD_LOCK


class SyncExternalBlocksRequest(BaseModel):
    source_calendar_id: str = Field(min_length=1, max_length=128)
    slots: list[ExternalSlotInput] = Field(default_factory=list, max_length=500)
