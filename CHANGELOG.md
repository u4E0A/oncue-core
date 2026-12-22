# Changelog

All notable changes to **OnCue (`oncue-core`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-23

Hardens LLM discovery key isolation, workspace search authorization, task conflict/cycle checks, and Web state reliability while decomposing backend and frontend monoliths for cleaner maintenance. No database schema changes; `oncue-client >= 0.1.0` remains compatible.

### Security
- **BYOK Model Discovery Isolation & Workspace Search Authorization**: Prevented user BYOK model-discovery endpoints from accessing or leaking system-configured LLM API keys, enforced workspace membership checks on scope search, and tightened rate-limit helper signatures across API routes.

### Fixed
- **Task Conflict, Cycle & Privacy Integrity**: Enforced the new assignee's locked-schedule checks when updating task due time and assignee together, preserved source spans while breaking dependency cycles during ordered draft commits, and tightened cross-team rebalance privacy and personal-scope overlap guards.
- **Web Session Handling, Draft Preservation & Async Race Guards**: Cleared stored auth/admin tokens and invoked unauthorized handlers cleanly on `401` responses (including admin database backup downloads), guarded async panel effects against stale out-of-order writes, prevented background refreshes and filter switches from overwriting unsaved prompt, BYOK, or payment-channel drafts, and fixed `InspectorDrawer` action payload forwarding.
- **Web Bundle Isolation & Build Hygiene**: Eliminated circular Vite vendor chunks (`vendor-state` / `vendor-react`) and kept `/api/v1/admin` and `/api/v1/billing` API clients strictly inside lazy-loaded chunks outside the initial `index` bundle.

### Changed
- **Backend & Web Modularity**: Flattened backend service mixins, consolidated dict-based SQL helpers and typed orchestrator nodes (resolving all strict `mypy` checks), co-located admin and settings tab state, narrowed Zustand selectors across views, and decomposed large Web views (`App`, `Composer`, `InspectorDrawer`, `WeekGridView`, `NotificationBell`, `TaskAttachments`) into focused hooks and subcomponents.

## [0.2.0] - 2026-12-16

Enhances daily workspace usability and scale with light/dark/system themes, shareable URL deep links, self-service email password recovery, safe raster attachment previews, direct workspace member management, batched database hydration, and tighter real-time sync reliability. Database schema migrations for password reset tokens run automatically on startup, and `oncue-client >= 0.1.0` remains compatible.

### Added
- **Self-Service Password Reset & Safer Mail/LLM Diagnostics**: Added email-based password reset (`/api/v1/auth/forgot-password`, `/api/v1/auth/reset-password`) with single-use expiring tokens, automatic revocation of active sessions, and automatic schema migrations across SQLite, PostgreSQL, and MySQL; added implicit SSL (`SMTP_SSL`) support on port 465 and unsaved-override connectivity tests for SMTP and LLM settings (with loopback SSRF protection on user BYOK URLs).
- **Light, Dark & System Theme + URL Deep Links**: Added three-way theme switching (`Light`, `Dark`, `System`) in Settings and the account menu with system-preference sync, plus URL query synchronization for active navigation, calendar view mode, week offset, and open task inspector (supporting browser back/forward history and one-click task link copying).
- **Safe Attachment Image Previews & Clipboard Paste**: Added thumbnail and lightbox previews for raster images (`PNG`, `JPEG`, `WebP`, `GIF`) and direct clipboard screenshot pasting in the task inspector while continuing to block inline `SVG`/`HTML` previews against XSS.
- **Workspace Member Removal, Self-Leave & Inline Renaming**: Added `DELETE /api/v1/scopes/{scope_id}/members/{member_user_id}` and Web workspace controls for inline renaming, inspecting cross-workspace visibility rules, removing members, and leaving non-personal workspaces (blocking removal on `personal/*` and sole `OWNER` accounts while unassigning active tasks).
- **Zero-LLM Quick Capture & Batch Parse Controls**: Added upfront one-click Quick Create when no LLM is configured, persisted composer drafts across navigation, batch chunk-count estimates, parallel chunk progress display, mid-run cancellation, and automatic AI quota refunds for cancelled or failed runs.
- **Admin Pagination & Audit Log Search**: Added server-side pagination (`limit`/`offset`/`total`) and keyword search (`q`) for `/admin` user management and audit logs.
- **Extension & Repository Primitives**: Exposed `current_uow_connection` on `SQLUnitOfWork`, non-mutating `is_limited` / `assert_not_limited` helpers on `SlidingWindowRateLimiter` / `api.deps`, and batch repository helpers (`UserRepository.get_by_ids`, `ScopeRepository.max_member_count_for_owned_scopes`).

### Changed
- **Batched Schedule Hydration & Weekday-First Slot Suggestions**: Eliminated N+1 database queries across task dependency, fact reference, and rebalance hydration in schedule and inbox views, and prioritized weekday working hours before falling back to weekends when suggesting free slots.
- **Enriched `.ics` Calendar Feeds**: Added `DTSTAMP`, checklist/deliverable `DESCRIPTION`, and `VALARM` reminders to `.ics` exports while preserving privacy redaction for private events.
- **Streamlined Capture, Review, Negotiation, Accessibility & Branding**: Added cursor-aware `@` autocomplete, one-click negotiation suggestion chips, explicit workspace selection for Bot tokens, OS-adaptive shortcut labels (`⌘` vs `Ctrl+`), `prefers-reduced-motion` respect in gesture demos, exact working-hours minute display, anti-double-click action guards, refined Chinese UI labels, and refreshed CueMark branding, favicon, and README screenshots.

### Fixed
- **Task Inspector Integrity & Cross-Scope Task Navigation**: Prevented background refetches from resetting unsaved inspector edits, added unsaved-change close confirmation, exposed missing-slot and dependency controls inside the drawer, cleared negotiation drafts when switching tasks, prevented late responses from overwriting newer attachments or history, and added a direct `GET /tasks/{id}` fallback for cross-scope notification jumps.
- **Realtime Sync, Paged Replay & Membership Events**: Published `member.added` and `member.shadow_promoted` immediately on direct additions and invite claims, batched rapid Web query refreshes, isolated replay cursors across account switches, paged missed-event catch-up on reconnect, applied consistent personal-stream recipient rules across replay and live delivery, and broadcast SSE updates after AI ingest commits.
- **Notifications, Shortcuts, Confirmations & Currency Precision**: Kept clicked unread notifications visible in the unread tab, sanitized raw notification metadata, added foreground suppression (`onlyWhenHidden`) and header desktop-notification toggles, resolved keyboard shortcut conflicts, added inline confirmation for destructive actions, fixed personal-scope preset selection, and preserved exact integer prices and zero-decimal currencies across primary-currency switches in the plan editor.

## [0.1.1] - 2026-12-04

Hardens input bounds, rate limiting, concurrency quota safety, and outbound SSRF protections, and introduces automated multi-architecture Docker Hub/GHCR container releases alongside updated documentation.

### Added
- Automated multi-architecture container image publishing (`linux/amd64` and `linux/arm64`) to Docker Hub (`u4e0a/oncue`) and GitHub Container Registry (`ghcr.io/u4e0a/oncue`) on version releases (`v*`), paired with release version-alignment checks across backend, Web, and `CHANGELOG.md` manifests.
- Overhauled English and Chinese `README` pages, expanded configuration, container deployment, API/MCP, and maintainer release guides, and automated structured GitHub Release notes generation.

### Security
- Hardened quota and resource enforcement against concurrency races and multi-workspace storage bypass:
  - Replaced read-then-increment daily AI usage tracking with atomic SQL conditional updates (`consume_daily_ai_usage_if_within_limit`) across SQLite, PostgreSQL, and MySQL.
  - Added row/scope write locks and re-verification around workspace member limits (`ScopeService`), task attachment storage uploads (`AttachmentService`, decoupling external blob I/O from database write locks), and cross-workspace aggregate owner byte accounting (`total_bytes_for_owner_scopes`).
- Added configurable input size, AI amplification, concurrency, and DoS protections across REST, MCP, and parser uploads:
  - Added `ONCUE_INGEST_MAX_CHARS` (`30000`), `ONCUE_PLAN_MAX_CHARS` (`4000`), `ONCUE_INGEST_MAX_CHUNKS` (`10`, enforcing chunk limits upfront and billing one AI quota unit per chunk across SQLite, PostgreSQL, and MySQL), `ONCUE_PARSER_UPLOAD_MAX_BYTES` (`2 MiB`), `ONCUE_MAX_JSON_BODY_BYTES` (`1 MiB`), `ONCUE_MAX_IDEMPOTENCY_BODY_BYTES` (`256 KiB`), `ONCUE_LLM_MAX_OUTPUT_TOKENS` (`4096`), `ONCUE_AI_MAX_CONCURRENCY_PER_USER` (`2`), and bounded `GraphRunner` run-cache eviction (`ONCUE_MAX_CACHED_RUNS`).
  - Updated Web `Composer`, settings forms, and client error handling to align pre-validation (`capabilities.limits`, HTTP(S) URL checks, attachment bounds, and form field limits) and unified `413` / `429 Retry-After` / SSE connection-limit / SSRF prompts.
- Added built-in sliding-window rate limiting (`429 RATE_LIMITED` + `Retry-After`) across auth, email verification resends, admin step-up, AI endpoints, and SSE connection caps (`ONCUE_SSE_MAX_CONNECTIONS_PER_USER`), with `ONCUE_TRUST_PROXY_HEADERS` support for reverse proxies.
- Added outbound SSRF validation (`core/backend/oncue/infra/net_guard.py`) across webhooks (including pre-dispatch re-checks and `follow_redirects=False`), federation bridges, and BYOK LLM endpoints (`ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=false` default, while permitting operator/admin loopback endpoints).
- Tightened Pydantic string and collection length bounds across task, fact, webhook, bridge, rebalance, and calendar sync request schemas.

## [0.1.0] - 2026-12-03

Initial open-source release under the **Apache License 2.0**.

### Added
- **Deterministic Scheduling & Task Coordination (`core/backend/oncue/domain/`)**:
  - Verb-first task lifecycle across 6 states and 12 workflow actions, with dependency cycle rejection, strict dependency convergence, and a 5-second undo grace window.
  - Multilingual intake normalization (Chinese, English, Japanese, and mixed text) with sender perspective mapping, member disambiguation, timezone-aware work schedules, conflict impact simulation, privacy-preserving availability radars, and two-phase cross-team rebalancing.
  - Workspace roles (`OWNER` / `ADMIN` / `MEMBER`), `FLAT` / `HIERARCHICAL` governance presets, direct decline vs. structured task negotiation, shared project facts (automatic value sync vs. semantic-change confirmation), and four-dimension quota contracts via `oncue.extensions.commercial`.
- **Optional BYOK AI Orchestration (`core/backend/oncue/orchestrator/`)**:
  - Three interrupt-safe LangGraph workflows for message capture, goal breakdown, and schedule conflict resolution—completely optional, with database-versioned prompts editable and rollback-ready in `/admin` and zero mock fallbacks when no LLM is configured.
  - Model provider verification and discovery supporting DeepSeek (including reasoning-model handling), OpenAI, local Ollama loopback endpoints, and OpenRouter/vLLM.
- **Multi-Database Persistence & Attachment Storage (`core/backend/oncue/infra/`)**:
  - Unified repository layer and LangGraph checkpointer with advisory-locked schema migrations across **SQLite**, **PostgreSQL**, and **MySQL 8.0+ / MariaDB 10.6+**.
  - Task card attachments supporting local disk and **Amazon S3 / MinIO (`boto3`)**, MIME/filename hardening (`X-Content-Type-Options: nosniff`), and optional SigV4 presigned redirects.
  - `scrypt` password hashing, Fernet encryption at rest for BYOK LLM keys/SMTP/webhooks, multi-session auth, claimable member invites, and persistent Notification Center.
- **Web Workspace, Admin Console & Open Protocols (`core/clients/web/`, `core/backend/oncue/api/`)**:
  - React 19 + TypeScript workspace featuring Timeline, 7-Day Week Grid (15-minute snap drag/resize + conflict preview), Status Board, Composer with CJK IME guards, Pending Inbox, Project Facts, Task Inspector (with attachments), Notification Center, Settings, and interactive gesture tutorials.
  - Step-up authenticated `/admin` console for site settings, announcement banners, model discovery, prompt versioning, SQLite hot backups, and dynamically revealed commercial tabs when an extension enables billing.
  - Versioned `/api/v1/*` REST API with OpenAPI 3.1, RFC 7807 errors, `ETag` / `Idempotency-Key`, live SSE sync, HMAC-SHA256 webhooks, `.ics` calendar feed, stdio/HTTP MCP server, `oncue` CLI rescue tools, and 8 Python SPI extension entry points.
- **Deployment & CI**:
  - Multi-stage `Dockerfile`, Docker Compose stacks (SQLite, PostgreSQL, MySQL, MinIO), Nginx/Caddy HTTPS + unbuffered SSE guides, and GitHub Actions CI (`ruff`, strict `mypy`, offline `pytest`, `tsc`, `vitest`, `vite build`).
