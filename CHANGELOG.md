# Changelog

All notable changes to **OnCue (`oncue-core`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **Backend, Multi-DB & Compose Audit Fixes**: Returned explicit `INVALID_PASSWORD` / `PASSWORD_CONFIRM_REQUIRED` codes on password-confirmation 401 responses; bounded `duration_minutes` to `1..1440` across task update, ripple preview, negotiation resolve, rebalance, and radar APIs (removing zero-duration fallbacks and overflow errors) and added `duration_minutes` to `SUBSTANTIVE_FIELDS`; added `clear_flex_window_end` and UTC-aware `flex_window_end` handling; fixed non-adjacent overlap detection in `reconcile.py` for long and overnight tasks, expanded free-slot availability fetches to 8 days, and stepped past overlapping hard locks in rebalance fallback; fixed night-shift quiet-hours wake calculation (`work_start_min >= quiet_start_min`); normalized naive datetimes and invoked `sync_time_block` in `CalendarService` and `BridgeService` while enforcing workspace membership and `bridges:manage` on `list_bridges`; added `expected_organization_id` and active-org guards in `ScopeService` and `_is_org_admin_for_scope`; added MySQL migration `0006_widen_integration_urls.sql` (`VARCHAR(2048)` for webhook and bridge URLs); and replaced the hardcoded `ONCUE_SECRET_KEY` fallback in `docker-compose.redis.yml` with fail-fast `${ONCUE_SECRET_KEY:?...}`.
- **Web Client Fixes & Parity**: Switched checklist limits to visual-width accounting (`30` title / `50` checklist visual units) with legacy `max_checklist_item_chars * 2` fallback; exempted `/api/v1/auth/change-password` and non-session 401 codes from forced logout; read `occupied_org_seats` (falling back to `seat_count`) in billing summaries; excluded `TBD` tasks from day-segment projection, fixed DST fall-back collapse and multi-day `+Nd` / `+N天` ranges, and lowered `getTaskTimingStatus` floor to 1 minute; introduced free-edit End Time drafting across Quick Create, Inspector, Negotiation, Review, and Staging modals; added `flex_window_end` editing (`clear_flex_window_end`) and backlog badges; fixed Week Grid overnight drag, scroll compensation, cross-day ripple ghosts, click suppression, `SHADOW` task dragging, and bottom clamping; projected active overnight carryovers into Today on Timeline and updated `todayCount`; persisted `orgs` and `scope=personal` in URL state; wired negotiation Counter-Offer (`decision: "counter"`); and added scoped webhook creation with exact event selection plus bridge listing and optional fields (`maxLength=30`).

## [0.4.4] - 2026-12-28

Adds cross-midnight (overnight) timed task support across backend scheduling, AI extraction/negotiation, and the Web Week Grid with reusable day-segment projection, split continuation blocks, synced End Time editing, and unified 24-hour (`1440`-minute) task duration bounds. No database schema migrations required; compatible with `oncue-client >= 0.4.0` and SPI v2 commercial extensions.

### Added
- **Cross-Midnight (Overnight) Timed Tasks & Day-Segment Calendar Projection**: Added `TaskCard.end_at` and unified `MAX_TASK_DURATION_MINUTES` (`1440`) across create, update, negotiation, AI extraction/planning reconciliation, rebalance, and radar APIs (raising prior `480`-minute caps and adding overnight guidance to the `ingest_extract` prompt). Refactored Web `WeekGridView` and `dateUtils` onto reusable `DayTimeSegment` / `computeSegmentLanes` helpers to split overnight tasks cleanly across local midnight boundaries (including Sunday-to-Monday week transitions and day-2 lane collisions) without emitting zero-length tail segments when ending at `24:00`, clamped drag/resize ghosts cleanly inside columns, preserved original `due_at` when resizing from continuation segments, added synced End Time (`datetime-local`) inputs, `4h`/`6h`/`8h`/`12h` presets, and overnight badges in Web Quick Create and Inspector, and always displayed `次日` / `+1d` (or `24:00`) for cross-midnight time ranges.

## [0.4.3] - 2026-12-28

Switches the self-hosted S3 Compose stack from MinIO to RustFS, fixes PostgreSQL cold-start TCP healthchecks, syncs the Web composer target workspace with sidebar navigation and filter pills, and displays Personal Space in the Web sidebar. No database schema migrations required; compatible with `oncue-client >= 0.4.0` and SPI v2 commercial extensions.

### Changed
- **Self-Hosted S3 Compose Stack Switched to RustFS**: Replaced `docker-compose.minio.yml` with `docker-compose.rustfs.yml` (`rustfs/rustfs:latest`, Apache 2.0, `/health` check) and updated `docker-compose.redis.yml`, `.env.example`, docs, Web admin storage labels (`S3 / RustFS`), and backend S3 comments/markers from MinIO to RustFS while keeping full compatibility with any S3-compatible endpoint (AWS S3, Cloudflare R2, Aliyun OSS, existing MinIO instances, etc.).
- **Web Composer Scope Sync & Sidebar Personal Space**: Synced the Web composer target workspace automatically with sidebar navigation and schedule filter pills (defaulting fresh sessions and "All workspaces" back to Personal Space to avoid posting personal notes into team workspaces), and added Personal Space under Workspaces in the left sidebar to match the Flutter desktop client.

### Fixed
- **PostgreSQL Compose Cold-Start Healthcheck**: Passed `-h 127.0.0.1 -p 5432` to `pg_isready` in `docker-compose.postgres.yml` and `docker-compose.redis.yml` so `postgres` only reports healthy after TCP `5432` is listening, preventing `oncue` from starting against the temporary `initdb` Unix socket and hitting `Connection refused`.

## [0.4.2] - 2026-12-28

Fixes PostgreSQL/MySQL HTTP 500 errors on scope and billing summary queries, prevents duplicate `DUE_SOON` reminders after preference changes, and refreshes deferred `DUE_SOON` copy at dispatch time with `due_at` metadata for client deduplication. No database schema migrations required; compatible with `oncue-client >= 0.4.0` and SPI v2 commercial extensions.

### Fixed
- **PostgreSQL/MySQL HTTP 500 on Scope & Billing Summary Queries**: Fixed `translate_qmark_placeholders()` in `oncue/infra/sql/dialect.py` to escape literal `%` characters as `%%` everywhere (including inside single-quoted string literals like `'personal/%'` and SQL comments) while keeping `?` unchanged inside literals/comments, and updated `DBAPIConnectionAdapter.execute()` / `executemany()` to skip pyformat translation for parameterless queries. Fixes 500 errors on `GET /api/v1/billing/me`, `/api/v1/me/usage`, and peer scope membership checks (`max_member_count_for_owned_scopes`, `share_non_personal_scope`, `shared_peer_user_ids`) under PostgreSQL (`psycopg`) and MySQL (`pymysql`).
- **Duplicate `DUE_SOON` Reminder Prevention After Preference Changes**: Added `list_pending_for_task` and deadline-aware `has_recent_notification(..., due_at=...)` (recording `due_at` on dispatched `DUE_SOON` notifications), checked for existing valid pending reminders before enqueueing in `BackgroundDispatcher._scan_due_soon_tasks` (cancelling stale past-due rows), matched dispatched reminders by `due_at` before applying the recency cutoff so each `(task_id, user_id, due_at)` receives at most one `DUE_SOON` reminder even if `due_soon_minutes` or `cooldown_minutes` changes (while rescheduling to a new deadline still notifies cleanly), and cancelled stale `DUE_SOON`/`UNLOCKED` pending notifications on federation bridge updates that change `due_at` or `state`.
- **Fresh `DUE_SOON` Copy & `due_at` Metadata at Dispatch Time**: Regenerated `DUE_SOON` notification `title` and `body` in `BackgroundDispatcher._dispatch_due_notifications` from the latest task title, actual remaining minutes, and recipient's current locale (instead of enqueue-time copy after quiet-hours deferral), keeping `user_notifications` and SSE `notification.dispatched` consistent, and added `due_at` to the `notification.dispatched` SSE payload so clients can deduplicate local scheduled reminders with server notifications.

## [0.4.1] - 2026-12-27

Hardens Bot draft confirmation and run isolation, fixes multi-instance Redis and SSE replay/authorization edge cases, closes organization invite and workspace-transfer race conditions, and updates Web organization and billing quote views. No database schema migrations required; compatible with `oncue-client >= 0.4.0` and SPI v2 commercial extensions.

### Security
- **BYOK Quota Accounting by Actual Model Payer**: Checked actual resolved LLM source (`user_byok` vs `managed_official`) across `user_ai_call`, `GraphRunner`, `/me/llm-config`, `/capabilities`, and quota snapshots. Usable personal BYOK keys (enabled policy plus saved endpoint, model, and API key) exempt commercial daily AI quota with zero usage-ledger writes in both personal and organization workspaces; managed instance calls charge the resource owner with idempotent refund on upstream failure; Workspace and Organization Bots never use creator BYOK; Personal Bots use owner BYOK only inside `personal/{user_id}`.
- **Draft Confirmation & Run Isolation**: Restricted `list_runs`, `get_run`, and `cancel_run` for Personal Bots to explicitly granted workspaces (and Bot-initiated runs on cancel). `POST /api/v1/runs/{run_id}/resume` now requires a matching `draft_hash`, verifies caller permissions (`tasks:write` / `facts:write` / `rebalance:act`), re-checks originating Bot token and grant status with audit logging, and claims runs atomically.
- **Full Principal Propagation in Orchestrator**: Preserved complete `Principal` fields (`bot_kind`, `organization_id`, `allow_direct_write`, `grant_version`, `bot_scope_grants`, `is_instance_admin`, `session_id`) across graph state and runtime config, and removed the dummy-user LLM fallback.
- **SSE Authorization Re-verification & Instant Revocation**: Tracked `session_id` on user principals, performed a single-UoW fail-closed `check_sse_delivery` check immediately before delivering every SSE frame (across backlog replay, SQL overflow resync, and live delivery) using indexed single-grant lookups for Bots and fast-path member checks for users/PATs, enforced PAT `allowed_scope_ids` and per-scope Bot `schedule:read`, exempted self-removal notices on `/me/events`, changed `rebalance.handed_off` events to `scope_id=None`, and wired missing revocations across logout, logout-all (preserving the active session), password change, single-session revoke, admin disable/reset/revoke, Bot grant narrowing, organization archive, `SHARED` link downgrades, and member removal from `SHARED`-linked peer scopes.

### Fixed
- **Redis Multi-Instance Coordination & SSE Replay**: Replaced multi-step Redis slot and rate-limit operations with atomic Lua scripts using Redis server `TIME`, shared per-user SSE connection slots across nodes with TTL renewal, tracked gap-aware `Last-Event-ID` cursors using compact inclusive ranges (`<safe_id>:<lo>-<hi>,...`) strictly against client-delivered and confirmed non-matching events (preserving uncommitted gaps and merging skipped other-user IDs into ack ranges on `/api/v1/me/events` replay and overflow resync so reconnects never replay duplicate events), propagated `min_event_id` on Redis wakeups with primary-key probing for open subscriber gaps older than the rolling 200-event window and idle `stream.resync_required` flushing for expired gaps (so delayed commits past 200 events still deliver live), drained queued events cleanly during `QueueFull` SQL resync so cursors never jump ahead of undelivered events, and drained multi-page global wake signals under a lock with cold-start seeding.
- **Organizations, Free-Org Quotas, Bot Grants & Real-Time Events**: Added workspace version and requester ownership checks to adopt-scope approval (plus org lock and CAS on reject/cancel and competing adopts), allowed regular org `MEMBER`s to list and cancel only their own pending adopt requests (blocking cancel on archived orgs), counted only default-free organizations against `max_free_orgs` (`free_organizations` in `/api/v1/me/usage`, `EntitlementSnapshot.is_default_free`), added `GET /api/v1/scopes/{scope_id}/bot-grants` (blocking non-scope-admin permission escalation on active grants, persisting `allowed_scope_ids` updates on grant upsert, and blocking reviving revoked grants), emitted `run.{interrupted,completed,cancelled,failed}` with `scope_id=None` to `/api/v1/me/events` only, emitted `bot.grant_updated` and `invite.updated` across all create/upsert/patch/accept/decline/revoke paths, exempted self-join `member.added` / `member.shadow_promoted` from stale `readable_scope_ids` filtering, blocked removing an organization member who is the sole active owner of a managed workspace, fixed explicitly joined organization admins promoting themselves in managed workspaces, and converted invite accept/decline/revoke to two-UoW organization-locked CAS transitions safe under MySQL InnoDB `REPEATABLE READ`.
- **Web Client Fixes**: Passed `draft_hash` when resuming runs, reset non-admin sub-tabs and skipped token fetches on archived orgs, opened the adopt-scope request card and own-request cancel action to regular organization members (gating Approve/Reject strictly to `OWNER`), added inline organization workspace member assignment (`assignOrgScopeMember`), added workspace and organization Bot grant management (with audit logs and inline error feedback), wired `"pending-runs"` and sync ticks (`orgSyncTick`, `tokensSyncTick`, `scopeInvitesSyncTick`, `billingSyncTick`) across SSE events and reconnects, surfaced `deferred_conflict` statuses/filters/counts and `free_orgs_count` in user and admin billing views, and updated quote confirmation dialogs to localize `order_kind: "renewal"`, display credit breakdowns, before/after dates, next renewal price, and formatted quota byte limits.
- **Bound Link Invites & Confirmation Flow**: Exposed link invites bound via registration (`bound_user_id`) in `GET /api/v1/me/invites` with `invite_kind` and `shadow_task_count` (without exposing raw `invite_code`), enabled accept/decline via `/api/v1/me/invites/{invite_id}/*` with two-UoW scope-locked checks, notified `bound_user_id` on revoke, removed obsolete `invite_claimed` handling in Web, persisted pending `?invite=` codes across register/login/verification via `sessionStorage`, rendered `shadow_task_count` in `InboxView`, and kept registration strictly bind-only with explicit post-auth confirmation.
- **Neutral Multi-Instance Config Invalidation Hook**: Added namespace-scoped `bump_config_version`, `get_config_version`, and config-invalidation pub/sub listeners on `CoordinationBackend` (`InMemoryCoordinationBackend` and `RedisCoordinationBackend`) so optional extensions can invalidate cached configuration across nodes without coupling Core to extensions.
- **Web Async Race Fixes, Quote Invalidation & Live Settings Refresh**: Guarded `BillingTab`, `BillingCheckoutModal`, `useInitialUrlEffects`, and `OrganizationsView` against stale responses across subject/org switches and unmounts, cleared org detail state on switch, reset ineligible org billing subjects back to personal, invalidated stale quotes when changing cycle, currency, or receiving settings updates (immediately clearing stale quote submission states without affecting newer requests), unified `BillingTab` catalog sequencing across `loadData()` and currency switches so older `listPlans` responses cannot overwrite newer prices or channels, refreshed `billingSync` on `instance.settings_updated`, included `"admin"` in `refreshFullSnapshot`, and displayed net revenue, active subscriptions, and per-order refunded amounts in admin billing panels.
- **Documentation Sync**: Documented `ONCUE_AI_RUN_TIMEOUT_SECONDS` (default `900`, range `30`–`86400`), bound link invites and explicit confirmation, and BYOK cost-payer quota rules in configuration, getting-started, API, and spec guides. Removed obsolete login `invite_code` and `scope_invites.invite_code_hash` PK references from API/engineering specs, clarified across API, engineering, frontend, and architecture specs that registration `invite_code` is strictly for `invite_only` admission and atomic account binding (`bound_user_id`, no auto-join or auto-claim—joining workspaces and claiming `SHADOW` tasks require explicit confirmation after signing in), replaced bare `resync_required` with `stream.resync_required`, added `draft_hash` to resume examples, and documented compact range cursors, wake recovery, `GET /api/v1/scopes/{scope_id}/bot-grants`, and `free_organizations`.
- **Shadow Claim Preservation, Reminder Lifecycle & Reconcile Staleness**: Preserved existing `ACTIVE` member roles and profile fields (including sole `OWNER`s) when reclaiming a `SHADOW` seat via invite; cancelled invalidated pending notifications across handoff, accept, `complete_and_relay`, complete, undo, cancel, `ack_cancel`, `request_reschedule`, task reassignment, negotiation resolution, rebalance defer/handoff, and member removal; added pre-dispatch worker re-validation (`_is_pending_notification_still_valid`) cancelling stale reminders before sending; excluded `SHADOW` and non-active assignees from due-soon scans and scoped dedup checks per `user_id`; downgraded invalid or stale (>365 days) `flex_window_end` and `anchor_date` values to `TBD` in `reconcile_draft_proposals`; unified notification dedup IDs (`notification.dispatched` emits `unot_*` with `pending_notif_id`; broadcasts emit `broadcast_id`; admin security events emit `unot_*`); cleared stale `pending_diff` on reassignment; and aligned architecture/API/spec docs on substantive-edit exemptions and the `EXACT` + `READY`/`PENDING_CONFIRM` due-soon reminder scope (no flexible-window reminder mechanism).
- **Web Admin Plan Roundtrip & Org Billing Subject Sync**: Preserved exact untouched `max_attachment_bytes` / `max_storage_bytes` values (including fractional MiB and non-exact bytes) and `sort_order: 0` when editing billing plans, added `step="any"` / `min={0}` inputs, locked `is_default_free` and `is_active` checkboxes for active default free plans, formatted plan-table byte limits with `formatBytes`, bumped `billingSync` on `organization.updated` / `organization.member_removed`, and sequenced `listOrganizations()` ahead of `loadData()` in user `BillingTab` so lost/archived org subjects reset cleanly to personal billing without spurious error toasts.
- **Live Reminder Rescheduling on Preference Changes**: Rescheduled pending user notifications atomically in `AuthPreferencesMixin.update_preferences` when work hours, timezone, quiet hours, or `due_soon_minutes` change (cancelling `DUE_SOON` alerts that would land at or past `due_at`), guarded initial due-soon enqueues against post-due deferral, and re-checked current quiet-hours/work-window preferences right before dispatch in `BackgroundDispatcher` so out-of-band preference changes defer or cancel stale pending alerts instead of firing at the old timestamp.

## [0.4.0] - 2026-12-27

Introduces lightweight organizations, stricter outside-organization privacy defaults, scoped Bot authorization, single-owner attachment and AI usage accounting, optional Redis multi-instance coordination, and commercial SPI v2. This is a breaking upgrade that requires `oncue-client >= 0.4.0` and SPI v2 commercial extensions; startup migrations run automatically for SQLite (`0012`), PostgreSQL (`0005`), and MySQL (`0005`).

### Added
- **Lightweight Organizations**: Added organization management (`/api/v1/organizations/*` and a dedicated Web panel) for member rosters, invites, workspace assignments, workspace adopt/detach requests with single-shot password confirmation, audit-logged explicit admin joins, usage summaries, and organization audit logs.
- **Privacy Controls & Targeted Invites**: Added per-account search visibility (default: exact username only) and direct-add confirmation rules (default: always confirm) for outside-organization workspaces, alongside pending invite lists, accept/decline flows, and revocation by invite ID.
- **Single-Owner Resource Accounting**: Attachments now record a single paying owner (user or organization) with ownership transfer support and automatic transfer to the workspace owner when a member leaves an independent workspace. Daily AI usage is tracked per owner with idempotent refunds keyed by request ID.
- **Three Bot Kinds & Scoped Grants**: Separated Bots into personal, workspace, and organization types with per-workspace grants and audit logs. Workspace and organization Bots cannot access personal spaces, `/me/*`, or a creator's personal model keys; Personal Bot drafts require human confirmation (`BOT_SELF_APPROVAL_DENIED` on self-approval) unless direct write is explicitly enabled.
- **Persistent AI Runs & Optional Redis Coordination**: Stored AI runs in SQL (`GET /api/v1/runs`) and added optional `ONCUE_REDIS_URL` multi-instance coordination (requires PostgreSQL/MySQL and S3; returns `503 COORDINATION_UNAVAILABLE` if Redis becomes unreachable).
- **Commercial SPI v2 & Four-State Capabilities**: Added `COMMERCIAL_SPI_VERSION = 2`, `ONCUE_REQUIRE_COMMERCIAL_EXTENSION`, and independent flags for billing enablement, subscription management, checkout, and quota enforcement in `GET /api/v1/capabilities`.

### Changed
- **Breaking — Removed Legacy Login Invite Codes & Fixed Plan Tiers**: Removed `LoginRequest.invite_code` (registration `invite_code` remains for invite-only sign-up), removed runtime `PlanTier` / `plan_tier` / `ONCUE_QUOTA_ENFORCEMENT_ENABLED` / `free_daily_ai_limit` / `pro_daily_ai_limit`, and removed the legacy SQLite-only `run_migrations(db_path)` extension hook.
- **Breaking — Client Compatibility & One-Time Migrations**: Clients older than `0.4.0` are prompted to upgrade, and the Web UI shows an upgrade notice when connected to servers older than `0.4.0`. Existing `0.3.x` Bot tokens without grant records are revoked during migration, `scope_invites` rebuilds with `invite_id` as primary key, and existing attachment ownership is backfilled automatically.
- **Bilingual Documentation Screenshots**: Refreshed Web README screenshots for v0.4.0 with aligned English (`docs/assets/en/`) and Simplified Chinese (`docs/assets/zh-CN/`) sets and a light/dark `<picture>` hero timeline.

### Fixed
- **Web Dark Mode Contrast**: Added missing dark-mode overrides for the Flexible This Week gradient panel, sticky timeline day headers, sidebar tier badges, and amber warning chips.
- **Week Grid Navigation Clarity**: Moved the week-reset button ahead of the previous/next week arrows, disabled it on the current week (`This week`), switched it to `Back to this week` when viewing offset weeks, and prefixed non-current week ranges with relative labels (`Last week`, `Next week`, etc.).
- **MySQL Migration & Driver Deprecations**: Avoided passing empty argument tuples to raw SQL migration statements (fixing `DATE_FORMAT` formatting errors on MySQL), stopped passing the deprecated `reconnect=True` flag to PyMySQL `ping()`, and switched Redis Pub/Sub teardown to `aclose()` when available.
- **Nginx SSE Proxy Header Inheritance**: Repeated `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` in both SSE and root `location` blocks in `docs/guides/deployment.md`.
- **LangGraph Handoff, Key Isolation & Concurrency**: Preserved updated workflow names during `auto -> planner` handoffs, isolated per-run user model keys so workspace/organization Bots never inherit creator credentials, enforced per-user AI concurrency limits in single-process mode, and refreshed run status before cancellation.
- **Live Multilingual Eval Wiring**: Updated `test_multilingual_evals.py` callbacks for the v0.4.0 `GraphRunner` signature and preserved the speaker's `OWNER` role when saving test member aliases.

## [0.3.2] - 2026-12-24

Fixes personal schedule flexible-task filtering and conflict visibility, protects unsaved Web task inspector drafts across live refreshes, and improves short overlapping event separation in the week grid. No database migrations required; `oncue-client >= 0.1.0` remains compatible.

### Fixed
- **Personal Flexible Schedules**: Included flexible tasks in personal conflict detection and applied the completed-task filter consistently to flexible tasks.
- **Web Inspector Draft Protection & Read-Only Closed Tasks**: Preserved unsaved edits when newer task versions arrive, sent only modified fields against the opened version on save, and locked closed tasks as read-only.
- **Week Grid & Ready-Only Filter**: Separated visually overlapping short events in the 7-day week view and kept the ready-only filter aligned on executable tasks.

## [0.3.1] - 2026-12-23

Unifies language switcher and optional subscription/admin dropdown controls in the Web UI with consistent custom select styling. No backend or database changes; `oncue-client >= 0.1.0` remains compatible.

### Fixed
- **Web Language Switcher & Dropdown Consistency**: Replaced remaining native browser `<select>` controls in the Web language switcher and optional subscription/admin panels (plan, currency, channel, and order/subscription selectors) with the styled `CueSelect` dropdown for consistent dark-mode and cross-platform rendering.

## [0.3.0] - 2026-12-23

Adds bilingual English and Simplified Chinese (`en` / `zh-CN`) localization across the backend, Web workspace, emails, notifications, and deterministic suggestions, defaulting to `ONCUE_DEFAULT_LOCALE=en`. Locale preference migrations run automatically on startup across SQLite (`0011`), PostgreSQL (`0004`), and MySQL (`0004`); `oncue-client >= 0.1.0` remains compatible (`>= 0.3.0` for synced account locale preferences).

### Added
- **Bilingual English & Simplified Chinese Support (`en` / `zh-CN`)**:
  - Localized backend errors, emails, notifications, audit summaries, and deterministic suggestions using `Accept-Language` negotiation (`Content-Language` and `Vary: Accept-Language` headers) and `ONCUE_DEFAULT_LOCALE` (default `en`).
  - Added database migrations for per-user and instance locale preferences across SQLite (`0011`), PostgreSQL (`0004`), and MySQL (`0004`).
  - Migrated the Web app to typed, lazy-loaded `en` and `zh-CN` catalogs with `Intl` date/number formatting and an in-app language switcher (`System`, `English`, `简体中文`).
  - Added [Localization & Translation Guide](docs/guides/localization.md) for contributors adding new languages.

### Changed
- **Release Pipeline & Packaging Hygiene**: Upgraded Release workflow GitHub Actions to Node.js 24 versions and updated `core/backend/pyproject.toml` to PEP 639 SPDX license metadata (`setuptools>=77.0.0`).

### Fixed
- **Chinese `/私事` Slash Command Boundary**: Required a whitespace boundary after `/私事` so normal words beginning with the same characters do not trigger the command accidentally.
- **Unified Default English Site Subtitle**: Aligned the built-in default English site subtitle across backend and Web while keeping admin-customized subtitles verbatim across locales.

## [0.2.1] - 2026-12-23

Security fixes for model discovery and workspace search, tighter task conflict and Web session handling, and cleaner backend/frontend module layout. No database schema changes; `oncue-client >= 0.1.0` remains compatible.

### Security
- **BYOK Model Discovery Isolation**: Prevented per-user model-discovery endpoints from accessing or exposing system-configured LLM API keys.
- **Workspace Search Authorization**: Enforced active workspace membership checks on global scope search.

### Fixed
- **Schedule Conflict & Cycle Checks**: Enforced the new assignee's locked-time checks when changing assignee and due time together, preserved source spans while breaking circular dependencies during draft imports, and tightened cross-team privacy guards.
- **Session Expiry & Unsaved Drafts (Web)**: Cleared auth/admin tokens cleanly on `401` responses (including backup downloads), blocked stale async responses from overwriting newer UI state, prevented background refreshes from wiping unsaved prompt/LLM/channel edits, and fixed task inspector action payloads.
- **Web Bundle Isolation**: Removed circular Vite vendor chunks and kept admin and optional billing API clients strictly inside lazy-loaded chunks outside the main bundle.

### Changed
- **Internal Structure**: Simplified backend service mixins, SQL helpers, and orchestrator nodes (passing strict `mypy`), narrowed Zustand selectors, and split large Web views (`App`, `Composer`, task inspector, week grid, notifications, attachments) into focused components and hooks.

## [0.2.0] - 2026-12-16

Adds light/dark/system themes, shareable URL deep links, email password recovery, safe image attachment previews, workspace member management, and batched database queries. Password-reset migrations run automatically on startup; `oncue-client >= 0.1.0` remains compatible.

### Added
- **Self-Service Password Recovery**: Added email-based forgot/reset password endpoints (`/api/v1/auth/forgot-password`, `/api/v1/auth/reset-password`) with single-use expiring tokens, session revocation, implicit `SMTP_SSL` (port 465), and unsaved-override SMTP/LLM connectivity tests.
- **Themes & URL Deep Links**: Added Light, Dark, and System theme switching synced across Settings and the account menu, plus URL query sync for navigation, calendar view, week offset, and open task inspector (with one-click task link copying).
- **Attachment Previews & Clipboard Paste**: Added thumbnail/lightbox previews for safe raster images (`PNG`, `JPEG`, `WebP`, `GIF`) and direct clipboard screenshot pasting while still blocking inline `SVG`/`HTML` previews against XSS.
- **Workspace Member Management**: Added inline workspace renaming, visibility rule summaries, member removal, and leaving non-personal workspaces (`DELETE /api/v1/scopes/{scope_id}/members/{member_user_id}`), unassigning active tasks cleanly while blocking sole-owner or personal-space removal.
- **No-LLM Quick Create & Batch Controls**: Surfaced one-click Quick Create when no LLM is configured, persisted composer drafts across navigation, added batch chunk estimates, live progress, mid-run cancellation, and AI quota refunds on cancelled or failed runs.
- **Admin Search & Pagination**: Added server-side search (`q`) and pagination (`limit`, `offset`, `total`) for `/admin` users and audit logs.
- **Extension Helpers**: Exposed shared read-connection borrowing on `SQLUnitOfWork`, non-mutating rate-limit checks, and batch repository lookups for extensions.

### Changed
- **Faster Schedule Loading & Smarter Slot Suggestions**: Batched database hydration to remove N+1 queries on schedules and inboxes, and prioritized weekday working hours before weekends when suggesting free slots.
- **Richer `.ics` Calendar Feeds**: Added `DTSTAMP`, checklist/deliverable descriptions, and `VALARM` reminders while keeping private events redacted.
- **Usability & Branding**: Added cursor-aware `@` autocomplete, one-click negotiation chips, OS-adaptive shortcut labels (`⌘` / `Ctrl+`), `prefers-reduced-motion` support, anti-double-click guards, explicit workspace selection for Bot tokens, and updated CueMark logo and README screenshots.

### Fixed
- **Task Inspector Drafts & Cross-Scope Links**: Stopped background refreshes from resetting unsaved edits, added close-with-unsaved-changes confirmation, exposed missing-slot and dependency controls inside the drawer, cleared negotiation drafts across task switches, guarded attachment/history fetches from stale overwrites, and fixed cross-scope notification jumps.
- **Real-Time Sync & Membership Events**: Broadcast membership additions and seat-claim promotions immediately, batched rapid Web query refreshes, isolated event cursors across accounts, paged missed events on reconnect with consistent recipient rules, and published updates after AI ingest commits.
- **Notifications, Shortcuts & Pricing Precision**: Kept clicked unread notifications visible in the unread tab, sanitized raw metadata, added foreground notification suppression and quick toggles, fixed shortcut conflicts, added destructive-action confirmations, and preserved exact integer prices across currency switches.

## [0.1.1] - 2026-12-04

Adds input size limits, sliding-window rate limiting, outbound SSRF protection, atomic quota accounting, and automated multi-architecture container image releases.

### Added
- **Multi-Arch Docker Releases**: Published `linux/amd64` and `linux/arm64` images to Docker Hub (`u4e0a/oncue`) and GHCR (`ghcr.io/u4e0a/oncue`) on `v*` tags, with automated version alignment checks across backend, Web, and `CHANGELOG.md`.
- **Documentation & Release Automation**: Overhauled bilingual READMEs, separated configuration/deployment/API/maintainer guides, and automated structured GitHub Release notes.

### Security
- **Atomic Quota & Storage Accounting**: Replaced read-then-increment daily AI usage with atomic conditional SQL updates across SQLite, PostgreSQL, and MySQL; locked workspace member and attachment uploads (keeping external blob I/O outside database write locks) and enforced owner-wide storage totals.
- **Input Size, Chunk & Concurrency Caps**: Added configurable bounds for ingest text, planning goals, batch chunks (charging one AI quota unit per chunk), parser uploads, JSON request bodies, idempotency cache payloads, LLM output tokens, concurrent AI runs per user, and in-memory run history. Aligned Web pre-validation and `413` / `429 Retry-After` prompts.
- **Rate Limiting & SSE Caps**: Added sliding-window rate limits across auth, verification emails, admin step-up, and AI endpoints, plus per-user SSE stream limits and optional `ONCUE_TRUST_PROXY_HEADERS` behind reverse proxies.
- **Outbound SSRF Protection**: Blocked private, loopback, link-local, and metadata IPs plus HTTP redirects on webhooks, federation bridges, and user BYOK LLM endpoints by default (`ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=false`), while still permitting admin/`.env` loopback Ollama endpoints.
- **Schema Validation Bounds**: Tightened string and collection length caps across task, fact, webhook, bridge, rebalance, and calendar sync request models.

## [0.1.0] - 2026-12-03

Initial open-source release under the **Apache License 2.0**.

### Added
- **Deterministic Scheduling Core**: Six-state task lifecycle with 12 workflow actions, dependency cycle rejection, strict prerequisite unlocking, 5-second completion undo, multilingual intake normalization with member disambiguation, time-zone-aware schedules, impact previews, privacy-preserving availability radars, two-phase cross-team rebalancing, workspace roles, shared project facts, and external commercial extension SPIs.
- **Optional BYOK AI Workflows**: Three interrupt-safe LangGraph workflows for message capture, goal breakdown, and conflict proposals with database-versioned prompts editable in `/admin` and zero mock fallbacks. Supports DeepSeek, OpenAI, local Ollama, and OpenRouter/vLLM.
- **Multi-Database Persistence & Attachments**: Unified repositories and checkpoints with automatic advisory-locked migrations across SQLite, PostgreSQL, and MySQL 8.0+ / MariaDB 10.6+; task attachments on local disk or S3/MinIO with `nosniff` download headers; `scrypt` passwords, Fernet secret encryption, claimable invites, and persistent Notification Center.
- **Web Workspace, Admin Console & Open Protocols**: React 19 workspace (Timeline, 7-Day Week Grid, Status Board, Composer, Inbox, Project Facts, Task Inspector, Notifications, Settings, gesture tutorials); step-up `/admin` console (site settings, banners, model discovery, prompts, SQLite backups); `/api/v1/*` OpenAPI 3.1 REST API with RFC 7807 errors, `ETag`/`Idempotency-Key`, live SSE, HMAC-SHA256 webhooks, `.ics` calendar feeds, stdio/HTTP MCP server, `oncue` CLI tools, and 8 Python SPI entry points.
- **Deployment & CI**: Multi-stage `Dockerfile`, Docker Compose stacks (SQLite, PostgreSQL, MySQL, MinIO), Nginx/Caddy HTTPS + unbuffered SSE guides, and GitHub Actions CI (`ruff`, strict `mypy`, offline `pytest`, `tsc`, `vitest`, `vite build`).
