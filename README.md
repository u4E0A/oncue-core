<div align="center">

# OnCue

**Open-source AI-native dynamic memo and deterministic schedule coordinator.**  
*Quiet by default. Surfaces a precision cue only when upstream blockers clear, calendars collide, or human judgment is needed.*

[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-OpenAPI%203.1-009688?logo=fastapi&logoColor=white)](core/backend/oncue/api/app.py)
[![LangGraph](https://img.shields.io/badge/LangGraph-Durable%20Interrupts-1C3C3C)](core/backend/oncue/orchestrator/ingest_graph.py)
[![React 19](https://img.shields.io/badge/React-19%20%2B%20Motion-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![SQLite WAL/FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-003B57?logo=sqlite&logoColor=white)](core/backend/oncue/infra/sqlite/migrations/0001_init.sql)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

</div>

---

## Table of Contents

- [Why OnCue?](#why-oncue)
- [Core Capabilities](#core-capabilities)
- [Architecture](#architecture)
- [Quick Start](#quick-start)
- [BYOK LLM Providers & Reasoning Models](#byok-llm-providers--reasoning-models)
- [Configuration Reference](#configuration-reference)
- [API, MCP & Plugin Quickstarts](#api-mcp--plugin-quickstarts)
- [Testing & Quality Gates](#testing--quality-gates)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Contributing & Security](#contributing--security)
- [License](#license)

---

## Why OnCue?

Team work originates in messy channels—chat threads, forwarded DMs, and multi-hour meeting transcripts—while execution still depends on brittle manual copy-paste into calendars or heavyweight issue trackers. Most "AI task apps" fail in real multi-user teams for three concrete reasons:

1. **Silent hallucinations on identity and time**: Guessing who `"你"` / `"老王"` refers to, or hallucinating `"before work ends"` as `18:00` when a developer works `10:00–20:00`, corrupts trust immediately.
2. **Privacy leakage across teams**: Checking a collaborator's availability shouldn't leak their hospital appointment (`personal/`) or confidential tasks from another team (`FEDERATED` / `SCOPED`).
3. **Fake/mock degradation & black-box scoring**: Hiding LLM failures behind hardcoded keyword fallbacks or opaque notification priority scores makes team state unpredictable.

OnCue separates **semantic work (~20%)** from **deterministic coordination (~80%)**:

- **Neuro-Symbolic Multilingual Semantics (`~20%`) & Deterministic Invariants (`~80%`)**: Prompt policies and semantic schemas (`assignee_relation`, `flex_window_end`, `detected_intent`, on-demand `tool_requests`) generalize naturally across Chinese, English, Japanese, and code-switched inputs, backed by SQLite-versioned hot-reloadable prompt templates (`/admin` `Prompt 策略` tab).
- **A pure-Python domain kernel guarantees all invariants**: Schema-First identity validation, 4-scenario perspective matrix, shared-surname / shared-first-name ambiguity clamping, Unicode visual-width budgets (`30` units for titles = `15` CJK / `30` Latin chars), timezone-aware work-preset resolution, DAG acyclicity + hard AND unlocking, ripple slack simulation, sanitized availability radars, cooldown/quiet-hours suppression, and 5-second undo grace windows.
- **Zero mock code in production**: If no BYOK model is configured, every deterministic capability works offline while AI endpoints fail explicitly with `503 LLM_NOT_CONFIGURED`.

---

## Core Capabilities

### 1. Compact 4-Element Cards & Bidirectional Traceability
Every extracted or created task card enforces a scannable 4-element visual budget (`title <= 30` visual units = `15` CJK / `30` Latin chars verb-first in the user's input language, `<= 3` checklist items `<= 50` visual units, deliverable + time mode, dependencies + facts + `<= 2` ghost slots). Captures use on-demand `tool_requests` or `>2000`-char Map-Reduce chunking in `IngestGraph` before interactive review in `ReviewPanel` / `StagingModal` with bidirectional source-span highlighting.

### 2. Multilingual Schema-First Name & Perspective Alignment
- **4-Scenario Perspective Matrix** (`self_composer`, `im_dm`, `pasted_dm_to_me`, `pasted_dm_from_me`, `group_chat`): Detects 2nd-person pronouns across Chinese/English/Japanese (`你`/`you`/`あなた`) and maps ownership deterministically using explicit `PerspectiveMeta`.
- **Schema-First Attribution & Ambiguity Safety Net**: LLMs emit semantic `assignee_relation` (`self`, `addressee`, `delegated_member`, `outsider`, `ambiguous`, `unspecified`) rather than relying on fragile language-specific regexes. Unique `@mentions`, display names, handles, aliases, and grounded member tokens resolve to opaque `user_id`s; external outsiders, shared CJK surnames (`小王`), and colliding Latin first names (`Alex Chen` & `Alex Kim`) deterministically clamp to `UNASSIGNED`.
- **DB-Versioned Prompt Management, Notification Center & Site Operations (`/admin`)**: Admins can inspect, update, test, and roll back all 8 system prompt templates in SQLite (`prompt_templates` + `/api/v1/admin/prompts/*`), discover provider models dynamically (`/api/v1/admin/settings/llm-models`, `/api/v1/me/llm-config/models` with manual fallback), configure custom domain (`public_base_url`), branding/banner (with optional notification broadcast)/ICP/default timezone (`站点设置`), push standalone platform notifications (`POST /api/v1/admin/notifications/broadcast`), and download 1-click WAL-safe SQLite hot backups (`GET /api/v1/admin/backup`). Quota limits remain disabled by default (`ONCUE_QUOTA_ENFORCEMENT_ENABLED=false`) and commercial billing/tiers plug in cleanly outside the open-source core via `oncue.extensions.commercial`.
- **Team Governance, Direct Decline, Structured Bargaining & Two-Tier Smart Recommendations**: Workspaces support `OWNER > ADMIN > MEMBER` roles with configurable `FLAT` (peer collaboration) or `HIERARCHICAL` (chain-of-command) presets plus granular switches (`allow_subordinate_direct_decline`, `allow_member_assign_others`, `allow_subordinate_cancel_superior_task`). **Direct Decline (`decline`)** and **AI-Assisted Task Bargaining (`/tasks/{id}/negotiations/parse`)** remain separate workflows. Both task assignment (`Quick Create`) and negotiation/decline dialogs provide **Two-Tier Smart Recommendations**: instant Layer 1 deterministic chips (computed offline from member availability radars, workloads, and common reasons that populate full forms in 1 click) plus optional Layer 2 on-demand AI semantic candidates (`/suggestions/ai`).
- **Persistent Notification Center & Pure Async SSE Sync**: Top-bar notification bell (`NotificationBell` + `user_notifications` table) aggregates schedule alerts (due-soon cues, task assignments, handoffs, cancellations, fact semantic updates, rebalance requests), platform announcements, and security notices with category filters, detail inspection, one-click mark-all-read, and real-time `"*"` SSE broadcast synchronization (`instance.settings_updated`, `notification.created`) without manual polling.
- **Speaker-Header Attribution**: Multi-speaker chat transcripts (`老陈: 我周五...`) preserve speaker identity per line across full raw logs.
- **Deterministic Schedule Anchors**: Anchors (`WORK_START`, `NOON`, `WORK_END`, `EVENING`) resolve against each assignee's personal `UserPreferences` (`STANDARD_9_18`, `DEV_10_20`, or `CUSTOM`) and IANA timezone.

### 3. Global Availability Bus & Two-Phase Cross-Team Rebalance
- Each user holds one unified global timeline aggregating `personal/{user_id}` commitments, accepted team tasks, and external calendar busy blocks.
- Team tasks default to `NEGOTIABLE`; one click toggles `HARD_LOCK`.
- Availability radars (`GET /api/v1/scopes/{scope_id}/members/{uid}/radar`) strip all scope IDs, team names, and task titles, returning only `(start_at, end_at, rigidity)` + computed free openings.
- When Team B overlaps a `NEGOTIABLE` Team A slot, the shared member resolves a **two-phase `RebalanceTransaction`** (`defer`, `handoff`, or `decline`) with atomic lock reservation, Team A privacy blinders ("due to high-priority conflict", zero Team B leakage), one-click withdrawal, and rollback on rejection.

### 4. Three-Tier Scope Isolation & Pointer-Referenced Canonical Facts
- Links between scopes use three hard boundaries: **`SHARED`** (shared roster, tasks, and facts), **`SCOPED`** (isolated internals; liaison handoff + inherited parent facts only), and **`FEDERATED`** (contract bridge only; zero member/radar visibility).
- Tasks reference `CanonicalFact` IDs rather than copying values. Updating a fact (`value_only`) syncs all cards without calling an LLM; changing semantics (`semantic_definition`) increments `semantic_version` and flags referencing cards for explicit human acknowledgment.

### 5. Unified Solo-to-Team Auth & Animated HCI Web Client
- Single unified auth lifecycle (`scrypt` password hashing, multi-device session revocation, `?invite=` preview + atomic `SHADOW -> ACTIVE` task claim). Solo users start immediately with zero configuration and can assign pending work to virtual `SHADOW` seats until teammates join.
- React 19 + TypeScript + Motion client with Timeline, 7-Day Week Grid (15-min drag/resize snap + 200ms debounced ripple preview), Status Board, CJK IME composition protection, 5-second undo-grace toasts (`Ctrl+Z`), and **animated `GestureCoach`** micro-demos that auto-replay on repeated unsuccessful gestures.

### 6. Headless Protocol & Extensibility Surface
- Versioned REST API (`/api/v1/*`) with OpenAPI 3.1 + Swagger UI (`/api/v1/docs`)
- RFC 7807 Problem Details (`application/problem+json`) with `X-Request-ID` tracing
- `ETag` / `If-Match` optimistic locking & `Idempotency-Key` request deduplication
- Real-time SSE (`/api/v1/me/events`, `/api/v1/scopes/{scope_id}/events`) with `Last-Event-ID` replay
- Outbound Webhooks with HMAC-SHA256 signatures (`X-OnCue-Signature-256`) and delivery replay
- Built-in MCP Server (stdio via `oncue mcp` and HTTP JSON-RPC via `POST /api/v1/mcp`)
- Read-only iCalendar feed (`/api/v1/me/calendar.ics`) & 8 Python `importlib.metadata` SPI groups (including out-of-core `oncue.extensions.commercial` billing SPI under [`extensions/README.md`](extensions/README.md))
- Pluggable database runtime via `ONCUE_DATABASE_URL` (`sqlite`, `postgresql`, `mysql` registered under `oncue.storage.backend`) with pooled PostgreSQL & MySQL drivers and native SQL LangGraph checkpointing (`pip install -e "core/backend[databases]"`)
- Task card binary attachments (`local` filesystem default or AWS S3 / MinIO via standard `boto3`, registered under `oncue.storage.blob`; install `pip install -e "core/backend[s3]"` or `[all]`)

---

## Architecture

Open-Core workspace separation: **`core/backend`** + **`core/clients/web`** host the MIT-licensed open-source runtime, while **`extensions/`** defines optional commercial/proprietary add-ons (payment channels, paid plans, billing UI) plugged in at runtime via `oncue.extensions.commercial`.

```mermaid
flowchart TB
    Web["core/clients/web<br/>React 19 · Code-Split Routes · TanStack Query · Motion"]
    Adapters["adapters/ & extensions/<br/>Webhooks · Bridges · MCP · 7 Python SPIs (incl. Commercial SPI)"]
    API["core/backend/oncue/api/<br/>FastAPI Gateway · Auth · RFC 7807 · SSE · MCP"]
    Orch["core/backend/oncue/orchestrator/<br/>LangGraph: IngestGraph · PlannerGraph · NegotiationGraph"]
    Domain["core/backend/oncue/domain/<br/>Pure Python Kernel (~80% direct deterministic path)<br/>FSM · DAG · Perspective · Radar · Ripple · Commercial SPI"]
    Infra["core/backend/oncue/infra/<br/>SQLite WAL/FTS5 · SqliteSaver · Fernet · BYOK & Managed LLM"]

    Web -->|"REST / SSE"| API
    Adapters -->|"REST / MCP / SPI"| API
    API -->|"~80% deterministic ops"| Domain
    API -->|"~20% semantic / plan / rebalance"| Orch
    Orch -->|"Services & DomainTools"| Domain
    Infra -.->|"DI Protocols (UnitOfWork, LLMProvider, Cipher)"| API
    Infra -.->|"Checkpointer & LLMProvider"| Orch
```

*Dependency inversion & AST enforcement*: `core/backend/tests/test_architecture_boundaries.py` statically parses imports across the package on every test run to guarantee that `domain/` imports zero web, LLM, LangGraph, or SQLite dependencies, and `orchestrator/` never touches SQLite or HTTP primitives directly.

| Graph | Purpose | Human Interrupt Point | Persistence |
| ----- | ----- | ----- | ----- |
| [`IngestGraph`](core/backend/oncue/orchestrator/ingest_graph.py) | Archive tool lookup, chunked extraction (`>2000` chars), `domain.reconcile()` clamp | `review_mode` / `staging_inbox` | `SqliteSaver` (`interrupt()`) |
| [`PlannerGraph`](core/backend/oncue/orchestrator/planner_graph.py) | Goal decomposition -> `verify_conflicts` -> `fix_conflicts` loop (max 3 fixes) | `planner_dag` | `SqliteSaver` (`interrupt()`) |
| [`NegotiationGraph`](core/backend/oncue/orchestrator/negotiation_graph.py) | Member radar + ripple simulation -> privacy-safe mediation proposals | `negotiation_options` (`defer`/`handoff`/`decline`/`replan`) | `SqliteSaver` (`Command(resume=...)`) |

---

## Quick Start

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended; strictly isolated in project-local `.venv/`)
- **Node.js** `>= 20` and `npm`

### 1. Clone, Install & Build

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
git clone <your-fork-or-repo-url> OnCue
cd OnCue

# Backend (project-local .venv)
python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev]"

# Frontend production bundle (served automatically by `oncue serve`)
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# Start unified HTTP + SSE + Web UI server (http://127.0.0.1:8000)
./.venv/bin/python -m oncue serve
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
git clone <your-fork-or-repo-url> OnCue
cd OnCue

# Backend (project-local .venv)
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev]"

# Frontend production bundle
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# Start unified HTTP + SSE + Web UI server (http://127.0.0.1:8000)
.\.venv\Scripts\python.exe -m oncue serve
```

</details>

Open `http://127.0.0.1:8000` in your browser. On a fresh `.data/oncue.db`, OnCue guides you to register the first user (automatically creating `personal/{user_id}` and a `default` shared workspace).

### 2. Container Deployment (Docker Compose) & Reverse Proxy

```bash
docker compose up -d --build
curl -s http://127.0.0.1:8000/healthz
```

For production HTTPS + unbuffered SSE (`proxy_buffering off`, `X-Forwarded-Proto`) with **Nginx** or **Caddy**, volume backups, and container environment options, see [Container Deployment & Reverse Proxy Guide](docs/guides/deployment.md).

### 3. Frontend Hot-Reload Development Mode (Optional)

Run the backend API on `:8000` (`./.venv/bin/python -m oncue serve`) and start Vite dev server in a second terminal:

```bash
npm --prefix core/clients/web run dev
```

Visit `http://127.0.0.1:5173` (CORS is preconfigured for `127.0.0.1:5173` and `localhost:5173`).

---

## BYOK LLM Providers & Reasoning Models

OnCue never bundles mock LLM outputs. AI orchestration activates as soon as an API endpoint is configured either globally via `.env` or per user in **Settings -> AI Model Configuration** (`/api/v1/me/llm-config`):

| Provider | Base URL Example | Model Example | Notes |
| ----- | ----- | ----- | ----- |
| **DeepSeek** | `https://api.deepseek.com` | `deepseek-flash`, `deepseek-chat` | Tested with `deepseek-flash` reasoning model (`reasoning_content` handled in connection tests; automatic `json_schema` fallback) |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4.1-mini` | Role-split supported (`extraction` / `planning` / `negotiation`) |
| **Ollama (local)** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`, `llama3.1` | Loopback hosts (`127.0.0.1`, `localhost`, `::1`) require no API key |
| **OpenRouter / vLLM** | Custom OpenAI-compatible URL | Provider-specific model ID | Standard Chat Completions + tool/schema output |

Stored per-user API keys are encrypted at rest with Fernet (`ONCUE_SECRET_KEY`, or `.data/.secret_key` auto-generated with `0600` permissions on first boot).

---

## Configuration Reference

Copy [`.env.example`](.env.example) to `.env` when overriding defaults. All settings use the `ONCUE_` prefix via Pydantic Settings ([`core/backend/oncue/infra/config.py`](core/backend/oncue/infra/config.py)):

| Variable | Default | Description |
| ----- | ----- | ----- |
| `ONCUE_DATA_DIR` | `.data` | Local directory storing `oncue.db`, `langgraph_checkpoints.db`, and `.secret_key` |
| `ONCUE_DATABASE_URL` | `""` | Optional database DSN (`sqlite:///...`, `postgresql://...`, `mysql://...`; empty = local SQLite WAL) |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | Connection pool size for PostgreSQL / MySQL backends |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | Pool checkout timeout in seconds for PostgreSQL / MySQL |
| `ONCUE_SQLITE_FILENAME` | `oncue.db` | Primary domain SQLite database filename (WAL + FTS5) |
| `ONCUE_CHECKPOINTS_FILENAME` | `langgraph_checkpoints.db` | LangGraph `SqliteSaver` checkpoint database filename |
| `ONCUE_HOST` | `127.0.0.1` | Server bind host (`oncue serve --host` overrides) |
| `ONCUE_PORT` | `8000` | Server bind port (`oncue serve --port` overrides) |
| `ONCUE_SECRET_KEY` | *(auto-generated)* | Fernet key for encrypting stored BYOK API keys and webhook signing secrets |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Comma-separated allowed CORS origins |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | Default system clock & fallback scope IANA timezone |
| `ONCUE_LLM_BASE_URL` | `""` | Optional global OpenAI-compatible base URL fallback |
| `ONCUE_LLM_API_KEY` | `""` | Optional global LLM API key fallback |
| `ONCUE_LLM_MODEL` | `""` | Optional global extraction model name |
| `ONCUE_LLM_PLANNING_MODEL` | `""` | Optional override model for `PlannerGraph` |
| `ONCUE_LLM_NEGOTIATION_MODEL` | `""` | Optional override model for `NegotiationGraph` |
| `ONCUE_STATIC_DIST_DIR` | `""` | Optional explicit path to compiled SPA assets (`/app/web-dist` in Docker) |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | Opt-in commercial per-tier AI quota enforcement (`false` = unlimited) |
| `ONCUE_BLOB_BACKEND` | `local` | Task attachment storage backend (`local` filesystem or `s3` via `boto3`) |
| `ONCUE_BLOB_LOCAL_DIR` | `""` -> `<ONCUE_DATA_DIR>/blobs` | Local blob storage directory when `ONCUE_BLOB_BACKEND=local` |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` | Max size per task attachment (`20 MiB`; returns `413 ATTACHMENT_TOO_LARGE` when exceeded) |
| `ONCUE_S3_ENDPOINT_URL` / `ONCUE_S3_BUCKET` | `""` | S3-compatible endpoint (MinIO / R2 / AWS S3) and bucket name (`[s3]` or `[all]` extra) |

---

## API, MCP & Plugin Quickstarts

Interactive OpenAPI docs are available at `http://127.0.0.1:8000/api/v1/docs` (schema JSON at `/api/v1/openapi.json`).

### Deterministic Task Creation via REST (`Idempotency-Key` + `ETag`)

```bash
curl -X POST http://127.0.0.1:8000/api/v1/scopes/default/tasks \
  -H "Authorization: Bearer oc_pat_your_token" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: deploy-check-20261203" \
  -d '{
    "title": "验证发布环境",
    "checklist": ["核对环境变量", "检查健康探针"],
    "due_at": "2026-12-03T18:00:00+08:00",
    "time_mode": "EXACT"
  }'
```

### Built-in MCP Server (stdio or HTTP JSON-RPC)

Add OnCue to Cursor, Claude Desktop, or Antigravity via stdio (`--token` or `ONCUE_TOKEN` with an `oc_pat_*` created in **Settings -> Developer**):

```json
{
  "mcpServers": {
    "oncue": {
      "command": "/path/to/OnCue/.venv/bin/python",
      "args": ["-m", "oncue", "mcp", "--token", "oc_pat_your_token"],
      "cwd": "/path/to/OnCue"
    }
  }
}
```

Or target HTTP JSON-RPC directly at `POST http://127.0.0.1:8000/api/v1/mcp`. See [docs/guides/api-and-integrations.md](docs/guides/api-and-integrations.md) for all 8 MCP tools and 3 resources.

### Python Plugin Discovery (7 SPI Entry-Point Groups)

Third-party and commercial extension packages register adapters in `pyproject.toml` without patching OnCue core:

```toml
[project.entry-points."oncue.parsers.ingest"]
feishu_minutes = "my_oncue_plugin.parsers:FeishuMinutesParser"
```

Supported groups: `oncue.adapters.channel`, `oncue.adapters.llm`, `oncue.adapters.calendar`, `oncue.parsers.ingest`, `oncue.hooks.domain`, `oncue.storage.backend`, and `oncue.extensions.commercial` (`BillingProvider` / `CommercialExtension`, see [`extensions/README.md`](extensions/README.md)). See [docs/guides/plugin-development.md](docs/guides/plugin-development.md).

---

## Testing & Quality Gates

All test doubles stay strictly inside `core/backend/tests/` and `core/clients/web/tests/`.

```bash
# Backend lint, strict typing, AST layer gates & offline domain/API/graph suite
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm" -v

# Frontend typecheck, Vitest suite & production bundle
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

Optional live BYOK LLM verification (requires explicit env vars at runtime; never commit keys):

```bash
ONCUE_TEST_LLM_BASE_URL=https://api.deepseek.com \
ONCUE_TEST_LLM_MODEL=deepseek-flash \
ONCUE_TEST_LLM_API_KEY=sk-your-key \
./.venv/bin/python -m pytest core/backend/tests -m live_llm -v -s
```

---

## Documentation

Browse the full documentation hub at [docs/README.md](docs/README.md):

- **Developer & Operator Guides**:
  - [Getting Started & Team Workflows](docs/guides/getting-started.md)
  - [Architecture, FSM & Deterministic Core](docs/guides/architecture.md)
  - [REST API, SSE, Webhooks & MCP Guide](docs/guides/api-and-integrations.md)
  - [Python Plugin & Adapter Development (SPI)](docs/guides/plugin-development.md)
- **Authoritative Specifications**:
  - [SPEC v2.0 — Core Model & System Overview](docs/specs/spec.md)
  - [Extensibility, Open API & SPI Contracts](docs/specs/extensibility-and-api.md)
  - [HCI, Motion & Frontend Engineering Standard](docs/specs/hci-and-frontend.md)
  - [Engineering Constraints & Zero-Mock Test Standard](docs/specs/engineering-and-testing.md)
- **Archived Visual Baseline**: [docs/prototypes/oncue_ref.html](docs/prototypes/oncue_ref.html)

---

## Roadmap

- **Phase 1 (Current — v0.1.x)**: Open-Core workspace layout (`core/` + `extensions/` Commercial SPI), unified single/multi-user accounts (`ACTIVE`/`SHADOW`), SQLite WAL + FTS5 + `SqliteSaver`, LangGraph 3-graph orchestrator with live DeepSeek/OpenAI/Ollama verification & model list discovery, persistent Notification Center (`NotificationBell` + pure SSE sync), React 19 code-split SPA + animated `GestureCoach`, SSE/Webhooks/ICS/MCP, and 7 Python SPI extension points.
- **Phase 2 (Planned)**: Pluggable PostgreSQL `StorageBackendFactory` + distributed checkpointer/event bus, official IM channel adapters (Feishu/Slack/Discord), two-way CalDAV/Google Calendar sync adapters, and standalone SDK packaging from `/api/v1/openapi.json`.

---

## Contributing & Security

- Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.
- See [CHANGELOG.md](CHANGELOG.md) for release history.
- Please report security vulnerabilities privately as outlined in [SECURITY.md](SECURITY.md).

## License

Released under the [MIT License](LICENSE).
