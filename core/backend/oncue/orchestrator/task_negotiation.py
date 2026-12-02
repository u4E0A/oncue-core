"""Single-shot structured LLM helper for parsing natural-language task negotiations."""

from __future__ import annotations

import json

from oncue.domain.models import ScopeMember, TaskCard
from oncue.domain.ports import LLMProvider
from oncue.domain.prompts import render_prompt_template
from oncue.orchestrator.schemas import TaskNegotiationParseOutput


async def parse_task_negotiation_message(
    *,
    llm: LLMProvider,
    prompt_template: str,
    task: TaskCard,
    scope_members: list[ScopeMember],
    calendar_ref: str,
    raw_message: str,
) -> TaskNegotiationParseOutput:
    """Parse free-form assignee counter-proposal text into structured fields via configured LLM."""
    task_snapshot = json.dumps(
        {
            "task_id": task.task_id,
            "title": task.title,
            "state": task.state.value,
            "due_at": task.due_at.isoformat() if task.due_at else None,
            "duration_minutes": task.duration_minutes,
            "time_mode": task.time_mode.value,
            "deliverable": task.deliverable,
            "checklist": task.checklist,
            "assignee_id": task.assignee_id,
        },
        ensure_ascii=False,
    )
    members_snapshot = json.dumps(
        [
            {
                "user_id": m.user_id,
                "display_name": m.display_name,
                "role": m.role,
                "status": m.status.value,
            }
            for m in scope_members
        ],
        ensure_ascii=False,
    )
    rendered = render_prompt_template(
        prompt_template,
        {
            "task_snapshot": task_snapshot,
            "calendar_ref": calendar_ref,
            "scope_members": members_snapshot,
            "raw_message": raw_message.strip(),
        },
    )
    messages = [
        {"role": "system", "content": rendered},
        {"role": "user", "content": raw_message.strip()},
    ]
    return await llm.generate_structured(
        role="negotiation",
        messages=messages,
        output_schema=TaskNegotiationParseOutput,
        temperature=0.0,
        timeout_seconds=35.0,
    )
