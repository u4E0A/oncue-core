# Architecture, State Machine & Deterministic Core

OnCue separates semantic inference from deterministic state transitions across a strict four-layer dependency hierarchy.

---

## 1. Strict Four-Layer One-Way Dependencies

```mermaid
flowchart TB
    L4W["core/clients/web (React 19 + Motion)"]
    L4A["External Clients & Adapters (Webhooks · MCP · 8 Python SPIs)"]
    L3["core/backend/oncue/api/ (FastAPI Gateway · Principal Auth · RFC 7807 · SSE · MCP)"]
    L2["core/backend/oncue/orchestrator/ (LangGraph: Ingest, Planner, Negotiation)"]
    L1["core/backend/oncue/domain/ (Pure Python Kernel · Ports & Commercial SPI)"]
    Infra["core/backend/oncue/infra/ (SQLite/PG/MySQL · SQLCheckpointer · Local/S3 Blobs · Fernet · LLM)"]

    L4W --> L3
    L4A --> L3
    L3 -->|"Deterministic operations"| L1
    L3 -->|"AI workflows"| L2
    L2 --> L1
    Infra -.->|"implements ports"| L1
    Infra -.->|"injected into"| L3
    Infra -.->|"injected into"| L2
```

AST import boundaries are verified on every test run by [`core/backend/tests/test_architecture_boundaries.py`](../../core/backend/tests/test_architecture_boundaries.py):

- **`domain/`** has zero third-party runtime imports (`fastapi`, `pydantic`, `langgraph`, `langchain*`, `openai`, `httpx`, `sqlite3`, `psycopg`, `pymysql`, `boto3`). Services (including modular `domain/services/{admin,auth,task_actions}/` subpackages) depend strictly on pure Python `Protocol` ports in [`domain/ports.py`](../../core/backend/oncue/domain/ports.py) and [`domain/commercial.py`](../../core/backend/oncue/domain/commercial.py). Pure-stdlib localization lives under `domain/i18n/` (`locale.py`, `catalog.py`, `locales/`) using request-scoped `ContextVar` state.
- **`orchestrator/`** imports only `domain/` and `langgraph`—never database drivers or FastAPI router objects.
- **`api/`** translates HTTP/SSE/JSON-RPC inputs into `Principal` requests using modular `api/schemas/`, batched read hydration (`api/hydration.py`), and RFC 7807 `application/problem+json` error mapping.
- **`infra/`** provides concrete implementations for storage backends (`SQLiteStorageBackendFactory`, `PostgreSQLStorageBackendFactory`, `MySQLStorageBackendFactory`), shared SQL repositories & dialects (`infra/sql/`, including `organizations`, `ai_runs`, `ai_usage_ledger`, `bot_grants`), optional Redis multi-instance coordination (`ONCUE_REDIS_URL`, rejecting `sqlite` and `local` blobs), durable checkpoints (`SQLCheckpointer`), attachment storage (`LocalBlobStorage`, `S3BlobStorage`), outbound SSRF guards and `SlidingWindowRateLimiter` (`infra/net_guard.py`), LLM calls (`OpenAICompatibleLLMProvider`), encryption (`FernetSecretCipher`), and password hashing (`ScryptPasswordHasher`).

### Organizations, Resource Ownership & Bot Isolation (v0.4.0)

- **Lightweight organizations**: Users can belong to multiple organizations while each workspace belongs to at most one organization (`scopes.organization_id`). Organization admin roles do not imply workspace task access; admins explicitly join a workspace with dual org + workspace audit logs. High-risk operations (ownership transfer, adopt/detach, archive) verify `current_password` on the request without creating a parallel session system.
- **Resource ownership & AI ledger**: Every attachment stores `resource_owner_type` (`"user"` / `"organization"`) and `resource_owner_id` so each byte counts once. Independent-scope member exit automatically transfers uploaded attachments to the workspace owner (keeping `uploader_id`). AI usage aggregates by `(owner_type, owner_id, usage_date)` with `request_id`-keyed idempotent refund entries.
- **Three Bot kinds**: `personal`, `workspace`, and `organization` Bots enforce explicit workspace grants intersected with caller permissions across `ContextBuilder`, search, attachments, MCP, and SSE. Workspace and organization Bots cannot call `/me/*` or load creator BYOK keys; Personal Bot drafts require human confirmation on `POST /api/v1/runs/{run_id}/resume` (`BOT_SELF_APPROVAL_DENIED` on Bot self-approval) unless `allow_direct_write` is explicitly enabled.

---

## 2. Task Finite State Machine (6 States · 12 Actions)

```mermaid
stateDiagram-v2
    [*] --> PENDING_CONFIRM: create / extract (to other)
    [*] --> READY: create (to self, deps clear)
    [*] --> WAITING: create (unmet AND deps)

    PENDING_CONFIRM --> READY: accept (deps clear)
    PENDING_CONFIRM --> WAITING: accept (unmet deps)
    PENDING_CONFIRM --> CONFLICT: request_reschedule / decline
    PENDING_CONFIRM --> [*]: cancel (archived)

    WAITING --> READY: all depends_on DONE (5s undo grace)
    WAITING --> CONFLICT: request_reschedule
    WAITING --> [*]: cancel (archived)

    READY --> DONE: complete / complete_and_relay
    READY --> PENDING_CONFIRM: substantive edit (pending_diff)
    READY --> CONFLICT: hard overlap / request_reschedule / decline
    READY --> CANCELLED_NOTICE: cancel (notifies assignee)

    CONFLICT --> READY: accept / rebalance approved
    CONFLICT --> WAITING: accept (unmet deps)
    CONFLICT --> PENDING_CONFIRM: resolved draft diff

    DONE --> READY: undo_complete (within 5s grace)
    CANCELLED_NOTICE --> [*]: ack_cancel
```

### Key Deterministic Behaviors

- **Hard AND Convergence**: Tasks in `WAITING` stay blocked until every upstream dependency completes. Completing the last upstream dependency promotes downstream tasks to `READY` and queues notifications after a **5-second undo grace window** (`undo_complete` cancels unsent unlock cues within 5 seconds).
- **Substantive Edit Diff**: Editing `{title, checklist, deliverable, due_at, depends_on}` on a `READY` task transitions it back to `PENDING_CONFIRM` with an explicit `pending_diff` so assignees confirm changed requirements. Self-edits, personal spaces, unassigned tasks, and `SHADOW` member tasks are exempt from extra re-confirmation while still enforcing dependency and schedule rules; reassigning a task clears stale `pending_diff`.
- **Due-Soon Reminder Scope**: Ordinary due-soon reminders apply only to `EXACT` tasks with a non-null `due_at` in `READY` or `PENDING_CONFIRM` assigned to active non-shadow users (`WAITING`, `CONFLICT`, `DONE`, `CANCELLED_NOTICE`, `TBD`, `FLEXIBLE`, `UNASSIGNED`, and `SHADOW` are skipped; no separate flexible-window reminder scanner is implemented). Both server and client honor `due_soon_minutes` (`0` disables), quiet hours deferral, and per-task/user deduplication; invalidated pending reminders are cancelled on handoff/relay/reassignment/reschedule/close and re-validated right before dispatch.
- **Flat Relay (`complete_and_relay`)**: Marks the current task `DONE`, spawns the next handoff task depending on it, and rewires downstream consumers without nested subtask trees.
- **Workspace Governance, Direct Decline vs Structured Negotiation**: Workspaces enforce `OWNER > ADMIN > MEMBER` roles and `FLAT` / `HIERARCHICAL` governance rules controlling direct decline, assigning to other members, and cancelling a superior's task. `TaskAction.DECLINE` rejects an incoming handoff back to its sender or unassigns a task (`CONFLICT`) with an Inbox `direct_decline` notice; natural-language task negotiation remains a separate flow parsed via `"task_negotiation_parse"` + `reconcile_negotiation_proposal()` + `simulate_ripple()`.

---

## 3. Two-Phase Cross-Team Privacy Rebalance

When Team B schedules urgent work overlapping a member's negotiable Team A slot, neither team sees confidential titles or external workspace names:

```mermaid
sequenceDiagram
    participant TeamB as Team B Initiator
    participant Core as Domain Kernel & Bus
    participant Mediator as Shared Member (Inbox)
    participant TeamA as Team A Creator

    TeamB->>Core: GET /scopes/team-b/members/{uid}/radar
    Core-->>TeamB: (start_at, end_at, NEGOTIABLE) + free slots [zero titles/scopes]
    TeamB->>Core: POST /me/rebalance (urgent request)
    Core-->>Mediator: RebalanceTransaction (PENDING_USER) + Team A slack summary

    alt Mediator chooses defer to slot T
        Mediator->>Core: POST /rebalance/{id}/decide {decision: "defer"}
        Note over Core: Temporary slot reservation + AWAITING_TEAM_A
        Core-->>TeamA: Redacted request ("high-priority conflict; deferring to T keeps downstream intact")
        alt Team A approves
            TeamA->>Core: POST /rebalance/{id}/team-a-respond {decision: "approve"}
            Note over Core: Move Team A -> T, activate Team B -> READY (COMPLETED_DEFER)
        else Team A rejects or Mediator withdraws
            Note over Core: Atomic rollback to PENDING_USER + release temp lock
        end
    else Mediator chooses handoff / decline
        Mediator->>Core: POST /rebalance/{id}/decide {decision: "handoff" | "decline"}
    end
```

---

## 4. Multilingual Reconciliation, Width Limits & Prompts (`domain.rules.reconcile`)

Every LLM extraction passes through `reconcile_draft_proposals()` ([`core/backend/oncue/domain/rules/reconcile.py`](../../core/backend/oncue/domain/rules/reconcile.py)) before `interrupt()` or persistence:

1. **Structured Attribution & Deterministic Guards (`perspective.py`)**:
   - **Typed relation contract**: The LLM emits an explicit `assignee_relation` (`self`, `addressee`, `delegated_member`, `outsider`, `ambiguous`, `unspecified`) alongside candidate `user_id` or `"UNASSIGNED"` across Chinese, English, Japanese, and mixed-language inputs.
   - **Candidate resolution**: Unique `@mentions`, display names, handles, aliases, and unambiguous whitespace name tokens resolve to opaque `user_id` values.
   - **Member grounding**: In direct composer mode, a delegated member candidate is accepted only if that member's name, handle, alias, or unique surname token appears in the raw text; ungrounded names or unknown outsiders clamp to `UNASSIGNED`.
   - **Ambiguity guard (`has_ambiguous_name_reference`)**: When multiple members share a surname (e.g., `王伟` and `王磊`) or Latin given name (e.g., `Alex Chen` and `Alex Kim`), ambiguous references (`"小王"` / `"Alex"`) clamp to `UNASSIGNED`.
   - **Multi-speaker chat logs**: Speaker prefixes (`老陈:`, `Alex Chen 14:20:`, `佐藤健司:`) attribute first-person tasks line by line, clamping external speakers to `UNASSIGNED`.
2. **Display-Width Limits (`text_width.py`)**:
   - Titles enforce `MAX_TITLE_VISUAL_UNITS = 30` (`15` fullwidth CJK characters or `30` ASCII/Latin characters), and checklist items enforce `MAX_CHECKLIST_ITEM_VISUAL_UNITS = 50`.
3. **Schedule Anchors & Flexible Windows (`time_resolver.py`)**:
   - When `(anchor_date, anchor)` are present, `resolve_anchor_datetime()` computes timezone-aware timestamps from `UserPreferences` (`WORK_START`, `NOON`, `WORK_END`, `EVENING`).
   - Structured `flex_window_end` (`YYYY-MM-DD`) promotes `TBD` tasks to `FLEXIBLE`; invalid or stale dates (> 365 days) fall back safely to `TBD`.
4. **DB-Versioned Hot-Reloadable Prompt Templates (`domain/prompts.py`)**:
   - Built-in multilingual prompts live in [`domain/prompts.py`](../../core/backend/oncue/domain/prompts.py) and interpolate declared `{{var_name}}` placeholders safely (`render_prompt_template`).
   - Admins can inspect, update, test, and roll back all **8 prompt keys** (`ingest_extract`, `ingest_archive_plan`, `planner_generate`, `planner_fix`, `negotiation_options`, `task_negotiation_parse`, `task_negotiation_suggest`, `task_assign_suggest`) in `/admin` with immediate effect.
5. **Bounded `ContextBuilder` & Scope Isolation (`context_builder.py`)**:
   - Enforces `SHARED`, `SCOPED` (current workspace + sibling liaison + inherited parent facts), and `FEDERATED` (zero peer members/facts), packing active context within a 2,000-token budget.

---

## 5. Multi-Database Persistence, Blobs & Durable Checkpoints

- **Unit of Work & Transactions ([`infra/sql/uow.py`](../../core/backend/oncue/infra/sql/uow.py))**: `SQLUnitOfWork` binds all repositories to one connection, opens a transaction on the first write, exposes `current_uow_connection` for read-only extension queries without nested pool contention, commits explicitly, and rolls back pending work on context exit before releasing the connection.
- **Repositories ([`infra/sql/repositories/`](../../core/backend/oncue/infra/sql/repositories/))**: Each SQL repository implements one domain port and keeps its queries and row conversions self-contained, with shared conversions in `repositories/mapping.py`. Batched schedule/inbox hydration lives in `api/hydration.py` to avoid N+1 queries.
- **SQL Dialects & Migrations ([`infra/sql/dialect.py`](../../core/backend/oncue/infra/sql/dialect.py))**: SQLite uses WAL and FTS5 (migrations `0001`–`0012`). PostgreSQL and MySQL 8.0+ / MariaDB 10.6+ use connection pools and serialize migrations (`0001`–`0005`) via `pg_advisory_lock` and `GET_LOCK`, respectively.
- **Task Attachment Blobs (`infra/blob/`)**: Pluggable `LocalBlobStorage` (default) and `S3BlobStorage` (`boto3`) store binary task attachments outside SQL transaction locks.
- **Durable Runs & Graph Checkpoints**: Run metadata persists in the SQL `ai_runs` table, while `IngestGraph`, `PlannerGraph`, and `NegotiationGraph` persist checkpoints via `SQLCheckpointer` (using `langgraph-checkpoint-sqlite` on SQLite, or `lg_checkpoints` / `lg_checkpoint_writes` tables on PostgreSQL/MySQL) under thread keys `{run_id}:{graph_name}` for restart-safe `POST /api/v1/runs/{run_id}/resume`.
