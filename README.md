<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img alt="OnCue" src="docs/assets/logo-light.svg" width="220" />
</picture>

**Self-hosted task coordination and deterministic team scheduling. Turn chats and meeting notes into clear plans without exposing private calendars.**

[![CI](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml/badge.svg)](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/u4E0A/oncue-core?include_prereleases&label=Release)](https://github.com/u4E0A/oncue-core/releases)
[![Docker](https://img.shields.io/badge/Docker-u4e0a%2Foncue-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/u4e0a/oncue)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[Quick Start](#quick-start) · [Documentation](docs/README.md) · [Native Client](https://github.com/u4E0A/oncue-client) · [简体中文](README.zh-CN.md)

<br />
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/workspace-timeline-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/en/workspace-timeline-light.png" />
  <img alt="OnCue workspace timeline" src="docs/assets/en/workspace-timeline-light.png" width="880" />
</picture>
<br />
<table>
  <tr>
    <td align="center" width="33%">
      <img alt="7-Day Week Grid" src="docs/assets/en/workspace-week.png" width="280" /><br />
      <sub><b>7-Day Week Grid</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="Status Board" src="docs/assets/en/workspace-board.png" width="280" /><br />
      <sub><b>Status Board</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="Inbox &amp; Negotiations" src="docs/assets/en/workspace-inbox.png" width="280" /><br />
      <sub><b>Inbox &amp; Negotiations</b></sub>
    </td>
  </tr>
</table>

</div>

---

## Why OnCue

- **Deterministic core, optional AI**: Create, schedule, drag, reassign, and track tasks with no LLM configured and no mock fallbacks. Connect DeepSeek, OpenAI, or local Ollama when you want to parse long threads or generate reschedule suggestions.
- **Privacy across teams**: Resolve overlapping deadlines between workspaces using shared busy/free availability blocks. Other teams never see your task titles, assignees, or internal notes.
- **Dependency and conflict checks**: Block circular prerequisites automatically, unlock downstream tasks only when upstream work finishes, preview schedule impact before saving, and undo accidental completions within 5 seconds.
- **Self-hosted and flexible**: Start in one container with SQLite and local disk storage, then switch to PostgreSQL, MySQL, Amazon S3, or RustFS as your team grows.

---

## Key Features

- **Three views, themes, and deep links**: Work across a daily Timeline (with a weekly flexible dock and live now line), a snap-to-grid 7-Day Week view, and a Status Board. Includes light, dark, and system themes plus shareable links straight to tasks and views.
- **Bilingual UI**: Ships with English and Simplified Chinese interfaces across both the server and Web app, with automatic browser-language detection and a contributor guide for adding locales.
- **Multilingual intake with review**: Parse Chinese, English, or Japanese chat logs and notes into structured drafts with member disambiguation and side-by-side source review before saving.
- **Clear team workflows**: Manage workspace roles, member removal, and claimable invite seats. Separate simple declines from reschedule or handoff proposals, link tasks to shared project facts, and upload attachments with safe image previews and clipboard screenshot paste.
- **Organizations, privacy & scoped Bots**: Group workspaces under organizations with seat tracking and auditable admin access. Default privacy rules require exact usernames for search and confirmation before joining external workspaces, while Personal, Workspace, and Organization Bots stay scoped to explicit workspace grants.
- **Security and open integrations**: Includes self-service email password recovery, built-in rate limiting, outbound SSRF guards, a step-up authenticated `/admin` console, OpenAPI `/api/v1`, live event sync (with optional Redis multi-instance coordination), HMAC-SHA256 webhooks, `.ics` calendar feeds, MCP (`oncue mcp`), and Python plugin entry points.

---

## Quick Start

### Docker (Recommended)

Multi-architecture images (`linux/amd64`, `linux/arm64`) are published to Docker Hub (`u4e0a/oncue:latest`) and GHCR (`ghcr.io/u4e0a/oncue:latest`) with tags aligned to each release (such as `:v0.4.0`):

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

Pin a specific tag or GHCR mirror with `ONCUE_IMAGE=ghcr.io/u4e0a/oncue:v0.4.0`, or add `--build` (`docker compose up -d --build`) to build from source.

Open `http://127.0.0.1:8000` to create your first admin account and start your personal and default team workspaces. PostgreSQL, MySQL, RustFS, and Redis multi-instance stacks (`docker-compose.*.yml`) plus Nginx/Caddy HTTPS proxy examples live in [Container Deployment & Reverse Proxy](docs/guides/deployment.md).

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

Copy [`.env.example`](.env.example) to `.env` to change ports, databases, object storage, default locale, or optional fallback LLM keys. Full options and CLI commands are in [Configuration & CLI Reference](docs/guides/configuration.md).

---

## Ecosystem

| Component | Repository / Path | Role |
| --------- | ----------------- | ---- |
| **Core Server & Web App** | **`oncue-core`** (`core/`) | Apache-2.0 backend API, orchestrator, and React 19 workspace; runs standalone with no quota limits |
| **Native Desktop & Mobile** | [`u4E0A/oncue-client`](https://github.com/u4E0A/oncue-client) | Apache-2.0 Flutter client for Android, iOS, Windows, and macOS |
| **Optional Extensions** | [`extensions/README.md`](extensions/README.md) | Python SPI contract for external add-ons without modifying core files |

---

## Documentation

Full index: [docs/README.md](docs/README.md)

- [Getting Started & Team Workflows](docs/guides/getting-started.md) — Local setup, invites, schedules, themes, and optional LLM setup
- [Configuration & CLI Reference](docs/guides/configuration.md) — All `ONCUE_*` variables, limits, provider examples, and `oncue` CLI commands
- [Container Deployment & Reverse Proxy](docs/guides/deployment.md) — Docker Compose, PostgreSQL / MySQL / RustFS, backups, and Nginx/Caddy SSE config
- [Architecture & Deterministic Core](docs/guides/architecture.md) — Layer boundaries, task lifecycle, cross-team rebalancing, and multi-DB storage
- [REST API, Webhooks & MCP](docs/guides/api-and-integrations.md) — OpenAPI, auth tokens, SSE sync, webhooks, `.ics` feeds, and MCP server
- [Python Plugin Development](docs/guides/plugin-development.md) — Writing extensions across the 8 `importlib.metadata` SPI groups
- [Localization & Translation Guide](docs/guides/localization.md) — Adding languages to the backend and Web app

---

## Development & Contributing

```bash
# Backend lint, strict typing & offline test suite
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy --config-file core/backend/pyproject.toml core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm and not live_db and not live_s3 and not live_redis" -v

# Frontend checks, production build & bundle audit
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
npm --prefix core/clients/web run verify:bundle
```

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.
- Release notes live in [CHANGELOG.md](CHANGELOG.md). Report vulnerabilities privately via [SECURITY.md](SECURITY.md).

## License

Released under the [Apache License 2.0](LICENSE).
