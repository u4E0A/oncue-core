# Architecture, State Machine & Deterministic Core

OnCue is designed around a strict boundary between **semantic inference** and **deterministic state transitions**. Understanding how the four layers interact makes it straightforward to extend adapters, add domain rules, or inspect graph checkpoints.

---

## 1. Strict Four-Layer One-Way Dependencies

```mermaid
flowchart TB
    L4W["clients/web (React 19 + Motion)"]
    L4A["adapters/ & Plugins (SPI / Webhooks / MCP)"]
    L3["api/ (FastAPI Gateway · Principal Auth · RFC 7807 · SSE)"]
    L2["orchestrator/ (LangGraph: Ingest, Planner, Negotiation)"]
    L1["domain/ (Pure Python Kernel · Ports Protocols)"]
    Infra["infra/ (SQLite WAL/FTS5 · SqliteSaver · Fernet · BYOK LLM)"]

    L4W --> L3
    L4A --> L3
    L3 -->|"~80% direct deterministic calls"| L1
    L3 -->|"~20% bounded AI runs"| L2
    L2 --> L1
    Infra -.->|"implements ports"| L1
    Infra -.->|"injected into"| L3
    Infra -.->|"injected into"| L2
```

Enforced by AST analysis in [`backend/tests/test_architecture_boundaries.py`](../../backend/tests/test_architecture_boundaries.py):

- **`domain/`** has **zero** third-party imports (`fastapi`, `pydantic`, `langgraph`, `langchain*`, `openai`, `httpx`, `sqlite3`). Every service depends exclusively on pure `Protocol` interfaces in [`domain/ports.py`](../../backend/oncue/domain/ports.py).
- **`orchestrator/`** imports only `domain/` and `langgraph`—never SQLite drivers or FastAPI router objects.
- **`api/`** translates HTTP/SSE/JSON-RPC inputs into `Principal` requests and maps `DomainError` subclasses into RFC 7807 `application/problem+json`.
- **`infra/`** supplies concrete implementations (`SQLiteStorageBackendFactory`, `ManagedSQLiteCheckpointer`, `OpenAICompatibleLLMProvider`, `FernetSecretCipher`, `ScryptPasswordHasher`).

---

## 2. Task Finite State Machine (6 States · 11 Actions)

```mermaid
stateDiagram-v2
    [*] --> PENDING_CONFIRM: create / extract (to other)
    [*] --> READY: create (to self, deps clear)
    [*] --> WAITING: create (unmet AND deps)

    PENDING_CONFIRM --> READY: accept (deps clear)
    PENDING_CONFIRM --> WAITING: accept (unmet deps)
    PENDING_CONFIRM --> CONFLICT: request_reschedule
    PENDING_CONFIRM --> [*]: cancel (archived)

    WAITING --> READY: all depends_on DONE (5s undo grace)
    WAITING --> CONFLICT: request_reschedule
    WAITING --> [*]: cancel (archived)

    READY --> DONE: complete / complete_and_relay
    READY --> PENDING_CONFIRM: substantive edit (pending_diff)
    READY --> CONFLICT: hard overlap / request_reschedule
    READY --> CANCELLED_NOTICE: cancel (notifies assignee)

    CONFLICT --> READY: accept / rebalance approved
    CONFLICT --> WAITING: accept (unmet deps)
    CONFLICT --> PENDING_CONFIRM: resolved draft diff

    DONE --> READY: undo_complete (within 5s grace)
    CANCELLED_NOTICE --> [*]: ack_cancel
```

### Key Deterministic Behaviors

- **Hard AND Convergence**: Tasks in `WAITING` never prematurely unlock when only 1 of 2 upstream dependencies completes. When the final upstream dependency finishes, the downstream task flips to `READY` and schedules notification delivery with a **5-second `Undo Grace Window`** (`undo_complete` cancels pending notification dispatch if triggered within 5s).
- **Substantive Edit Diff**: Editing `{title, checklist, deliverable, due_at, depends_on}` on a `READY` task transitions it back to `PENDING_CONFIRM` with an explicit field diff (`pending_diff`) so the assignee never executes silent requirement changes.
- **Flat Relay (`complete_and_relay`)**: Marks the current task `DONE`, spawns the handoff card depending on it, and rewires downstream consumers without deep sub-task trees.

---

## 3. Two-Phase Cross-Team Privacy Rebalance

When Team B schedules urgent work over a member's `NEGOTIABLE` Team A slot, neither team sees private titles or external team details:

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

## 4. Name, Perspective & Time Reconciliation (`domain.reconcile`)

Every LLM extraction passes through `reconcile_draft_proposals()` ([`backend/oncue/domain/rules/reconcile.py`](../../backend/oncue/domain/rules/reconcile.py)) before `interrupt()` or storage:

1. **Identity Normalization (`perspective.py`)**:
   - **Explicit `@mention`** matching a unique member name/alias wins deterministically.
   - **LLM Candidate Mapping (`_resolve_member_candidate`)**: Accepts either opaque `user_id`s or exact display names / scope-unique aliases (stripping `@` if echoed by the LLM).
   - **Shared-Surname / Alias Ambiguity Guard (`_has_ambiguous_name_reference`)**: If `王伟` (`前端小王`) and `王磊` (`测试小王`) share a scope and the slice mentions `"小王"` or `"老王"` without an exclusive full name/alias, candidate guesses are overridden and clamped to `UNASSIGNED`.
   - **Multi-Speaker Group Logs (`_resolve_speaker_header_owner`)**: First-person `"我"` in multi-line transcripts resolves against the line's speaker prefix across `full_raw_text`.
   - **Outsider Delegation Guard (`_match_delegated_member`)**: Explicit delegation to a person outside the workspace roster (`"让外部设计师..."`) clamps to `UNASSIGNED` instead of falling back to the speaker.
2. **Schedule Anchor Conversion (`time_resolver.py`)**:
   - Whenever `(anchor_date, anchor)` are present—even if the LLM marked `time_mode="FLEXIBLE"`—`resolve_anchor_datetime()` resolves exact timezone-aware timestamps from `UserPreferences` (`WORK_START`, `NOON`, `WORK_END`, `EVENING`).
   - Naive datetimes without tzinfo or dates stale by `> 365` days are safely downgraded to `TBD`.
3. **Bounded `ContextBuilder` & Tiered Isolation (`context_builder.py`)**:
   - Enforces `SHARED`, `SCOPED` (only current scope + sibling liaison + inherited parent facts), and `FEDERATED` (zero peer members/facts).
   - Packs `hot_tasks` deterministically within a strict **2,000-token** budget.

---

## 5. SQLite Storage & Durable LangGraph Checkpoints

- **SQLite Pragmas**: Every connection enables `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, and `busy_timeout = 5000`.
- **Full-Text Search**: `tasks_fts` FTS5 virtual table backs both user search (`/api/v1/me/search`) and `IngestGraph`'s on-demand archive tool loop.
- **Durable Interrupts**: `IngestGraph`, `PlannerGraph`, and `NegotiationGraph` persist state snapshots in `.data/langgraph_checkpoints.db` via `SqliteSaver`, surviving server restarts cleanly until `POST /api/v1/runs/{run_id}/resume`.
