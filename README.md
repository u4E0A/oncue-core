<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img alt="OnCue" src="docs/assets/logo-light.svg" width="220" />
</picture>

**Self-hosted task coordination and deterministic team scheduling—turning scattered chats and notes into structured plans without exposing private calendars.**

[![CI](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml/badge.svg)](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/u4E0A/oncue-core?include_prereleases&label=Release)](https://github.com/u4E0A/oncue-core/releases)
[![Docker](https://img.shields.io/badge/Docker-u4e0a%2Foncue-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/u4e0a/oncue)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[Quick Start](#quick-start) · [Documentation](docs/README.md) · [Native Client](https://github.com/u4E0A/oncue-client) · [简体中文](README.zh-CN.md)

<br />
<img alt="OnCue workspace timeline" src="docs/assets/workspace-timeline.png" width="880" />
<br />
<table>
  <tr>
    <td align="center" width="33%">
      <img alt="7-Day Week Grid" src="docs/assets/workspace-week.png" width="280" /><br />
      <sub><b>7-Day Week Grid</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="Status Board" src="docs/assets/workspace-board.png" width="280" /><br />
      <sub><b>Status Board</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="Inbox &amp; Negotiations" src="docs/assets/workspace-inbox.png" width="280" /><br />
      <sub><b>Inbox &amp; Negotiations</b></sub>
    </td>
  </tr>
</table>

</div>

---

## Why OnCue?

- **Deterministic by default, AI when you want it**: Create, schedule, drag, reassign, and track tasks completely offline with zero LLM configured and zero fake fallbacks. Connect DeepSeek, OpenAI, or local Ollama anytime to parse messy chat threads or suggest conflict fixes.
- **Privacy-preserving cross-team scheduling**: Coordinate overlapping deadlines across multiple teams through shared busy/free availability—without exposing another team's task titles, assignees, or internal plans.
- **Dependency & conflict guardrails**: Reject circular task chains automatically, keep prerequisites ordered, preview downstream schedule impacts before saving edits, and undo accidental completions within 5 seconds.
- **Self-hosted & extensible**: Run one process with built-in SQLite and local disk, or scale out to PostgreSQL / MySQL, Amazon S3 / MinIO, outbound webhooks, `.ics` calendar feeds, and MCP tools.

---

## Key Features

- **Three synchronized views**: Switch between a daily Timeline (with a flexible weekly dock and live now line), a snap-to-grid 7-Day Week view, and a Status Board across personal and team workspaces.
- **Multilingual intake with ownership guardrails**: Capture tasks from pasted chat threads or direct notes in Chinese, English, or Japanese with built-in member disambiguation and source-text review before committing.
- **Structured team handoffs & negotiation**: Distinguish simple declines from reschedule or handoff proposals, backed by instant offline availability slots and optional AI suggestions.
- **Shared project facts & task attachments**: Link tasks to canonical project notes (auto-syncing routine value updates while flagging semantic edits for confirmation) and attach files safely on local disk or S3/MinIO.
- **Admin console & open protocols**: Manage site policies, runtime prompts, model discovery, and backups in `/admin`; integrate via OpenAPI `/api/v1`, live event sync, HMAC-SHA256 webhooks, MCP (`oncue mcp`), and Python plugin entry points.

---

## Quick Start

### Docker (Recommended)

Multi-architecture images (`linux/amd64`, `linux/arm64`) are published on Docker Hub (`u4e0a/oncue:latest`) and GHCR (`ghcr.io/u4e0a/oncue:latest`) with version-aligned release tags such as `:v0.1.1`:

```bash
docker run -d \
  --name oncue \
  --restart unless-stopped \
  -p 127.0.0.1:8000:8000 \
  -v oncue_data:/data \
  u4e0a/oncue:latest

curl -s http://127.0.0.1:8000/readyz
```

### Docker Compose

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core
docker compose pull
docker compose up -d
curl -s http://127.0.0.1:8000/readyz
```

Pin a release tag or GHCR mirror via `ONCUE_IMAGE=ghcr.io/u4e0a/oncue:v0.1.1`, or pass `--build` to compile from local source (`docker compose up -d --build`).

Open `http://127.0.0.1:8000` to create your first admin account and start your personal and default team workspaces. Optional PostgreSQL, MySQL, and MinIO stacks (`docker-compose.*.yml`) plus Nginx/Caddy HTTPS proxy guides live in [Container Deployment & Reverse Proxy](docs/guides/deployment.md).

### Local Source Install

<details>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

./.venv/bin/python -m oncue serve
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev,all]"
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

.\.venv\Scripts\python.exe -m oncue serve
```

</details>

Copy [`.env.example`](.env.example) to `.env` to customize ports, databases, S3 storage, or fallback LLM keys. Full variable and CLI options are documented in [Configuration & CLI Reference](docs/guides/configuration.md).

---

## Ecosystem

| Component | Repository / Path | Role |
| --------- | ----------------- | ---- |
| **Core Server & Web App** | **`oncue-core`** (`core/`) | Apache-2.0 backend API, orchestrator, and React 19 workspace—runs standalone with no quota caps |
| **Native Desktop & Mobile** | [`u4E0A/oncue-client`](https://github.com/u4E0A/oncue-client) | Apache-2.0 Flutter client for Android, iOS, Windows, and macOS |
| **Optional Extensions** | [`extensions/README.md`](extensions/README.md) | External Python SPI contract for optional add-ons without altering core source files |

---

## Documentation

Browse the full documentation index at [docs/README.md](docs/README.md):

- [Getting Started & Team Workflows](docs/guides/getting-started.md) — Local setup, member invites, work schedules, and BYOK LLM configuration
- [Configuration & CLI Reference](docs/guides/configuration.md) — Complete `ONCUE_*` environment variables, LLM defaults, and `oncue` CLI commands
- [Container Deployment & Reverse Proxy](docs/guides/deployment.md) — Docker Compose, PostgreSQL / MySQL / MinIO, backups, and Nginx/Caddy SSE setup
- [Architecture & Deterministic Core](docs/guides/architecture.md) — Four-layer boundaries, task lifecycle, cross-team rebalancing, and multi-DB persistence
- [REST API, Webhooks & MCP](docs/guides/api-and-integrations.md) — OpenAPI, auth tokens, SSE sync, HMAC webhooks, and built-in MCP server
- [Python Plugin Development](docs/guides/plugin-development.md) — Extending OnCue via 8 `importlib.metadata` SPI groups
- [Localization & Translation Guide](docs/guides/localization.md) — Adding new languages to the backend and Web UI, plural/placeholder rules, and verification

---

## Development & Contributing

```bash
# Backend lint, strict typing & offline test suite
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy --config-file core/backend/pyproject.toml core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm and not live_db and not live_s3" -v

# Frontend checks & production bundle
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.
- See [CHANGELOG.md](CHANGELOG.md) for release notes and [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## License

Released under the [Apache License 2.0](LICENSE).
