# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.4.x` (`main`) | Yes |

## Reporting a Vulnerability

Please **do not open public GitHub issues** for security vulnerabilities, authentication bypasses, cross-scope data leaks, or secret exposure bugs.

Report all security issues privately through **GitHub Private Vulnerability Reporting**:

- [Open a Private Security Advisory](https://github.com/u4E0A/oncue-core/security/advisories/new) (`Security -> Advisories -> Report a vulnerability`)

Include the following details so maintainers can reproduce and fix the issue quickly:

- Affected component (`core/backend/oncue/{domain,api,infra,orchestrator,adapters}/`, `core/clients/web/`).
- Minimal reproduction steps or sanitized HTTP trace (redact all tokens, passwords, and API keys).
- Expected privacy/isolation behavior versus observed behavior.

We aim to acknowledge reports within **48 hours** and coordinate disclosure once a fix is verified.

---

## Security Architecture Summary

OnCue treats cross-team privacy isolation and credential hygiene as core invariants:

- **Password Storage**: Account passwords are hashed using Python `hashlib.scrypt` with per-user salts (`core/backend/oncue/infra/security.py`).
- **Encryption at Rest**: User BYOK LLM API keys, outbound webhook HMAC secrets, and admin SMTP credentials stored in SQLite, PostgreSQL, or MySQL are encrypted with symmetric **Fernet** (`ONCUE_SECRET_KEY`, or auto-generated `.data/.secret_key` with `0600` permissions on first startup).
- **Scoped Token Model (`Principal`)**:
  - `oc_pat_*`: User-scoped personal access token stored as a SHA-256 hash (plaintext shown once on creation).
  - `oc_bot_*`: Scoped integration token split into `personal`, `workspace`, and `organization` kinds with explicit per-workspace grant records (`bot_scope_grants`). Explicitly authorized Personal Bots may access `personal/{user_id}` and default to draft-only runs requiring human `resume` (`BOT_SELF_APPROVAL_DENIED` on Bot self-approval); Workspace and Organization Bots remain blocked from `/me/*` and `personal/*` and never load a creator's personal BYOK keys.
  - `oc_brg_*`: Single-card contract token isolated to `FederationBridge`.
- **Organization Controls, Bot Grants & Real-Time Revocation**: High-risk organization mutations (ownership transfer, workspace adopt/detach, archive) require single-shot `current_password` verification on the request without creating a parallel session system. Adopt approvals verify the recorded workspace version and requester ownership under row locks, and regular members can view or cancel only their own pending adopt requests (blocked on archived orgs). Workspace admins inspect and manage Bot grants via `GET /api/v1/scopes/{scope_id}/bot-grants`, while non-scope-admin organization admins cannot escalate permissions on active grants. Revoking a user session, workspace membership, `SHARED` link, or Bot grant immediately disconnects matching active SSE streams (including across replicas when Redis coordination is enabled), and every SSE frame delivery (replay, overflow resync, and live queue) performs a single-UoW fail-closed `check_sse_delivery` check so revoked or expired credentials stop receiving data immediately without waiting for the 15-second keepalive tick. Gap-aware SSE cursors use compact inclusive ranges, probe delayed commits older than the rolling Redis wake lookback window via `min_event_id` and open-gap primary-key lookup, and emit `stream.resync_required` on unrecoverable or expired gaps. `run.*` lifecycle events emit with `scope_id: null` and deliver exclusively to the initiating user's `/me/events` stream.
- **Bot Draft Confirmation**: `POST /api/v1/runs/{run_id}/resume` requires a matching `draft_hash`, verifies caller write permissions (`tasks:write`, `facts:write`, or `rebalance:act`), re-checks the originating Bot token and workspace grant with audit logging, and claims the run atomically.
- **Availability Radar Redaction**: `ScheduleService.get_member_radar` strips source `scope_id`, team names, and task titles, returning only `(start_at, end_at, rigidity)` and free slot windows. Cross-team `RebalanceTransaction` requests conceal Team B details from Team A.
- **Webhook & Bridge Signature Verification**:
  - Outbound webhooks send `X-OnCue-Timestamp` and `X-OnCue-Signature-256` (`sha256=<hmac_hex>` over `f"{ts}." + raw_body`).
  - Federation bridge inbound endpoints verify constant-time HMAC (`hmac.compare_digest`) within a **±300 second** replay window.
- **Attachment Download Safety**: Attachment downloads set `X-Content-Type-Options: nosniff` and RFC 5987 `Content-Disposition`; `?inline=true` only permits raster images (`png`/`jpeg`/`webp`/`gif`) and forces `attachment` for `.svg`/`.html` and other types.
- **Input Size, AI Cost Amplification & Abuse Guards**: Non-multipart `/api/v1/*` JSON payloads, `POST /api/v1/parsers/upload`, `IngestGraph` / `PlannerGraph` text length (across REST and MCP), batch chunk count (`ONCUE_INGEST_MAX_CHUNKS` with per-chunk quota accounting), LLM output `max_tokens`, and per-user concurrent AI runs are bounded and return RFC 7807 `413` or `429` responses.
- **Rate Limiting & SSE Connection Caps**: Built-in sliding-window rate limiters guard login, registration, email verification resends, password reset requests (`forgot-password` / `reset-password`), admin step-up, and AI endpoints (`429 RATE_LIMITED` + `Retry-After`), alongside per-user SSE stream caps (`ONCUE_SSE_MAX_CONNECTIONS_PER_USER`). Set `ONCUE_TRUST_PROXY_HEADERS=true` when running behind Nginx or Caddy.
- **Key Isolation & Workspace Search Authorization**: User BYOK model-discovery endpoints never read system-configured LLM API keys, and global workspace search enforces active membership checks.
- **Outbound SSRF Protection**: Webhook targets, federation bridges, and user BYOK LLM base URLs block private, link-local (`169.254.169.254`), CGNAT, loopback, metadata hostnames, HTTP redirects, and private DNS resolutions by default (`ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=false`), with re-validation at webhook dispatch time.
- **Credential Hygiene**: Never commit `.env`, `.data/`, certificates, or test API keys into version control.
