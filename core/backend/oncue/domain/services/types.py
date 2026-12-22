"""Shared TypedDict return contracts for structured domain service outputs."""

from __future__ import annotations

from typing import TypedDict

from oncue.domain.models import (
    CanonicalFact,
    RebalanceTransaction,
    Scope,
    TaskCard,
    TaskNegotiation,
)


class VisibleScopeEntry(TypedDict):
    scope: Scope
    effective_tier: str


class SessionSummaryDict(TypedDict):
    session_id: str
    created_at: str
    expires_at: str
    is_current: bool


class PromptVersionDict(TypedDict):
    version: int
    content: str
    is_active: bool
    change_note: str
    updated_by: str | None
    created_at: str | None


class PromptViewDict(TypedDict):
    prompt_key: str
    title: str
    description: str
    role: str
    variables: list[str]
    default_content: str
    active_content: str
    active_version: int
    is_override: bool
    updated_by: str | None
    updated_at: str | None
    versions: list[PromptVersionDict]


class ScheduleOverviewDict(TypedDict):
    scheduled_tasks: list[TaskCard]
    flex_tasks: list[TaskCard]
    rebalance_requests: list[RebalanceTransaction]


class InboxSnapshotDict(TypedDict):
    cancelled_notices: list[TaskCard]
    conflicts: list[TaskCard]
    pending_confirm: list[TaskCard]
    slot_requests: list[TaskCard]
    my_rebalances: list[RebalanceTransaction]
    team_a_approvals: list[RebalanceTransaction]
    task_negotiations: list[TaskNegotiation]


class SearchMemberHit(TypedDict):
    user_id: str
    username: str | None
    display_name: str
    scope_id: str


class SearchResultDict(TypedDict):
    tasks: list[TaskCard]
    facts: list[CanonicalFact]
    members: list[SearchMemberHit]
