# REST API, SSE, Webhooks & MCP Integration Guide

OnCue exposes an OpenAPI 3.1 HTTP API under `/api/v1/*`. Every transport path passes through the same `Principal` authorization checks and domain services.

- Interactive Swagger UI: `GET /api/v1/docs`
- OpenAPI 3.1 JSON Schema: `GET /api/v1/openapi.json`
- Event Payload Schemas: `GET /api/v1/schemas/events.json`
- System Capabilities & Health: `GET /api/v1/capabilities`, `GET /healthz`, `GET /readyz`

---

## 1. Authentication & Token Scoping (`Principal`)

Pass credentials via HttpOnly `oncue_session` cookie or `Authorization: Bearer <token>`:

| Token Prefix | Principal Type | Intended Use | Access Rules |
| ------------ | -------------- | ------------ | ------------ |
| Session token | `user` | Web SPA / Native clients | Full user workspaces including `personal/{user_id}` |
| `oc_pat_*` | `pat` | CLI, scripts, IDE MCP (`oncue mcp`) | Inherits user workspaces & selected permissions |
| `oc_bot_*` | `bot` | CI bots & team integrations (`personal` / `workspace` / `organization`) | Intersected with active workspace grants; workspace/org Bots blocked from `/me/*`, `personal/*`, and creator BYOK keys; Bots cannot self-approve `resume` |
| `oc_brg_*` | `bridge` | External `FEDERATED` contract partners | Single linked contract card only |

---

## 2. HTTP Concurrency, Idempotency & Error Contract

- **Optimistic Concurrency (`ETag` / `If-Match`)**: Resource responses include `ETag: "v{version}"`. Send `If-Match: "v3"` (or `"expected_version": 3`) on `PATCH /tasks/{id}`, `POST /tasks/{id}/actions`, and `PATCH /facts/{id}`. Stale versions return `409 VERSION_CONFLICT`.
- **Idempotency (`Idempotency-Key`)**: Send an ASCII `Idempotency-Key` header on `POST`, `PATCH`, or `DELETE` calls under `/api/v1/*`. Reusing the key with an identical payload replays the original response with `Idempotent-Replayed: true`; reusing the key with a different payload returns `409 IDEMPOTENCY_CONFLICT`.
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

Common error codes: `VALIDATION_ERROR` (`422`), `UNAUTHORIZED` (`401`), `FORBIDDEN_SCOPE` (`403`), `USER_BYOK_DISABLED` (`403`), `BOT_SELF_APPROVAL_DENIED` (`403`), `NOT_FOUND` (`404`), `VERSION_CONFLICT` (`409`), `INVALID_STATE_TRANSITION` (`409`), `HARD_LOCK_CONFLICT` (`409`), `IDEMPOTENCY_CONFLICT` (`409`), `PLAN_LIMIT_EXCEEDED` (`403`/`413`), `ATTACHMENT_TOO_LARGE` (`413`), `INPUT_TOO_LARGE` (`413`), `PARSER_FILE_TOO_LARGE` (`413`), `REQUEST_TOO_LARGE` (`413`), `BRIDGE_SIGNATURE_INVALID` (`401`), `CYCLE_DETECTED` (`422`), `RATE_LIMITED` (`429`, includes `Retry-After` header), `AI_QUOTA_EXCEEDED` (`429`), `LLM_NOT_CONFIGURED` (`503`), `COORDINATION_UNAVAILABLE` (`503`), `LLM_UPSTREAM_ERROR` (`502`).

Inspect active server limits (including `max_ingest_chars`, `max_plan_chars`, `max_ingest_chunks`, `max_parser_upload_bytes`, `max_json_body_bytes`, `max_attachment_bytes`, and `max_attachments_per_task`) at any time via `GET /api/v1/capabilities`.

### Locale Negotiation

Pass standard RFC 9110 `Accept-Language` headers (including `q=` weights) on `/api/v1/*` requests. Responses emit `Content-Language` and `Vary: Accept-Language`. Backend resolution follows: `Accept-Language` -> authenticated `user_preferences.locale` -> `instance_settings.default_locale` -> `ONCUE_DEFAULT_LOCALE` -> `en`.

Account locale preferences can be supplied during registration (`POST /api/v1/auth/register` -> `locale`) or updated via `PATCH /api/v1/me/preferences`.

---

## 3. Core REST Walkthrough

### Login, Targeted Invites, Organizations & Personal Access Tokens

`POST /api/v1/auth/login` accepts only `username_or_email` and `password` (the legacy `invite_code` field was removed in v0.4.0). `invite_code` remains on `POST /api/v1/auth/register` strictly for `invite_only` admission and atomic account binding (`bound_user_id`, returning `invite_bound: true`)—it never auto-joins workspaces or auto-claims `SHADOW` seats/tasks. Joining a workspace and claiming historical tasks always require explicit confirmation via `POST /api/v1/invites/{code}/accept` or `POST /api/v1/me/invites/{invite_id}/accept` after signing in (bound invites reject other users with `403 INVITE_BOUND_OTHER` / `404`). Outside-organization discovery and adds respect persisted `search_visibility` (default `exact_username`) and `direct_add_policy` (default `confirm_always`) preferences.

- **Bound link, targeted & org invites**: `GET /api/v1/me/invites` (returns pending targeted invites and link invites bound to the signed-in account via `bound_user_id`, including `invite_kind` and `shadow_task_count`, without exposing raw `invite_code`), `POST /api/v1/me/invites/{invite_id}/accept|decline`, `POST /api/v1/me/org-invites/{invite_id}/accept|decline`, `GET /api/v1/scopes/{scope_id}/invites`, `DELETE /api/v1/scopes/{scope_id}/invites/{invite_id}`.
- **AI quota billing source**: Usable personal BYOK keys (`allow_user_byok=true`, non-empty `base_url`, `model`, and stored API key) exempt the call from commercial daily AI quota in both personal and organization workspaces. Instance-managed LLM calls charge the workspace resource owner (`user` or `organization`) with idempotent refund on `LLM_UPSTREAM_ERROR`. Workspace and organization Bots never use creator BYOK keys; Personal Bots use owner BYOK only inside `personal/{user_id}`.
- **Organizations**: `/api/v1/organizations` (create, list, rename, transfer ownership, archive), `/members`, `/invites`, `/scopes` (create, `join-explicit`, member assignment), `/scope-transfers` (adopt/detach/approve/reject/cancel; regular members can list and cancel only their own pending adopt requests), `/usage`, and `/audit-logs`. High-risk operations require single-shot `current_password`.
- **Bot grants, usage & persistent runs**: `GET /api/v1/scopes/{scope_id}/bot-grants`, `POST /api/v1/tokens/{token_id}/grants`, `PATCH|DELETE /api/v1/tokens/{token_id}/grants/{grant_id}`, `GET /api/v1/tokens/{token_id}/audit-logs`, `GET /api/v1/me/usage` (includes `free_organizations` alongside `owned_organizations`), `GET /api/v1/runs`, and `POST /api/v1/attachments/{attachment_id}/transfer`.

```bash
curl -s -X POST http://127.0.0.1:8000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email": "alice", "password": "your-password"}'
```

Create a Personal Access Token (`oc_pat_*`):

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

### Task Actions (`12` Deterministic FSM Actions)

Supported `action` values on `POST /api/v1/tasks/{task_id}/actions`:
`accept`, `decline`, `request_reschedule`, `complete`, `undo_complete`, `handoff`, `complete_and_relay`, `toggle_rigidity`, `cancel`, `ack_cancel`, `fill_slot`, `request_slot_fill`.

```bash
# Mark READY task complete (starts 5s Undo Grace Window on downstream unlock)
curl -X POST http://127.0.0.1:8000/api/v1/tasks/t_123/actions \
  -H "Authorization: Bearer oc_pat_..." \
  -H "If-Match: \"v1\"" \
  -H "Content-Type: application/json" \
  -d '{"action": "complete"}'

# Undo within 5 seconds
curl -X POST http://127.0.0.1:8000/api/v1/tasks/t_123/actions \
  -H "Authorization: Bearer oc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"action": "undo_complete"}'
```

### Password Recovery

- `POST /api/v1/auth/forgot-password`: Sends a single-use expiring password-reset link when SMTP and `public_base_url` are configured (rate-limited via `ONCUE_EMAIL_RATE_LIMIT_PER_MIN`).
- `POST /api/v1/auth/reset-password`: Consumes the reset token, updates the password, and revokes active sessions (rate-limited via `ONCUE_AUTH_RATE_LIMIT_PER_MIN`).

### Workspace Governance, Member Management & Task Negotiation

- `PATCH /api/v1/scopes/{scope_id}`: Update workspace settings including `governance_mode` (`FLAT` | `HIERARCHICAL`), `allow_subordinate_direct_decline`, `allow_member_assign_others`, and `allow_subordinate_cancel_superior_task` (`OWNER` / `ADMIN` only).
- `POST /api/v1/scopes/{scope_id}/members/add-user`: Add a registered account to a workspace. Outside-organization workspaces follow the target user's `direct_add_policy` (returning `outcome: "pending"` targeted invites by default under `confirm_always`), whereas organization-managed workspaces let org admins or workspace managers assign organization members directly.
- `PATCH /api/v1/scopes/{scope_id}/members/{member_user_id}/role`: Change member role (`OWNER`, `ADMIN`, `MEMBER`).
- `DELETE /api/v1/scopes/{scope_id}/members/{member_user_id}`: Remove a member or leave a non-personal workspace (blocks `personal/*` and sole `OWNER` removal while unassigning active tasks).
- `POST /api/v1/tasks/{task_id}/negotiations/parse`: Parse natural-language assignee negotiation text via LLM (`task_negotiation_parse` prompt) + deterministic ripple impact check without persisting (`503 LLM_NOT_CONFIGURED` if unconfigured).
- `GET /api/v1/tasks/{task_id}/negotiations/suggestions`: Layer 1 instant deterministic negotiation candidates and quick decline reasons (`0` LLM calls).
- `POST /api/v1/tasks/{task_id}/negotiations/suggestions/ai`: Optional Layer 2 AI negotiation candidates (`task_negotiation_suggest`).
- `GET /api/v1/scopes/{scope_id}/suggestions`: Layer 1 workspace task assignment suggestions, workloads, and next free radar slots (`0` LLM calls).
- `POST /api/v1/scopes/{scope_id}/suggestions/ai`: Optional Layer 2 AI assignment suggestions (`task_assign_suggest`).
- `POST /api/v1/tasks/{task_id}/negotiations`: Submit a reviewed negotiation proposal (`"llm"` parsed or `"manual"`).
- `GET /api/v1/tasks/{task_id}/negotiations`: List task negotiation and decline history.
- `POST /api/v1/tasks/{task_id}/negotiations/{negotiation_id}/resolve`: Resolve an open negotiation or direct decline (`decision`: `accept` | `counter` | `reject` | `reassign` | `release_unassigned` | `cancel_task`).

### Task Card Binary Attachments (`local` / `boto3` S3 / RustFS)

- `GET /api/v1/tasks/{task_id}/attachments`: List attachments (`attachment_id`, `filename`, `content_type`, `size_bytes`, `sha256`, `storage_backend`, `uploader_id`, `resource_owner_type`, `resource_owner_id`, `download_url`, `created_at`).
- `POST /api/v1/tasks/{task_id}/attachments`: Multipart `file` upload (`tasks:write`). Rejects empty payloads (`422`), payloads exceeding `ONCUE_ATTACHMENT_MAX_BYTES` (`413 ATTACHMENT_TOO_LARGE`), and tasks exceeding `ONCUE_ATTACHMENT_MAX_PER_TASK` (`422`).
- `GET /api/v1/attachments/{attachment_id}/download?inline=false`: Streams or presign-redirects (`302` when `ONCUE_S3_PRESIGN_DOWNLOAD=true`) the attachment. Sets `X-Content-Type-Options: nosniff`, `ETag`, and RFC 5987 `Content-Disposition`; `?inline=true` permits inline rendering only for safe raster images (`png`, `jpeg`, `webp`, `gif`).
- `POST /api/v1/attachments/{attachment_id}/transfer`: Transfer an attachment's paying resource owner (`to_owner_type`, `to_owner_id`, `reason`) while preserving `uploader_id` and recording transfer audit history.
- `DELETE /api/v1/attachments/{attachment_id}`: Deletes metadata and blob (uploader, task creator/assignee, or workspace `OWNER`/`ADMIN`).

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
  -d '{"resume": {"approved_tasks": [...]}, "draft_hash": "<draft_hash_from_run>"}'
```

- Without an LLM configured, `POST /scopes/{scope_id}/ingest` returns `503 LLM_NOT_CONFIGURED`.
- `DELETE /api/v1/runs/{run_id}` cancels an in-flight orchestration run and refunds daily AI quota units for uncompleted chunks.
- In `mode="auto"`, `IngestGraph` classifies `detected_intent` (`extract` vs `plan`), runs a bounded archive lookup round when needed, and hands off to `PlannerGraph` on `{run_id}:planner` checkpoints.
- Direct REST task/bridge/rebalance payloads accept up to `60` characters at the schema layer while the domain layer enforces the `30` Unicode visual-unit title cap (`15` fullwidth CJK or `30` ASCII/Latin characters).

### Calendar Feeds & External Block Sync

- `GET /api/v1/me/calendar.ics?privacy=full|busy`: Returns an RFC 5545 `.ics` calendar feed including `DTSTAMP`, checklist/deliverable descriptions, and `VALARM` reminders (private titles are redacted under `privacy=busy`).
- `POST /api/v1/me/external-blocks/sync`: Imports external busy blocks into a user's availability radar.

### Instance Admin Prompt Versioning (`/api/v1/admin/prompts/*`)

Step-up authenticated instance admins (`POST /api/v1/admin/auth/step-up`) can inspect, override, and roll back all **8** system prompt templates (`ingest_extract`, `ingest_archive_plan`, `planner_generate`, `planner_fix`, `negotiation_options`, `task_negotiation_parse`, `task_negotiation_suggest`, `task_assign_suggest`):

```bash
# List all prompt keys with active version, declared {{variables}}, and history
curl http://127.0.0.1:8000/api/v1/admin/prompts \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>"

# Save a new active prompt version (takes effect immediately)
curl -X PUT http://127.0.0.1:8000/api/v1/admin/prompts/ingest_extract \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"content": "{{calendar_ref}}\n...", "change_note": "Add team jargon"}'

# Roll back to a saved version ({"version": 0} resets to built-in default)
curl -X POST http://127.0.0.1:8000/api/v1/admin/prompts/ingest_extract/rollback \
  -H "Authorization: Bearer <session_token>" \
  -H "X-Admin-Token: <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"version": 0}'
```

### Capabilities, Admin Operations & Persistent Notifications

- `GET /api/v1/capabilities`: Exposes `site` branding (`site_name`, `site_subtitle`, `public_base_url`, `announcement_banner`, `footer_text`, `icp_number`, `icp_url`, `default_timezone`, `default_locale`), `i18n` (`default_locale`, `supported_locales`), `coordination_mode`, `storage_backend`, `blob_backend`, `max_attachment_bytes`, `max_attachments_per_task`, `limits`, `llm_configured` / `llm_source` / `llm_roles`, `features` (including `organizations`), `plugins`, `quota_enforcement_enabled`, and `commercial` extension state (`edition`, `billing_enabled`, `subscription_management`, `checkout_enabled`, `quota_enforcement_enabled`, `extensions`).
- `GET /api/v1/admin/users?q=&status=&limit=&offset=` & `GET /api/v1/admin/audit-logs?action=&q=&limit=&offset=`: Paginated and searchable admin tables returning `{items, total, limit, offset}`.
- `PATCH /api/v1/admin/settings`: Update site settings (pass `"notify_users_on_banner": true` to broadcast banner updates).
- `POST /api/v1/admin/notifications/broadcast`: Push platform/security announcements to users.
- `POST /api/v1/admin/settings/test-smtp`, `POST /api/v1/admin/settings/test-llm`, and `POST /api/v1/me/llm-config/test`: Connectivity probes that accept unsaved override values prior to saving.
- `POST /api/v1/admin/settings/llm-models` & `POST /api/v1/me/llm-config/models`: Discover provider model IDs dynamically (user discovery never reads system-configured keys).
- `GET /api/v1/admin/backup`: Download an online SQLite WAL snapshot (returns `400 SQLITE_BACKUP_ONLY` when configured with PostgreSQL or MySQL).
- `GET /api/v1/me/notifications`, `POST /api/v1/me/notifications/{notif_id}/read`, `POST /api/v1/me/notifications/read-all`: Manage notification inbox state.

### Canonical Facts (`value_only` vs `semantic_definition`)

```bash
# Value update: automatic propagation (increments version)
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

Subscribe to personal or workspace event streams with replay via `Last-Event-ID` or `?after_event_id=`:

- Personal stream: `GET /api/v1/me/events`
- Workspace stream: `GET /api/v1/scopes/{scope_id}/events`

Each SSE frame provides `id: <cursor>`, `event: <event_type>`, and JSON payload `{event_id, event_uid, event_type, schema_version, occurred_at, scope_id, actor_id, payload}` with 15-second keepalive `: ping` comments. Wildcard `"*"` events (`instance.settings_updated`, `notification.created`) keep open tabs synchronized without polling.

- **Cursor, wake recovery & replay safety**: Persist `id` (`Last-Event-ID`) as an opaque string only after decoding a complete event frame. Normally `<cursor>` is a plain integer event ID; when a slow transaction leaves an uncommitted ID hole or a matching event commits before delivery to this stream (including on fresh connections), the server emits compact inclusive ranges `<safe_id>:<lo>-<hi>,...` (for example `100:102-180` or `100:102-150,152-180`) so reconnects replay late-committed or undelivered matching rows even past the 50-event lookback window without re-emitting acknowledged events (filtered non-matching events on `/api/v1/me/events` preserve uncommitted gaps and merge confirmed skipped IDs into compact ack ranges so mixed-user streams replay only missing events with zero duplicates; unrelated non-matching committed rows collapse cleanly). On multi-instance Redis wakeups, publishers include `min_event_id` and listeners probe open subscriber gaps older than the rolling 200-event lookback window by primary key so delayed commits still arrive on live connections; stale or expired gaps emit `event: stream.resync_required` (`payload: {reason, latest_event_id}`, without an `id:` header) on idle keepalive or next delivery so Web and native clients perform a full snapshot refresh instead of silently dropping events. On local queue overflow, pending queued items are drained and resynced in order from SQL starting at the lowest undelivered cursor so `Last-Event-ID` never jumps ahead of queued events.
- **Connection limits & fail-closed delivery checks**: Concurrent streams per user are capped across nodes by `ONCUE_SSE_MAX_CONNECTIONS_PER_USER` using shared coordination slots (`429 RATE_LIMITED` with `Retry-After: 5`). Before emitting every frame (replay, overflow resync, or live queue), the server runs a single-UoW read-only `check_sse_delivery` check (with fast-path member lookup and single-grant Bot lookup when `grant_version` is unchanged) so revoked sessions, expired tokens/grants, or removed memberships stop receiving data immediately even before the 15-second keepalive tick or a missed revocation notice.
- **Draft confirmation & run events**: `POST /api/v1/runs/{run_id}/resume` requires `{resume, draft_hash}` matching the pending run's `draft_hash` (`409 DRAFT_HASH_MISMATCH` if missing or stale), enforces caller write permissions (`tasks:write`, `facts:write`, or `rebalance:act`), and re-verifies any originating Bot token and workspace grant (`403 BOT_GRANT_REVOKED`). `run.interrupted`, `run.completed`, `run.failed`, and `run.cancelled` emit with `scope_id: null` (carrying `payload.scope_id`) so they route exclusively to the initiator's `/api/v1/me/events` stream.
- **Membership, organization, invite & negotiation events**: Refresh workspace lists, organizations, and rosters on `member.added`, `member.shadow_promoted`, `scope.updated`, `scope.member_removed`, `invite.created`, `invite.updated`, `organization.updated`, `organization.member_removed`, and `bot.grant_updated`. Revoking a session, membership, `SHARED` link, or Bot grant immediately disconnects matching active SSE streams (including across replicas with Redis). Task negotiation state changes emit `task.negotiation_submitted` and `task.negotiation_resolved`.

---

## 5. Outbound Webhooks & Signature Verification

Register subscriptions via `POST /api/v1/webhooks` (`{url, events, scope_id}`); the plaintext HMAC secret is returned once at creation. Inspect deliveries via `GET /api/v1/webhooks/{id}/deliveries` and replay failed deliveries via `POST /api/v1/webhooks/{id}/deliveries/{delivery_id}/replay`.

Every delivery sends:

- `X-OnCue-Event-Id`: Unique event UID
- `X-OnCue-Event-Type`: Event type string
- `X-OnCue-Timestamp`: UNIX epoch seconds string
- `X-OnCue-Signature-256`: `sha256=<hex>` over `f"{timestamp}.".encode() + raw_body`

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

External `FEDERATED` partners post inbound updates to `POST /api/v1/bridges/{bridge_id}/inbound` using `Authorization: Bearer oc_brg_...` alongside `X-OnCue-Timestamp` and `X-OnCue-Signature-256` (within the ±300s replay window).

---

## 6. Built-In MCP Server (Tools & Resources)

OnCue ships an MCP JSON-RPC 2.0 server (`oncue-mcp`) over both **stdio** (`oncue mcp --token oc_pat_...` or `ONCUE_TOKEN=...`) and **HTTP** (`POST /api/v1/mcp`).

### Exposed Tools (8)

| Tool Name | Required Args | Description |
| --------- | ------------- | ----------- |
| `get_my_schedule` | — | Fetch authenticated user's personal schedule (`scope_id`, `include_flex`) |
| `get_inbox` | — | List cancelled notices, conflicts, pending confirmations, negotiations & rebalance cards |
| `ingest_text` | `scope_id`, `text` | Run `IngestGraph` or `PlannerGraph` (`mode`: `auto` / `parse` / `plan` / `batch`) |
| `create_task_deterministic` | `scope_id`, `title` | Zero-LLM structured task creation |
| `check_member_radar` | `scope_id`, `member_uid` | Return sanitized availability blocks & free slots |
| `preview_ripple` | `task_id`, `proposed_due_at` | Zero-LLM downstream cascade conflict check |
| `perform_task_action` | `task_id`, `action` | Execute any of the 12 deterministic FSM actions |
| `query_facts` | `scope_id` | Search visible `CanonicalFact` records |

### Exposed Resources (3)

- `oncue://me/schedule` (`application/json`)
- `oncue://me/inbox` (`application/json`)
- `oncue://scopes/{scope_id}/facts` (`application/json`)
