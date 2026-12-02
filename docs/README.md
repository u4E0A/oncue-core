# OnCue Documentation Hub

Welcome to the OnCue documentation portal. Resources are organized into practical developer guides, authoritative engineering specifications, community governance policies, and archived early prototypes.

---

## 1. User & Developer Guides (`docs/guides/`)

| Guide | Audience | Summary |
| ----- | -------- | ------- |
| [Getting Started & Team Workflows](guides/getting-started.md) | Self-hosters, Teams | Cross-platform setup in `.venv/`, solo first-run, `SHADOW -> ACTIVE` teammate claims, BYOK model setup (`DeepSeek`, `OpenAI`, `Ollama`), shortcuts & troubleshooting |
| [Container Deployment & Reverse Proxy](guides/deployment.md) | Self-hosters, DevOps | Multi-stage `Dockerfile`, `docker-compose.yml`, persistent `/data` WAL backups, production Nginx HTTPS + SSE unbuffered proxy config, and Caddy `Caddyfile` |
| [Architecture, FSM & Deterministic Core](guides/architecture.md) | Core Contributors | Four-layer dependency diagram, 6-state / 11-action Task FSM, Two-Phase Rebalance sequence, perspective & ambiguity clamping rules, SQLite WAL/FTS5 persistence |
| [REST API, SSE, Webhooks & MCP](guides/api-and-integrations.md) | Integrators, Agent Builders | Authentication tokens (`oncue_session`, `oc_pat_*`, `oc_bot_*`, `oc_brg_*`), `ETag`/`Idempotency-Key`, RFC 7807 errors, `curl` cookbook, HMAC-SHA256 verification, 8 MCP tools & 3 resources |
| [Python Plugin & Adapter Development (SPI)](guides/plugin-development.md) | Plugin Authors | Writing and packaging extensions across all 7 `importlib.metadata` entry-point groups (`ChannelAdapter`, `IngestionParser`, `LLMProvider`, `CalendarSyncAdapter`, `DomainEventHook`, `StorageBackendFactory`, `CommercialExtension`) |

---

## 2. Authoritative Specifications (`docs/specs/`)

| Specification | Scope | Link |
| ------------- | ----- | ---- |
| **Core Specification (SPEC v2.0)** | Product non-goals, canonical schemas, 3-tier isolation, deterministic matrix & LangGraph 3-graph contract | [specs/spec.md](specs/spec.md) |
| **Extensibility & Open Protocol Standard** | Full REST v1 contract, RFC 7807 error catalog, SSE/Webhook/Federation Bridge specs & 7 SPI contracts | [specs/extensibility-and-api.md](specs/extensibility-and-api.md) |
| **HCI, Motion & Frontend Standard** | Calm Tech principles, `GestureCoach` animation & replay rules, 7-day Week Grid interactions, CJK IME safety & prototype diff list | [specs/hci-and-frontend.md](specs/hci-and-frontend.md) |
| **Engineering Constraints & Test Standard** | Unified solo/team model, SQLite pragmas, zero-mock enforcement, AST checks & L0–L4 testing gates | [specs/engineering-and-testing.md](specs/engineering-and-testing.md) |

---

## 3. Repository Governance & Operations

- [English README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Commercial Extensions Guide](../extensions/README.md)
- [Contributing Guide](../CONTRIBUTING.md) · [Code of Conduct](../CODE_OF_CONDUCT.md)
- [Security Policy](../SECURITY.md) · [Changelog](../CHANGELOG.md)

---

## 4. Archived Design Assets (`docs/prototypes/`)

- [prototypes/oncue_ref.html](prototypes/oncue_ref.html): Initial static single-file visual prototype (read-only historical reference; superseded by the React 19 + Motion SPA in [core/clients/web](../core/clients/web) per [hci-and-frontend.md §10](specs/hci-and-frontend.md#10-与参考原型-oncue_refhtml-的差异修正对照表)).
