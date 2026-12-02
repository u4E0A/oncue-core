"""Single-shot LLM suggestion helpers for clickable negotiation and assignment chips."""

from __future__ import annotations

import json
from typing import Any

from oncue.domain.models import Scope, ScopeMember, TaskCard
from oncue.domain.ports import LLMProvider
from oncue.domain.prompts import render_prompt_template
from oncue.orchestrator.schemas import (
    AINegotiationSuggestionsOutput,
    AITaskSuggestionsOutput,
)


async def generate_ai_negotiation_suggestions(
    *,
    llm: LLMProvider,
    prompt_template: str,
    task: TaskCard,
    scope_members: list[ScopeMember],
    member_loads: dict[str, int],
    free_slots: list[dict[str, Any]],
    calendar_ref: str,
) -> AINegotiationSuggestionsOutput:
    """Generate 2-3 context-grounded clickable counter-proposal candidates via LLM."""
    rendered = render_prompt_template(
        prompt_template,
        {
            "task_snapshot": json.dumps(
                {
                    "task_id": task.task_id,
                    "title": task.title,
                    "due_at": task.due_at.isoformat() if task.due_at else None,
                    "duration_minutes": task.duration_minutes,
                    "deliverable": task.deliverable,
                    "checklist": task.checklist,
                },
                ensure_ascii=False,
            ),
            "calendar_ref": calendar_ref,
            "free_slots": json.dumps(free_slots, ensure_ascii=False),
            "scope_members": json.dumps(
                [
                    {
                        "user_id": m.user_id,
                        "display_name": m.display_name,
                        "active_tasks": member_loads.get(m.user_id, 0),
                    }
                    for m in scope_members
                ],
                ensure_ascii=False,
            ),
        },
    )
    return await llm.generate_structured(
        role="negotiation",
        messages=[
            {"role": "system", "content": rendered},
            {"role": "user", "content": f"Suggest 2-3 counter-proposal candidates for: {task.title}"},
        ],
        output_schema=AINegotiationSuggestionsOutput,
        temperature=0.2,
        timeout_seconds=35.0,
    )


async def generate_ai_task_suggestions(
    *,
    llm: LLMProvider,
    prompt_template: str,
    scope: Scope,
    scope_members: list[ScopeMember],
    member_loads: dict[str, int],
    free_slots: list[dict[str, Any]],
    recent_tasks: list[dict[str, Any]],
    calendar_ref: str,
    hint: str = "",
) -> AITaskSuggestionsOutput:
    """Generate 3-4 actionable task creation/follow-up suggestions via LLM."""
    rendered = render_prompt_template(
        prompt_template,
        {
            "scope_snapshot": json.dumps({"scope_id": scope.scope_id, "name": scope.name}, ensure_ascii=False),
            "calendar_ref": calendar_ref,
            "free_slots": json.dumps(free_slots, ensure_ascii=False),
            "scope_members": json.dumps(
                [
                    {
                        "user_id": m.user_id,
                        "display_name": m.display_name,
                        "active_tasks": member_loads.get(m.user_id, 0),
                    }
                    for m in scope_members
                ],
                ensure_ascii=False,
            ),
            "recent_tasks": json.dumps(recent_tasks, ensure_ascii=False),
            "hint": hint.strip() or "(none)",
        },
    )
    return await llm.generate_structured(
        role="planning",
        messages=[
            {"role": "system", "content": rendered},
            {"role": "user", "content": hint.strip() or f"Suggest next tasks for workspace: {scope.name}"},
        ],
        output_schema=AITaskSuggestionsOutput,
        temperature=0.2,
        timeout_seconds=35.0,
    )
