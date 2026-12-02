<div align="center">

# OnCue

**Open-source dynamic task memo and deterministic schedule coordinator (`oncue-core`).**  
*Quiet by default. Surfaces a prompt only when dependencies unlock, schedules conflict, or human judgment is needed.*

[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-OpenAPI%203.1-009688?logo=fastapi&logoColor=white)](core/backend/oncue/api/app.py)
[![LangGraph](https://img.shields.io/badge/LangGraph-Durable%20Interrupts-1C3C3C)](core/backend/oncue/orchestrator/ingest_graph.py)
[![React 19](https://img.shields.io/badge/React-19%20%2B%20Motion-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![DB: SQLite · PostgreSQL · MySQL](https://img.shields.io/badge/DB-SQLite%20%C2%B7%20PostgreSQL%20%C2%B7%20MySQL-003B57)](docs/guides/deployment.md#2-database-backends-sqlite--postgresql--mysql--backups)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

</div>

---

## OnCue Ecosystem

- **`oncue-core`** (this repository, Apache-2.0): Standalone server runtime (FastAPI, LangGraph orchestrator, SQLite/PostgreSQL/MySQL persistence, Local/S3 blob storage, MCP server) and bundled React 19 Web workspace. Runs completely standalone with no quota limits.
- **[`oncue-client`](https://github.com/u4E0A/oncue-client)** (Apache-2.0): Cross-platform Flutter client for Android, iOS, Windows, and macOS connecting to any self-hosted or hosted OnCue instance.
- **Commercial / Enterprise Extensions** ([`extensions/README.md`](extensions/README.md)): Optional private packages loaded outside `core/` via the `oncue.extensions.commercial` Python SPI without modifying open-source core files.

---

## Why OnCue?

Team tasks start in chat threads, forwarded DMs, and long meeting notes, yet coordination still requires manual calendar entry and status chasing. Generic task trackers often break in multi-user teams due to unclear ownership, schedule collisions, or cross-team privacy exposure.

OnCue separates semantic parsing from deterministic scheduling:

- **Deterministic Domain Kernel**: Pure-Python services enforce Unicode visual-width card budgets (`<= 30` units for titles: `15` CJK or `30` Latin chars), multilingual perspective mapping (`self_composer`, `im_dm`, `pasted_dm_to_me`, `pasted_dm_from_me`, `group_chat`), shared-surname/first-name ambiguity clamping, timezone-aware work-preset resolution, DAG acyclicity with hard AND convergence, ripple slack simulation, sanitized availability radars, notification cooldown/quiet-hours suppression, and a 5-second undo grace window.
- **Bounded LangGraph Orchestration**: Three interrupt-safe graphs (`IngestGraph`, `PlannerGraph`, `NegotiationGraph`) handle multilingual text capture, goal breakdown, and schedule conflict resolution with database-versioned prompts.
- **Zero Mock Fallbacks**: Every deterministic workflow (task creation, Timeline/Week/Board views, drag-and-drop rescheduling, ripple checks, cross-team rebalance, attachments, SSE/Webhooks/MCP) works offline with no LLM configured. AI endpoints return `503 LLM_NOT_CONFIGURED` until a real endpoint is supplied.

---

## Core Capabilities

- **4-Element Task Cards & AI Capture**: Enforces concise verb-first titles (`<= 30` visual units), up to 3 execution steps (`<= 50` units each), deliverables/time modes (`指定时间` / `本周弹性` / `待定`), dependencies, linked project facts, and bidirectional source-span review.
- **Multilingual Perspective & Member Safety**: Supports Chinese, English, Japanese, and mixed text via schema-first `assignee_relation` (`self`, `addressee`, `delegated_member`, `outsider`, `ambiguous`, `unspecified`) plus deterministic member grounding and surname/given-name collision checks.
- **Workspace Governance, Direct Decline & Negotiation**: Workspaces support `OWNER` / `ADMIN` / `MEMBER` roles, `FLAT` / `HIERARCHICAL` governance presets, direct decline (`decline`), natural-language task negotiation (`/api/v1/tasks/{id}/negotiations/parse`), and two-tier assignment/negotiation suggestions (instant offline availability chips + optional on-demand AI candidates).
- **Global Timeline & Two-Phase Cross-Team Rebalance**: Team tasks default to negotiable (`可协商`) and toggle to locked (`已锁定`). Availability radars strip all `scope_id`, team name, and task title fields. Two-phase `RebalanceTransaction` coordination lets shared members resolve cross-team overlaps while keeping Team B details hidden from Team A.
- **Three-Tier Scope Isolation & Canonical Facts**: Scope links support `SHARED`, `SCOPED` (liaison handoff + inherited facts), and `FEDERATED` (contract bridge only). Tasks reference shared `CanonicalFact` records by ID; value updates sync automatically without LLMs, while semantic definition changes flag tasks for member confirmation.
- **Task Card Attachments (`local` / `boto3` S3 / MinIO)**: Upload, list, inline-preview (safe raster formats only), and download attachments per task with size/count limits (`ONCUE_ATTACHMENT_MAX_BYTES`, `ONCUE_ATTACHMENT_MAX_PER_TASK`), RFC 5987 `Content-Disposition`, `X-Content-Type-Options: nosniff`, and optional S3 SigV4 presigned redirects.
- **Persistent Notification Center & Pure SSE Sync**: Aggregates schedule alerts, assignments, handoffs, semantic fact updates, rebalance requests, and platform notices with category filters, unread badges, and real-time `"*"` SSE broadcasts (`/api/v1/me/events`).
- **Admin Operations (`/admin`)**: Step-up authenticated console for site settings (`public_base_url`, announcement banners, platform notification broadcasts, default timezone), provider model discovery, DB-versioned prompt editing/rollback (all 8 prompt keys), SQLite online hot backups, and dynamically revealed commercial tabs when an extension registers `billing_enabled=true`.
- **Open Protocol Surface**: Versioned REST API (`/api/v1/*`), OpenAPI 3.1 (`/api/v1/docs`), RFC 7807 `application/problem+json`, `ETag`/`If-Match`, `Idempotency-Key`, HMAC-SHA256 outbound webhooks, federation bridges, `.ics` calendar feed (`/api/v1/me/calendar.ics`), built-in MCP server (`oncue mcp` + `/api/v1/mcp`), and 8 Python `importlib.metadata` SPI groups.

---

## Architecture

`oncue-core` places all open-source backend and Web SPA code under `core/`, keeping [`extensions/`](extensions/README.md) as the integration boundary for external commercial extensions via `oncue.extensions.commercial`.

```mermaid
flowchart TB
    Web["core/clients/web<br/>React 19 · Code-Split Routes · TanStack Query · Motion"]
    Client["External Native Clients & Adapters<br/>oncue-client · Webhooks · Bridges · MCP · 8 Python SPIs"]
    API["core/backend/oncue/api/<br/>FastAPI Gateway · Principal Auth · RFC 7807 · SSE · MCP"]
    Orch["core/backend/oncue/orchestrator/<br/>LangGraph: IngestGraph · PlannerGraph · NegotiationGraph"]
    Domain["core/backend/oncue/domain/<br/>Pure Python Kernel · FSM (12 actions) · DAG · Radar · Ripple · Commercial SPI"]
    Infra["core/backend/oncue/infra/<br/>SQL (SQLite · PostgreSQL · MySQL) · SQLCheckpointer · Local/S3 Blobs · Fernet · LLM"]

    Web -->|"REST / SSE"| API
    Client -->|"REST / SSE / MCP / SPI"| API
    API -->|"Deterministic ops"| Domain
    API -->|"AI ingest / plan / rebalance"| Orch
    Orch -->|"Services & DomainTools"| Domain
    Infra -.->|"Ports (UnitOfWork, BlobStorage, LLMProvider, Cipher)"| API
    Infra -.->|"Checkpointer & LLMProvider"| Orch
```

Architecture import boundaries are enforced in CI by [`core/backend/tests/test_architecture_boundaries.py`](core/backend/tests/test_architecture_boundaries.py): `domain/` contains zero web, LangGraph, LLM SDK, or database driver imports, and `orchestrator/` never touches SQL drivers or HTTP objects directly.

| Graph | Purpose | Human Interrupt | Persistence |
| ----- | ------- | --------------- | ----------- |
| [`IngestGraph`](core/backend/oncue/orchestrator/ingest_graph.py) | Archive lookup loop, chunked extraction (`>2000` chars), `domain.reconcile()` clamp | `review_mode` / `staging_inbox` | `SQLCheckpointer` (`interrupt()`) |
| [`PlannerGraph`](core/backend/oncue/orchestrator/planner_graph.py) | Goal decomposition -> `verify_conflicts` -> `fix_conflicts` loop (max 3 passes) | `planner_dag` | `SQLCheckpointer` (`interrupt()`) |
| [`NegotiationGraph`](core/backend/oncue/orchestrator/negotiation_graph.py) | Member radar + ripple simulation -> privacy-preserving proposals | `negotiation_options` (`defer`/`handoff`/`decline`/`replan`) | `SQLCheckpointer` (`Command(resume=...)`) |

---

## Quick Start

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended, isolated in project-local `.venv/`)
- **Node.js** `>= 20` and `npm`

### 1. Local Source Install & Run

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

# Backend with dev tools and optional DB/S3 extras inside project-local .venv
python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"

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
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

# Backend with dev tools and optional DB/S3 extras inside project-local .venv
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev,all]"

# Frontend production bundle
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# Start unified HTTP + SSE + Web UI server (http://127.0.0.1:8000)
.\.venv\Scripts\python.exe -m oncue serve
```

</details>

*(Minimal runtime without PostgreSQL/MySQL/S3 extras uses `"core/backend"` only; `[databases]`, `[s3]`, `[postgres]`, `[mysql]`, and `[all]` install optional drivers cleanly inside `.venv/`.)*

Open `http://127.0.0.1:8000`. On a fresh database, OnCue guides you through registering the first admin user and initializes `personal/{user_id}` and a `default` workspace.

### 2. Container Deployment (Docker Compose)

```bash
# Default SQLite WAL container
docker compose up -d --build
curl -s http://127.0.0.1:8000/readyz

# Optional PostgreSQL / MySQL / MinIO stacks (change default passwords in env before production)
ONCUE_PG_PASSWORD=strong_password docker compose -f docker-compose.postgres.yml up -d --build
ONCUE_MYSQL_PASSWORD=strong_password ONCUE_MYSQL_ROOT_PASSWORD=root_pw docker compose -f docker-compose.mysql.yml up -d --build
ONCUE_S3_ACCESS_KEY_ID=oncueadmin ONCUE_S3_SECRET_ACCESS_KEY=strong_minio_pw docker compose -f docker-compose.minio.yml up -d --build
```

For Nginx/Caddy HTTPS + unbuffered SSE (`proxy_buffering off`), PostgreSQL/MySQL backups, and S3/MinIO setup, see [Container Deployment & Reverse Proxy Guide](docs/guides/deployment.md).

### 3. CLI Commands (`oncue`)

```bash
oncue serve [--host 127.0.0.1] [--port 8000]   # Start HTTP + SSE + Web UI + MCP server
oncue mcp [--token oc_pat_...]                # Start stdio MCP server
oncue admin grant|revoke <user>               # Grant/revoke instance admin role
oncue admin enable|disable <user>             # Enable/disable a user account
oncue admin verify-email <user>               # Manually mark email verified
oncue admin reset-password <user>             # Reset password and revoke active sessions
oncue admin registration open|invite_only|closed
oncue admin email-verification on|off
```

### 4. Frontend Hot-Reload Development (Optional)

Run the API on `:8000` (`oncue serve`) and Vite in a second terminal:

```bash
npm --prefix core/clients/web run dev
```

Open `http://127.0.0.1:5173`.

---

## BYOK LLM Providers & Reasoning Models

AI features activate when configured globally in `.env` or per account/instance via the UI (`/api/v1/admin/settings` or `/api/v1/me/llm-config`):

| Provider | Base URL Example | Model Example | Notes |
| -------- | ---------------- | ------------- | ----- |
| **DeepSeek** | `https://api.deepseek.com` | `deepseek-flash`, `deepseek-chat` | Handles `reasoning_content` connection checks and automatic JSON schema fallback |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4.1-mini` | Supports separate `extraction` / `planning` / `negotiation` models |
| **Ollama (local)** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`, `llama3.1` | Loopback hosts (`127.0.0.1`, `localhost`, `::1`) require no API key |
| **OpenRouter / vLLM** | OpenAI-compatible URL | Provider model ID | Standard Chat Completions + tool/schema output |

Stored API keys and webhook secrets are encrypted at rest with Fernet (`ONCUE_SECRET_KEY`, or `.data/.secret_key` auto-generated with `0600` permissions on first start).

---

## Configuration Reference

Copy [`.env.example`](.env.example) to `.env` to override defaults. All variables use the `ONCUE_` prefix ([`core/backend/oncue/infra/config.py`](core/backend/oncue/infra/config.py)):

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_DATA_DIR` | `.data` | Local state directory (`oncue.db`, `langgraph_checkpoints.db`, `blobs/`, `.secret_key`) |
| `ONCUE_SQLITE_FILENAME` | `oncue.db` | Primary domain SQLite database filename |
| `ONCUE_CHECKPOINTS_FILENAME` | `langgraph_checkpoints.db` | LangGraph `SqliteSaver` checkpoint filename |
| `ONCUE_DATABASE_URL` | `""` | Database DSN (`sqlite:///...`, `postgresql://...`, `mysql://...`; empty = local SQLite) |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | Pool size per process for PostgreSQL / MySQL |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | Pool checkout timeout in seconds for PostgreSQL / MySQL |
| `ONCUE_HOST` | `127.0.0.1` | Server bind host (`oncue serve --host` overrides) |
| `ONCUE_PORT` | `8000` | Server bind port (`oncue serve --port` overrides) |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | Default system clock and initial workspace IANA timezone |
| `ONCUE_SECRET_KEY` | *(auto-generated)* | Fernet key for encrypting stored BYOK API keys, SMTP secrets & webhook secrets |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Comma-separated CORS allowlist |
| `ONCUE_ADMIN_ENABLED` | `true` | Enable `/admin` and `/api/v1/admin/*` endpoints |
| `ONCUE_ADMIN_SESSION_TTL_MINUTES` | `30` | Step-up `/admin` cookie TTL in minutes (`5`–`480`) |
| `ONCUE_LLM_BASE_URL` | `""` | Optional global OpenAI-compatible base URL fallback |
| `ONCUE_LLM_API_KEY` | `""` | Optional global LLM API key fallback |
| `ONCUE_LLM_MODEL` | `""` | Optional global default extraction model |
| `ONCUE_LLM_PLANNING_MODEL` | `""` | Optional model override for `PlannerGraph` |
| `ONCUE_LLM_NEGOTIATION_MODEL` | `""` | Optional model override for `NegotiationGraph` |
| `ONCUE_STATIC_DIST_DIR` | `""` | Optional compiled SPA path (`/app/web-dist` in Docker) |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | Commercial AI quota gate when no commercial extension overrides it |
| `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED` | `true` | Enable loading packages registered under `oncue.extensions.commercial` |
| `ONCUE_BLOB_BACKEND` | `local` | Attachment storage backend (`local` filesystem or `s3` via `boto3`) |
| `ONCUE_BLOB_LOCAL_DIR` | `""` -> `<ONCUE_DATA_DIR>/blobs` | Local blob storage directory when `ONCUE_BLOB_BACKEND=local` |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` (`20 MiB`) | Max single attachment upload size (`1024`–`536870912`) |
| `ONCUE_ATTACHMENT_MAX_PER_TASK` | `20` | Max attachments per task card (`1`–`200`) |
| `ONCUE_S3_ENDPOINT_URL` | `""` | Custom S3 endpoint (e.g. `http://127.0.0.1:9000` for MinIO; empty for AWS S3) |
| `ONCUE_S3_PUBLIC_ENDPOINT_URL` | `""` | Browser-reachable endpoint used when signing `302` presigned download URLs |
| `ONCUE_S3_BUCKET` | `""` | Target bucket name (`ONCUE_BLOB_BACKEND=s3`) |
| `ONCUE_S3_REGION` | `us-east-1` | Bucket region (`s3v4` signing) |
| `ONCUE_S3_ACCESS_KEY_ID` / `ONCUE_S3_SECRET_ACCESS_KEY` | `""` | S3 credentials (optional when using IAM instance roles) |
| `ONCUE_S3_KEY_PREFIX` | `oncue` | Object key prefix (`<prefix>/tasks/<scope_hash>/YYYY/MM/<att_id>`) |
| `ONCUE_S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (`true` for MinIO, `false` for AWS virtual-hosted buckets) |
| `ONCUE_S3_PRESIGN_DOWNLOAD` | `false` | Stream proxy via backend (`false`) or `302` presigned URL redirect (`true`) |
| `ONCUE_S3_PRESIGN_TTL_SECONDS` | `300` | Presigned URL validity in seconds (`30`–`3600`) |
| `ONCUE_S3_AUTO_CREATE_BUCKET` | `false` | Create missing bucket automatically on startup |

---

## API, MCP & Plugin Quickstarts

Interactive OpenAPI docs run at `http://127.0.0.1:8000/api/v1/docs` (schema JSON at `/api/v1/openapi.json`).

### Built-in MCP Server (`oncue mcp` or `/api/v1/mcp`)

Create a Personal Access Token (`oc_pat_*`) in **设置 -> 开发者** and configure your MCP client:

```json
{
  "mcpServers": {
    "oncue": {
      "command": "<path-to-oncue-core>/.venv/bin/python",
      "args": ["-m", "oncue", "mcp", "--token", "oc_pat_your_token"],
      "cwd": "<path-to-oncue-core>"
    }
  }
}
```

### Python Plugin Discovery (8 SPI Entry-Point Groups)

Plugins register via `importlib.metadata` entry points in their own `pyproject.toml`:

`oncue.adapters.channel`, `oncue.adapters.llm`, `oncue.adapters.calendar`, `oncue.parsers.ingest`, `oncue.hooks.domain`, `oncue.storage.backend`, `oncue.storage.blob`, and `oncue.extensions.commercial`.

See [Python Plugin & Adapter Development](docs/guides/plugin-development.md) and [`extensions/README.md`](extensions/README.md).

---

## Testing & Quality Gates

All test doubles stay inside `core/backend/tests/` and `core/clients/web/tests/`.

```bash
# Backend lint, strict typing & offline L0–L3 test suite
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy --config-file core/backend/pyproject.toml core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm and not live_db and not live_s3" -v

# Frontend TypeScript check, Vitest suite & Vite production build
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

Optional live verification markers (`live_llm`, `live_db`, `live_s3`) are documented in [CONTRIBUTING.md](CONTRIBUTING.md#optional-live-integration-markers).

---

## Documentation

Browse the full documentation index at [docs/README.md](docs/README.md):

- **Current Guides**:
  - [Getting Started & Team Workflows](docs/guides/getting-started.md)
  - [Container Deployment & Reverse Proxy Guide](docs/guides/deployment.md)
  - [Architecture, FSM & Deterministic Core](docs/guides/architecture.md)
  - [REST API, SSE, Webhooks & MCP Integration Guide](docs/guides/api-and-integrations.md)
  - [Python Plugin & Adapter Development (SPI)](docs/guides/plugin-development.md)
  - [Commercial Extension SPI (`extensions/`)](extensions/README.md)
- **Historical Phase 1 Design Specifications (Archival Reference)**:
  - [docs/specs/spec.md](docs/specs/spec.md) · [extensibility-and-api.md](docs/specs/extensibility-and-api.md) · [hci-and-frontend.md](docs/specs/hci-and-frontend.md) · [engineering-and-testing.md](docs/specs/engineering-and-testing.md) · [prototypes/oncue_ref.html](docs/prototypes/oncue_ref.html)

---

## Roadmap

- **Current (`v0.1.0`)**: Open-Core layout (`core/` + `oncue.extensions.commercial` SPI), unified single/multi-user accounts (`ACTIVE`/`SHADOW`), SQLite / PostgreSQL / MySQL storage with native `SQLCheckpointer`, local & `boto3` S3/MinIO task attachments, LangGraph 3-graph orchestrator with DeepSeek/OpenAI/Ollama verification & model discovery, workspace governance/decline/negotiation + two-tier suggestions, Notification Center + SSE sync, React 19 code-split SPA + `GestureCoach`, Webhooks/ICS/MCP, and 8 Python SPI extension points.
- **Planned**: Distributed multi-worker SSE event bus, official IM channel adapters (Feishu/Slack/Discord), two-way CalDAV/Google Calendar sync adapters, and generated typed client SDKs from `/api/v1/openapi.json`.

---

## Contributing & Security

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.
- See [CHANGELOG.md](CHANGELOG.md) for release notes.
- Report security issues privately via [SECURITY.md](SECURITY.md) (GitHub Private Vulnerability Reporting).

## License

Released under the [Apache License 2.0](LICENSE).
