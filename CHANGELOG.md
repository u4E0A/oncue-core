# Changelog

All notable changes to **OnCue** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Bilingual English & Simplified Chinese landing documentation ([`README.md`](README.md), [`README.zh-CN.md`](README.zh-CN.md)) and comprehensive developer guides in [`docs/guides/`](docs/README.md).
- Animated `GestureCoach` micro-demonstration engine ([`gestureCoach.ts`](clients/web/src/lib/gestureCoach.ts), [`GestureCoach.tsx`](clients/web/src/components/GestureCoach.tsx)) with automatic 20-second / 2-failure retry replay and `ShortcutsModal` 2x2 interactive gesture gallery.
- GitHub Actions CI workflow (`.github/workflows/ci.yml`), issue forms, PR template, `SECURITY.md`, and `CODE_OF_CONDUCT.md`.
- Multi-user name/alias/same-surname ambiguity guardrails (`_resolve_member_candidate`, `_has_ambiguous_name_reference`, `_resolve_speaker_header_owner`) and 14-day calendar lookup table in `IngestGraph` & `PlannerGraph`.
- First-class immutable `user_id` identity with editable `@username` handles, mandatory Web UI email binding (`AuthScreen`), masked user directory search (`GET /api/v1/users/search`), and direct team member addition with optional `SHADOW` seat takeover (`POST /api/v1/scopes/{scope_id}/members/add-user`).
- Targeted `week_other_card_locked` contextual coaching animation (`WeekOtherCardDemo`) for repeated attempts to drag another member's locked task card.
- Scheme C logically-isolated System Administration console (`/admin` lazy-loaded React chunk with persistent left-rail ops navigation and slide-over user inspector drawer, `/api/v1/admin/*` Step-up Auth with HttpOnly `Strict` cookie scoped to `/api/v1/admin`, `ONCUE_ADMIN_ENABLED` toggle, filterable audit log, and `oncue admin` CLI rescue commands).
- Optional admin-controlled registration email verification switch (`email_verification_required`, gated cleanly on valid SMTP configuration) with real `smtplib` delivery (`SmtpEmailSender`), `/verify-email` link activation, and manual admin verified-status override.
- Top `FlexibleBacklogDock` (`clients/web/src/components/FlexibleBacklogDock.tsx`) mounted above `TimelineView` and `WeekGridView` across personal and team scopes with 1-click conflict-free scheduling (`排到此刻后`, `明天 10:00`) and completion.
- End-to-end pre-due `DUE_SOON` reminder pipeline: periodic `BackgroundDispatcher._scan_due_soon_tasks` honoring `due_soon_minutes`, quiet hours, and cooldown deduplication (`PendingNotification`), `due_soon_minutes` preference API support, and live OS/browser `Notification` popups + test controls (`desktopNotifications.ts`, `sse.ts`, `SettingsDialog.tsx`).
- Server-managed official LLM gateway & per-tier daily AI quota system (`0003_managed_llm_quota_and_reminders.sql`, `free` / `pro` / `unlimited` tiers, `429 AI_QUOTA_EXCEEDED`, `allow_user_byok` gate returning `403 USER_BYOK_DISABLED`), `/admin` `AI 模型与额度` settings tab (`POST /api/v1/admin/settings/test-llm`), and user `plan_tier` drawer selector.
- Reusable custom accessible `CueSelect` (`role="combobox"` / Radix Popover with keyboard navigation, status dots, avatar badges, and nested Radix Dialog compatibility) and `CueSegmented` (`role="radiogroup"`) primitives ([`CueSelect.tsx`](clients/web/src/components/ui/CueSelect.tsx), [`CueSegmented.tsx`](clients/web/src/components/ui/CueSegmented.tsx)), alongside tactile `.cue-field` inset input tokens and `.cue-inline-title` edit-cue styling ([`index.css`](clients/web/src/index.css)).

### Changed
- Redesigned [`InspectorDrawer.tsx`](clients/web/src/components/InspectorDrawer.tsx) and replaced every native browser `<select>` across Web Workspace and Admin Console (`Composer`, `SettingsDialog`, `InboxView`, `FactsView`, `ReviewPanel`, `AdminConsole`) with `CueSelect`, `CueSegmented`, and `.cue-field` affordances: replaced `+ 加一条` button clutter with numbered checklist rows plus an inline dashed `+` ghost input row (`输入新步骤，按 Enter 添加…`), tucked secondary destructive/workflow actions into the header `···` overflow menu, converted time-lock to a physical `role="switch"` latch alongside a single `标记完成` CTA, and moved `保存更改 (⌘S)` / `放弃` into a sticky contextual footer shown only on unsaved changes.
- Hidden personal BYOK API Key inputs in Web `SettingsDialog` when `allow_user_byok` is disabled (default hosted mode), replacing tab `"llm"` with an `AI 服务与额度` status & quota card and updating `Composer` unconfigured/quota prompts for admin vs regular users.
- Redesigned workspace visual identity with a cohesive **Studio Cue-Sheet** palette (`CueMark` SVG badge, warm alabaster `#F4F1EA` navigation rail with tactile elevated active pills and Cue Vermilion `#C84B31` accents, `.cue-paper-dots` auth/empty surfaces, `.cue-hard-lock-stripe` hard-lock block hatching, and warm obsidian toast notifications).
- Upgraded human-computer interaction across core scheduling views: continuous vertical time-cue rail with live chronological `此刻 HH:MM` needle and per-day quick-add trigger in `TimelineView`; hover-reveal quick-reschedule popover (`推迟 1 小时` / `今天 18:00` / `明天 10:00`), `canAcceptTask` action guard, and automatic `J/K` keyboard focus `scrollIntoView` in `TaskCardRow`; active slash-command indicator and `⌘↵` hint in `Composer`; quick-time preset chips, localized diff/audit labels, and `canAcceptTask` guard in `InspectorDrawer`; exact `-translate-y-1/2` `HH:MM` time needle and drag target day header highlight in `WeekGridView`; `@username` display in `CommandPalette` search results.
- Added wall-clock minute-aligned `此刻` FLIP spring animation (`<LayoutGroup>` + `NOW_CROSS_SPRING` + crossing halo pulse) in `TimelineView` so the live needle glides smoothly beneath cards as time advances, alongside `getTaskTimingStatus` (`进行中` / `已逾期` / `即将到期`), conflict-free `planSlotsAfterNow` scheduling in `dateUtils.ts`, and single/batch overdue recovery (`移至此刻后`, `顺延至此刻后`, `顺延至明天 10:00`, `转入弹性待办` with multi-task Undo) in `TaskCardRow`, `TimelineView`, and `App.tsx`.
- Added scalable `MemberFilterBar` (`clients/web/src/components/MemberFilterBar.tsx`) and `scopeFilter` space overflow popover (`App.tsx`) to cap inline filter pills at 6 members/spaces and provide searchable `更多成员` (by name, `@username`, alias, and `未认领席位`) / `更多空间` popovers for large teams.
- Fixed `TaskCardRow` right-side action alignment by moving the `快捷改期` popover trigger left of the fixed-width `min-w-[68px]` primary action button (keeping `展开右侧详情抽屉` flush right with zero hover shift), and widened the left time column to `sm:w-[112px]` to prevent left-edge clipping of `此刻 HH:MM` and time ranges.
- Replaced the warm beige/terracotta palette and legacy indigo UI chrome with OnCue's unified **Cool Slate & Deep Petrol Chronometer** visual system (`#F8FAFC` / `#F1F5F9` / `#0F172A` / `#0E7490`, `#0891B2` live cue needle, and rose `#BE123C` urgent/cancelled accents across `index.css`, `CueMark.tsx`, `dateUtils.ts`, and all workspace components).
- Streamlined `AppShell` chrome by removing the redundant `CUE` label and duplicate sidebar `?` button, keeping a single help trigger beside global search, removing the prominent header sign-out button and persistent sidebar `系统后台` button, and consolidating account settings, workspace/member management, conditional admin console entry, and `退出登录` into a bottom-left User Account Popover.
- Hardened `OpenAICompatibleLLMProvider` for reasoning models such as DeepSeek `deepseek-flash` (60s/30s timeouts, `reasoning_content` connection check handling, automatic `json_schema` structured fallback).
- Fixed `reconcile_draft_proposals()` to resolve `(anchor_date, anchor)` deterministically regardless of whether an LLM outputs `time_mode="FLEXIBLE"` or `"EXACT"`.
- Removed internal `user_id` exposure from user Account Settings (`SettingsDialog`) and `GET /api/v1/users/search`, tightened directory search to `UNIQUE`-indexed exact/prefix `@handle` and exact `email` matching (excluding disabled users and email-domain enumeration), and switched team member lookup-add to `target_username`.
- Removed persistent `演示` canvas buttons from `WeekGridView` and `ReviewPanel`, deferred first-visit `GestureCoach` auto-play until a draggable card exists, auto-retired coaching popovers after completion/timeout, and stripped shared-scope `"我"` static alias leakage across `AuthService` & `ContextBuilder`.
- Reorganized archived static prototype `oncue_ref.html` into [`docs/prototypes/oncue_ref.html`](docs/prototypes/oncue_ref.html) and root specification into [`docs/specs/spec.md`](docs/specs/spec.md).

### Fixed
- Fixed cross-scope `SHARED` link authorization in [`privacy.py`](backend/oncue/domain/rules/privacy.py) (`ensure_scope_access` / `ensure_task_readable`) to require actual membership in a `SHARED`-linked peer scope rather than allowing arbitrary non-members read access.
- Fixed cross-team rebalance privacy leaks by stripping all Team A fields (`viewer_role="team_b_initiator"`) in `POST /api/v1/me/rebalance` when called by Team B's initiator and blocking cross-team rebalance against overlapping `personal/` schedule tasks (`HardLockConflictError`).
- Fixed unscoped (`scope_id=None`) webhook delivery filtering in `HybridEventBus` so non-admin subscriptions only enqueue deliveries for scopes where the creator is a member or events targeting them directly.
- Fixed `TaskService` FSM and block-sync bugs: enforced target assignee/handoff authorization on `ACCEPT`, cleared/reassigned `global_time_blocks` on `HANDOFF` and `CANCEL`, automatically recovered `CONFLICT` tasks on conflict-free schedule updates, validated `next_duration_minutes` (`1..1440`), and propagated `fact_ack_versions` on `COMPLETE_AND_RELAY`.
- Fixed `ScheduleService` outgoing handoff routing in `get_my_inbox` (`pending_handoff_to` takes precedence over `assignee_id`) and added `@username` matching to `Cmd+K` search (`ScheduleService.search`).
- Fixed `suggest_free_slots` forward 30-minute boundary rounding (`10:00:15` rounds up to `10:30:00`) and `work_end_min=1440` boundary handling in [`time_resolver.py`](backend/oncue/domain/rules/time_resolver.py).
- Fixed topological ordering for diamond dependency graphs in `simulate_ripple` ([`dag.py`](backend/oncue/domain/rules/dag.py)) and UTC timestamp conversion + RFC 5545 escaping in `.ics` calendar exports.
- Fixed `InboxView` cross-team rebalance handoff candidate dropdown to query `rb.team_a_scope_id` instead of `rb.team_b_scope_id`, preventing guaranteed 422 handoff rejections.
- Fixed [`GestureCoach.tsx`](clients/web/src/components/GestureCoach.tsx) & [`ShortcutsModal.tsx`](clients/web/src/components/ShortcutsModal.tsx) help animations losing cursor/card translation on Windows systems with `prefers-reduced-motion: reduce` (`<MotionConfig reducedMotion="never">` scoped inside `GestureDemoScene`), synchronized shared `times` keyframes between `DemoCursor` (pointer arrow, grabbing hand, and vertical resize cursor states + Petrol click ripples) and dragged task cards on fixed `224 × 96` stages, and widened `ShortcutsModal` gallery tiles to prevent clipping.

---

## [0.1.0] - 2026-11-30

### Added
- **Deterministic Domain Kernel** (`backend/oncue/domain/`):
  - 6-state / 11-action Task FSM, acyclic DAG enforcement, hard AND convergent unlocking, `complete_and_relay`, ready substantive diff snapshots, and 5-second undo grace windows.
  - 4-scenario perspective matrix, work-preset schedule anchoring, sanitized availability radar (`HARD_LOCK` / `NEGOTIABLE`), ripple slack simulation, two-phase privacy-preserving `RebalanceTransaction`, and 3-tier isolation (`SHARED` / `SCOPED` / `FEDERATED`).
  - `CanonicalFact` pointer-referenced updates (`value_only` vs `semantic_definition` acknowledgment).
- **SQLite Infrastructure** (`backend/oncue/infra/`):
  - WAL + FTS5 storage backend, LangGraph `SqliteSaver` durable checkpoints, Fernet secret encryption, `scrypt` authentication, multi-session revocation, invite previews, and atomic `SHADOW -> ACTIVE` member claim.
- **LangGraph Orchestrator** (`backend/oncue/orchestrator/`):
  - `IngestGraph` (cold-archive search, chunked extraction, human interrupt review), `PlannerGraph` (`Plan -> Verify -> Fix`), and `NegotiationGraph` (multi-round `Command(resume=...)`).
- **Open Protocol API Gateway & SPI** (`backend/oncue/api/`, `backend/oncue/adapters/`):
  - FastAPI `/api/v1/*` with OpenAPI 3.1, RFC 7807 error responses, `ETag`/`If-Match`, `Idempotency-Key`, SSE streams with `Last-Event-ID`, HMAC-signed Webhooks, Federation Bridges, `.ics` feed, built-in MCP Server (stdio + HTTP JSON-RPC), and 6 `importlib.metadata` SPI groups.
- **React 19 Web Client** (`clients/web/`):
  - Unified account onboarding & settings dialog, Composer with CJK IME guards + `@` radar strip, Timeline, 7-day interactive Week Grid (drag/resize/ripple preview + multi-lane overlap layout), Status Board, Inspector Drawer, Inbox, Facts view, and keyboard-first shortcuts.
