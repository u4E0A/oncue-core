# REST API, SSE, Webhooks & MCP Integration Guide

OnCue exposes a headless, OpenAPI 3.1 contract under `/api/v1/*`. Every transport path routes through the same `Principal` authorization model and deterministic domain services.

- Interactive Swagger UI: `GET /api/v1/docs`
- OpenAPI 3.1 JSON Schema: `GET /api/v1/openapi.json`
- Event Payload Schemas: `GET /api/v1/schemas/events.json`
- System Capabilities & Health: `GET /api/v1/capabilities`, `GET /healthz`, `GET /readyz`

---

## 1. Authentication & Token Scoping (`Principal`)

Pass credentials via HTTP-only `oncue_session` cookie or `Authorization: Bearer <token>`:

| Token Prefix | Principal Type | Intended Use | Access Rules |
| ------------ | -------------- | ------------ | ------------ |
| Session token | `user` | Web SPA / Desktop clients | Full user scopes including `personal/{user_id}` |
| `oc_pat_*` | `pat` | CLI, scripts, IDE MCP (`oncue mcp`) | Inherits user scopes & selected permissions |
| `oc_bot_*` | `bot` | CI bots & team channel integrations | Scoped via `allowed_scope_ids`; **strictly banned from `personal/*`** |
| `oc_brg_*` | `bridge` | External `FEDERATED` contract partners | Single linked contract card only |

---

## 2. HTTP Concurrency, Idempotency & Error Contract

- **Optimistic Concurrency (`ETag` / `If-Match`)**: Resource responses return `ETag: "v{version}"`. Send `If-Match: "v3"` (or `"expected_version": 3` in JSON) on `PATCH /tasks/{id}`, `POST /tasks/{id}/actions`, and `PATCH /facts/{id}`. Version mismatches deterministically return `409 VERSION_CONFLICT`.
- **Idempotency (`Idempotency-Key`)**: Include an ASCII `Idempotency-Key` header on `POST`, `PATCH`, or `DELETE` calls under `/api/v1/*`. Retrying with the same key and body replays the original response with `Idempotent-Replayed: true`; reusing the key with a different payload returns `409 IDEMPOTENCY_CONFLICT`.
- **RFC 7807 Problem Details (`application/problem+json`)**:

```json
{
  "type": "https://oncue.dev/errors/HARD_LOCK_CONFLICT",
  "title": "Target time slot conflicts with a hard-locked schedule block",
  "status": 409,
  "code": "HARD_LOCK_CONFLICT",
  "detail": "...",
  "instance": "/api/v1/scopes/default/tasks",
  "request_id": "req_1970...",
  "meta": {}
}
```

Common machine codes: `VALIDATION_ERROR` (`422`), `UNAUTHORIZED` (`401`), `FORBIDDEN_SCOPE` (`403`), `NOT_FOUND` (`404`), `VERSION_CONFLICT` (`409`), `INVALID_STATE_TRANSITION` (`409`), `HARD_LOCK_CONFLICT` (`409`), `CYCLE_DETECTED` (`422`), `LLM_NOT_CONFIGURED` (`503`), `LLM_UPSTREAM_ERROR` (`502`).

---

## 3. Core REST Walkthrough

### Register / Login & Obtain a Token

```bash
curl -s -X POST http://127.0.0.1:8000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email": "alice", "password": "your-password"}'
```

Or mint a Personal Access Token (`oc_pat_*`) inside authenticated calls:

```bash
curl -s -X POST http://127.0.0.1:8000/api/v1/tokens \
  -H "Authorization: Bearer <session_token>" \
  -H "Content-Type: application/json" \
  -d '{
    "token_type": "pat",
    "name": "ci-automation",
    "permissions": ["schedule:read", "tasks:read", "tasks:write", "facts:read"]
  }'
```

### Deterministic Task Creation & FSM Actions

Supported `action` values on `POST /api/v1/tasks/{task_id}/actions`:
`accept`, `decline`, `request_reschedule`, `complete`, `undo_complete`, `handoff`, `complete_and_relay`, `toggle_rigidity`, `cancel`, `ack_cancel`, `fill_slot`, `request_slot_fill`.

### Workspace Governance, Member Roles & Task Bargaining

- `PATCH /api/v1/scopes/{scope_id}`: Update workspace settings including `governance_mode` (`FLAT` | `HIERARCHICAL`), `allow_subordinate_direct_decline`, `allow_member_assign_others`, and `allow_subordinate_cancel_superior_task` (`OWNER` / `ADMIN` only).
- `PATCH /api/v1/scopes/{scope_id}/members/{member_user_id}/role`: Change member role between `OWNER`, `ADMIN`, and `MEMBER` (guards sole remaining `OWNER` and blocks `ADMIN` from modifying `OWNER` accounts).
- `POST /api/v1/tasks/{task_id}/negotiations/parse`: Parse natural-language assignee counter-proposal text via the configured LLM (`task_negotiation_parse` prompt) + run deterministic ripple impact calculation without persisting yet (`503 LLM_NOT_CONFIGURED` if unconfigured).
- `GET /api/v1/tasks/{task_id}/negotiations/suggestions`: Layer 1 instant deterministic negotiation candidates (free-slot reschedules, deliverable deferral, lowest-load peer reassignment) and quick decline reasons (`0` LLM tokens).
- `POST /api/v1/tasks/{task_id}/negotiations/suggestions/ai`: Optional Layer 2 context-aware AI negotiation candidates (`task_negotiation_suggest` prompt, `503 LLM_NOT_CONFIGURED` if unconfigured).
- `GET /api/v1/scopes/{scope_id}/suggestions`: Layer 1 workspace task assignment suggestions, member active workloads, and selected assignee's next free radar slots (`0` LLM tokens).
- `POST /api/v1/scopes/{scope_id}/suggestions/ai`: Optional Layer 2 AI-generated task assignment suggestions (`task_assign_suggest` prompt, `503 LLM_NOT_CONFIGURED` if unconfigured).
- `POST /api/v1/tasks/{task_id}/negotiations`: Submit reviewed counter-proposal to the task creator / leader (works with either `"llm"` parsed output or `"manual"` structured payload).
- `GET /api/v1/tasks/{task_id}/negotiations`: Retrieve the task's structured negotiation & decline history.
- `POST /api/v1/tasks/{task_id}/negotiations/{negotiation_id}/resolve`: Resolve an `OPEN` negotiation or `direct_decline` record (`decision`: `accept` | `counter` | `reject` | `reassign` | `release_unassigned` | `cancel_task`).

### Task Card Binary Attachments (`local` / `boto3` S3 / MinIO)

- `GET /api/v1/tasks/{task_id}/attachments`: List persistent attachments linked to the `TaskCard` (`items`: `attachment_id`, `filename`, `content_type`, `size_bytes`, `sha256`, `storage_backend`, `download_url`, `created_at`).
- `POST /api/v1/tasks/{task_id}/attachments`: Multipart `file` upload (`tasks:write`). Rejects empty payloads (`422`), payloads exceeding `ONCUE_ATTACHMENT_MAX_BYTES` (`413 ATTACHMENT_TOO_LARGE`), and exceeding `ONCUE_ATTACHMENT_MAX_PER_TASK` (`422`).
- `GET /api/v1/attachments/{attachment_id}/download?inline=false`: Streams or presign-redirects (`302` when `ONCUE_S3_PRESIGN_DOWNLOAD=true`) the payload. Always sets `X-Content-Type-Options: nosniff`, `ETag`, and RFC 5987 UTF-8 `Content-Disposition`; even with `?inline=true`, only safe raster images (`png`/`jpeg`/`webp`/`gif`) render inline while `.svg`/`.html`/other types force `attachment`.
- `DELETE /api/v1/attachments/{attachment_id}`: Permitted for uploader, task creator/assignee, or workspace `OWNER`/`ADMIN`; deletes both metadata and stored blob and writes an audit entry.

```bash
# Mark READY task complete (starts 5s Undo Grace Window on downstream unlock)
curl -X POST http://127.0.0.1:8000/api/v1/tasks/t_123/actions \
  -H "Authorization: Bearer oc_pat_..." \
  -H "If-Match: \"v1\"" \
  -H "Content-Type: application/json" \
  -d '{"action": "complete"}'

# Undo within 5 seconds (cancels undelivered unlock notifications)
curl -X POST http://127.0.0.1:8000/api/v1/tasks/t_123/actions \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"action": "undo_complete"}'
```

### Sanitized Radar & Ripple Preview

```bash
# Check member availability without exposing task titles or other teams
curl "http://127.0.0.1:8000/api/v1/scopes/default/members/u_bob/radar?duration_minutes=60" \
  -H "Authorization: Bearer oc_pat_..."

# Dry-run rescheduling impact before mutating task state
curl -X POST http://127.0.0.1:8000/api/v1/tasks/t_123/ripple-preview \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"proposed_due_at": "2026-12-04T14:00:00+08:00", "proposed_duration_minutes": 90}'
```

### AI Orchestration (`IngestGraph` / `PlannerGraph`)

```bash
# Start extraction or goal planning (returns WAITING_HUMAN + interrupt_payload)
curl -X POST http://127.0.0.1:8000/api/v1/scopes/default/ingest \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "raw_text": "让阿杰明天下班前把样片发我",
    "mode": "parse",
    "perspective_meta": {"input_mode": "self_composer"}
  }'

# Commit human-reviewed drafts
curl -X POST http://127.0.0.1:8000/api/v1/runs/<run_id>/resume \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"resume": {"approved_tasks": [...]}}'
```

*(Notes: Without a live LLM configured, `POST /scopes/{scope_id}/ingest` deterministically returns `503 LLM_NOT_CONFIGURED`. In `mode="auto"`, `IngestGraph` classifies user intent language-agnostically via `detected_intent` (`extract` vs `plan`), runs a bounded 1-round `tool_requests` archive lookup loop when needed, and hands off seamlessly to `PlannerGraph` on isolated `{run_id}:planner` checkpoints. Title payloads on REST task/bridge/rebalance creation allow up to `30` characters to accommodate Latin/multilingual titles within the `30`-visual-unit invariant.)*

### Instance Admin Prompt Versioning (`/api/v1/admin/prompts/*`)

Authenticated instance administrators (after `POST /api/v1/admin/auth/step-up` with `X-Admin-Token` or HttpOnly cookie) can inspect, override, and roll back live LangGraph system prompt templates (`ingest_extract`, `ingest_archive_plan`, `planner_generate`, `planner_fix`, `negotiation_options`) with instant hot-reload:

```bash
# List all prompt keys with active version, declared {{variables}}, and history
curl http://127.0.0.1:8000/api/v1/admin/prompts \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>"

# Save a new active prompt version (changes apply immediately to subsequent graph runs)
curl -X PUT http://127.0.0.1:8000/api/v1/admin/prompts/ingest_extract \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"content": "{{calendar_ref}}\n...", "change_note": "Add team jargon"}'

# Roll back to a specific saved version (or {"version": 0} to reset to built-in defaults)
curl -X POST http://127.0.0.1:8000/api/v1/admin/prompts/ingest_extract/rollback \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"version": 0}'
```

### Site Settings, Broadcasts, Model Discovery & SQLite Backup (`/api/v1/admin/*`, `/api/v1/me/notifications*`)

`GET /api/v1/capabilities` exposes public instance branding (`site`: `site_name`, `site_subtitle`, `public_base_url`, `announcement_banner`, `footer_text`, `icp_number`, `icp_url`, `default_timezone`), `quota_enforcement_enabled` (`false` by default; commercial billing/tiers attach via `oncue.extensions.commercial`), and `commercial` extension status (`edition`, `billing_enabled`, `extensions`). Instance admins can update site fields via `PATCH /api/v1/admin/settings` (optionally passing `"notify_users_on_banner": true`), push standalone persistent notices via `POST /api/v1/admin/notifications/broadcast`, discover provider models via `POST /api/v1/admin/settings/llm-models` (or `POST /api/v1/me/llm-config/models` when BYOK is allowed), and download a live WAL-safe SQLite snapshot:

```bash
curl -OJ http://127.0.0.1:8000/api/v1/admin/backup \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>"
```

Users manage their persistent Notification Center feed (`schedule`, `platform`, `security`) via:
- `GET /api/v1/me/notifications?category=...&unread_only=...`
- `POST /api/v1/me/notifications/{notif_id}/read`
- `POST /api/v1/me/notifications/read-all`

### Canonical Facts (`value_only` vs `semantic_definition`)

```bash
# Value update: zero-LLM automatic propagation (increments version)
curl -X PATCH http://127.0.0.1:8000/api/v1/facts/fact_venue \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"update_mode": "value_only", "value": "Hall 3F Main Stage"}'

# Semantic definition change: increments semantic_version & flags referencing tasks
curl -X PATCH http://127.0.0.1:8000/api/v1/facts/fact_venue \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"update_mode": "semantic_definition", "definition": "Side entrance loading dock address"}'
```

---

## 4. Real-Time SSE Streaming

Subscribe to personal or workspace event streams with seamless reconnect replay using `Last-Event-ID` or `?after_event_id=`:

- Personal stream: `GET /api/v1/me/events`
- Scope stream: `GET /api/v1/scopes/{scope_id}/events`

Each SSE frame provides `id: <event_id>`, `event: <event_type>`, and JSON payload `{event_id, event_uid, event_type, schema_version, occurred_at, scope_id, actor_id, payload}` with 15-second keepalive `: ping` comments. Broadcast meta-events (`instance.settings_updated`, `notification.created` with `target_user_ids=("*",)`) synchronize all connected tabs without periodic polling.

---

## 5. Outbound Webhooks & Signature Verification

Register subscriptions via `POST /api/v1/webhooks` (`{url, events, scope_id}`); the plaintext HMAC secret is returned once at creation. Inspect deliveries via `GET /api/v1/webhooks/{id}/deliveries` and replay failed attempts via `POST /api/v1/webhooks/{id}/deliveries/{delivery_id}/replay`.

Every delivery (`core/backend/oncue/infra/worker.py`) sends:
- `X-OnCue-Event-Id`: Unique event UID
- `X-OnCue-Event-Type`: Event type string
- `X-OnCue-Timestamp`: UNIX epoch seconds string
- `X-OnCue-Signature-256`: `sha256=<hex>` computed over `f"{timestamp}.".encode() + raw_body`

Reference verification snippet in Python:

```python
import hashlib
import hmac
import time


def verify_oncue_webhook(
    secret: str,
    timestamp_hdr: str,
    signature_hdr: str,
    raw_body: bytes,
    *,
    max_skew_seconds: int = 300,
) -> bool:
    try:
        ts_val = int(timestamp_hdr)
    except ValueError:
        return False
    if abs(int(time.time()) - ts_val) > max_skew_seconds:
        return False
    expected = (
        "sha256="
        + hmac.new(
            secret.encode("utf-8"),
            f"{timestamp_hdr}.".encode("utf-8") + raw_body,
            hashlib.sha256,
        ).hexdigest()
    )
    return hmac.compare_digest(expected, signature_hdr)
```

External `FEDERATED` partners post inbound updates to `POST /api/v1/bridges/{bridge_id}/inbound` using `Authorization: Bearer oc_brg_...` alongside the same `X-OnCue-Timestamp` and `X-OnCue-Signature-256` headers (enforcing the ±300s replay window).

---

## 6. Built-In MCP Server (Tools & Resources)

OnCue ships an MCP JSON-RPC 2.0 server (`oncue-mcp`) over both **stdio** (`oncue mcp --token oc_pat_...` or `ONCUE_TOKEN=...`) and **HTTP** (`POST /api/v1/mcp`).

### Exposed Tools (8)

| Tool Name | Required Args | Description |
| --------- | ------------- | ----------- |
| `get_my_schedule` | — | Fetch authenticated user's cross-team personal schedule (`scope_id`, `include_flex`) |
| `get_inbox` | — | List cancelled notices, conflicts, pending confirmations & rebalance cards |
| `ingest_text` | `scope_id`, `text` | Run `IngestGraph` or `PlannerGraph` (`mode`: `auto` / `parse` / `plan` / `batch`) |
| `create_task_deterministic` | `scope_id`, `title` | Zero-LLM deterministic 4-element task creation |
| `check_member_radar` | `scope_id`, `member_uid` | Return sanitized availability blocks & free slots |
| `preview_ripple` | `task_id`, `proposed_due_at` | Zero-LLM downstream cascade conflict check |
| `perform_task_action` | `task_id`, `action` | Execute any of the 11 deterministic FSM actions |
| `query_facts` | `scope_id` | Search visible `CanonicalFact` records |

### Exposed Resources (3)

- `oncue://me/schedule` (`application/json`)
- `oncue://me/inbox` (`application/json`)
- `oncue://scopes/{scope_id}/facts` (`application/json`)
