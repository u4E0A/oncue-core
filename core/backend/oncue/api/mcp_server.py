"""Built-in Model Context Protocol (MCP) JSON-RPC 2.0 Server (HTTP + stdio)."""

from __future__ import annotations

import json
import sys
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Request

from oncue import __version__
from oncue.api.deps import AppContainer, enforce_ai_rate_limit, get_container, get_principal
from oncue.api.schemas import fact_to_dto, task_to_dto
from oncue.domain.models import PerspectiveMeta, Principal, TaskAction, TimeMode
from oncue.domain.rules.privacy import ensure_not_non_personal_bot

router = APIRouter(prefix="/api/v1")

MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "get_my_schedule",
        "description": "Get the authenticated user's sanitized cross-team personal schedule.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope_id": {"type": "string"},
                "include_flex": {"type": "boolean", "default": True},
            },
        },
    },
    {
        "name": "get_inbox",
        "description": "List pending confirmations, conflicts, cancellations, and rebalance cards.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "ingest_text",
        "description": "Run IngestGraph or PlannerGraph on raw text (requires live LLM configuration).",
        "inputSchema": {
            "type": "object",
            "required": ["scope_id", "text"],
            "properties": {
                "scope_id": {"type": "string"},
                "text": {"type": "string"},
                "mode": {"type": "string", "enum": ["auto", "parse", "plan", "batch"]},
            },
        },
    },
    {
        "name": "create_task_deterministic",
        "description": "Zero-LLM deterministic creation of a structured 4-element task card.",
        "inputSchema": {
            "type": "object",
            "required": ["scope_id", "title"],
            "properties": {
                "scope_id": {"type": "string"},
                "title": {"type": "string"},
                "assignee_id": {"type": "string"},
                "due_at": {"type": "string"},
                "checklist": {"type": "array", "items": {"type": "string"}},
                "depends_on": {"type": "array", "items": {"type": "string"}},
            },
        },
    },
    {
        "name": "check_member_radar",
        "description": "Get sanitized busy blocks (start_at, end_at, rigidity) and free slots.",
        "inputSchema": {
            "type": "object",
            "required": ["scope_id", "member_uid"],
            "properties": {
                "scope_id": {"type": "string"},
                "member_uid": {"type": "string"},
            },
        },
    },
    {
        "name": "preview_ripple",
        "description": "Zero-LLM downstream schedule ripple simulation.",
        "inputSchema": {
            "type": "object",
            "required": ["task_id", "proposed_due_at"],
            "properties": {
                "task_id": {"type": "string"},
                "proposed_due_at": {"type": "string"},
            },
        },
    },
    {
        "name": "perform_task_action",
        "description": "Execute one of the 12 deterministic FSM task actions.",
        "inputSchema": {
            "type": "object",
            "required": ["task_id", "action"],
            "properties": {
                "task_id": {"type": "string"},
                "action": {"type": "string"},
                "payload": {"type": "object"},
            },
        },
    },
    {
        "name": "query_facts",
        "description": "Query canonical facts visible in the given scope.",
        "inputSchema": {
            "type": "object",
            "required": ["scope_id"],
            "properties": {
                "scope_id": {"type": "string"},
                "query": {"type": "string"},
            },
        },
    },
]

MCP_RESOURCES: list[dict[str, str]] = [
    {"uri": "oncue://me/schedule", "name": "My Schedule", "mimeType": "application/json"},
    {"uri": "oncue://me/inbox", "name": "My Inbox", "mimeType": "application/json"},
    {
        "uri": "oncue://scopes/{scope_id}/facts",
        "name": "Scope Canonical Facts",
        "mimeType": "application/json",
    },
]


async def handle_mcp_request(
    container: AppContainer,
    principal: Principal,
    req: dict[str, Any],
    *,
    request: Request | None = None,
) -> dict[str, Any]:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    try:
        if method == "initialize":
            result: Any = {
                "protocolVersion": "2024-11-05",
                "serverInfo": {"name": "oncue-mcp", "version": __version__},
                "capabilities": {"tools": {}, "resources": {}},
            }
        elif method == "tools/list":
            result = {"tools": MCP_TOOLS}
        elif method == "resources/list":
            result = {"resources": MCP_RESOURCES}
        elif method == "resources/read":
            uri = str(params.get("uri", ""))
            if uri == "oncue://me/schedule":
                ensure_not_non_personal_bot(principal)
                data = container.schedule_service.get_my_schedule(principal)
                payload = {
                    "scheduled_tasks": [task_to_dto(t) for t in data["scheduled_tasks"]],
                    "flex_tasks": [task_to_dto(t) for t in data["flex_tasks"]],
                }
            elif uri == "oncue://me/inbox":
                ensure_not_non_personal_bot(principal)
                inbox = container.schedule_service.get_my_inbox(principal)
                payload = {
                    "cancelled_notices": [task_to_dto(t) for t in inbox["cancelled_notices"]],
                    "conflicts": [task_to_dto(t) for t in inbox["conflicts"]],
                    "pending_confirm": [task_to_dto(t) for t in inbox["pending_confirm"]],
                }
            elif uri.startswith("oncue://scopes/") and uri.endswith("/facts"):
                sid = uri[len("oncue://scopes/") : -len("/facts")]
                facts = container.fact_service.list_facts(principal, sid)
                payload = {"facts": [fact_to_dto(f) for f in facts]}
            else:
                raise ValueError(f"Unsupported MCP resource URI: {uri}")
            result = {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": json.dumps(payload, ensure_ascii=False),
                    }
                ]
            }
        elif method == "tools/call":
            tool_name = str(params.get("name", ""))
            args = params.get("arguments") or {}
            tool_out = await _call_tool(container, principal, tool_name, args, request=request)
            result = {"content": [{"type": "text", "text": json.dumps(tool_out, ensure_ascii=False)}]}
        else:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    except Exception as exc:
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32000, "message": str(exc)},
        }


async def _call_tool(
    container: AppContainer,
    principal: Principal,
    name: str,
    args: dict[str, Any],
    *,
    request: Request | None = None,
) -> dict[str, Any]:
    if name == "get_my_schedule":
        ensure_not_non_personal_bot(principal)
        res = container.schedule_service.get_my_schedule(
            principal,
            scope_id=args.get("scope_id"),
            include_flex=bool(args.get("include_flex", True)),
        )
        return {
            "scheduled_tasks": [task_to_dto(t) for t in res["scheduled_tasks"]],
            "flex_tasks": [task_to_dto(t) for t in res["flex_tasks"]],
        }
    if name == "get_inbox":
        ensure_not_non_personal_bot(principal)
        inbox = container.schedule_service.get_my_inbox(principal)
        return {
            "cancelled_notices": [task_to_dto(t) for t in inbox["cancelled_notices"]],
            "conflicts": [task_to_dto(t) for t in inbox["conflicts"]],
            "pending_confirm": [task_to_dto(t) for t in inbox["pending_confirm"]],
        }
    if name == "ingest_text":
        assert container.graph_runner is not None
        enforce_ai_rate_limit(container, request, principal)
        rec = await container.graph_runner.start_ingest(
            principal,
            str(args["scope_id"]),
            raw_text=str(args["text"]),
            mode=args.get("mode", "auto"),
            perspective=PerspectiveMeta(principal.user_id or "UNASSIGNED", None, "self_composer"),
        )
        return {"run_id": rec.run_id, "status": rec.status, "interrupt": rec.interrupt_payload}
    if name == "create_task_deterministic":
        due = datetime.fromisoformat(args["due_at"]) if args.get("due_at") else None
        task, events = container.task_service.create_task(
            principal,
            str(args["scope_id"]),
            title=str(args["title"]),
            assignee_id=args.get("assignee_id"),
            due_at=due,
            time_mode=TimeMode.EXACT if due else TimeMode.TBD,
            checklist=list(args.get("checklist", [])),
            depends_on=list(args.get("depends_on", [])),
        )
        await container.event_bus.publish(events)
        return {"task": task_to_dto(task)}
    if name == "check_member_radar":
        snap = container.schedule_service.get_member_radar(principal, str(args["scope_id"]), str(args["member_uid"]))
        return {
            "user_id": snap.user_id,
            "active_task_count": snap.active_task_count,
            "blocks": [
                {
                    "start_at": b.start_at.isoformat(),
                    "end_at": b.end_at.isoformat(),
                    "rigidity": b.rigidity.value,
                }
                for b in snap.blocks
            ],
            "suggested_slots": [
                {"start_at": s.start_at.isoformat(), "end_at": s.end_at.isoformat()} for s in snap.suggested_slots
            ],
        }
    if name == "preview_ripple":
        impact = container.task_service.preview_ripple(
            principal,
            str(args["task_id"]),
            proposed_due_at=datetime.fromisoformat(str(args["proposed_due_at"])),
        )
        return {
            "has_hard_conflict": impact.has_hard_conflict,
            "causes_cascade": impact.causes_cascade,
            "downstream_count": len(impact.downstream_impacts),
        }
    if name == "perform_task_action":
        task, events, extra = container.task_service.perform_action(
            principal,
            str(args["task_id"]),
            TaskAction(str(args["action"])),
            dict(args.get("payload", {})),
        )
        await container.event_bus.publish(events)
        return {"task": task_to_dto(task), "meta": extra}
    if name == "query_facts":
        facts = container.fact_service.list_facts(principal, str(args["scope_id"]))
        q = str(args.get("query", "")).strip().lower()
        if q:
            facts = [f for f in facts if q in f.label.lower() or q in f.definition.lower() or q in f.value.lower()]
        return {"facts": [fact_to_dto(f) for f in facts]}
    raise ValueError(f"Unknown MCP tool: {name}")


@router.post("/mcp")
async def mcp_http_endpoint(
    request: Request,
    principal: Principal = Depends(get_principal),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    body = await request.json()
    return await handle_mcp_request(container, principal, body, request=request)


async def run_mcp_stdio(pat_token: str | None = None) -> None:
    container = AppContainer.build()
    await container.startup()
    try:
        principal = container.auth_service.authenticate_bearer_or_session(pat_token)
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            req = json.loads(raw)
            resp = await handle_mcp_request(container, principal, req)
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    finally:
        await container.shutdown()
