# OnCue Documentation Hub

Documentation for **`oncue-core`** is organized into current developer/operator guides, repository governance policies, and archived Phase 1 design baselines.

- Native cross-platform Flutter client: [u4E0A/oncue-client](https://github.com/u4E0A/oncue-client)
- GitHub Repository: [u4E0A/oncue-core](https://github.com/u4E0A/oncue-core)

---

## 1. Current Developer & Operator Guides (`docs/guides/`)

| Guide | Audience | Summary |
| ----- | -------- | ------- |
| [Getting Started & Team Workflows](guides/getting-started.md) | Self-hosters, Teams | Project-local `.venv/` setup, solo onboarding, `SHADOW -> ACTIVE` member invites, work schedules, BYOK LLM setup, and workflows |
| [Configuration & CLI Reference](guides/configuration.md) | Self-hosters, Operators | Complete `ONCUE_*` environment variable table, BYOK LLM provider defaults, and `oncue` CLI commands (`serve`, `mcp`, `admin`) |
| [Container Deployment & Reverse Proxy](guides/deployment.md) | Self-hosters, DevOps | Multi-stage `Dockerfile`, Compose stacks (SQLite, PostgreSQL, MySQL, MinIO), database backups, attachment storage, Nginx HTTPS + unbuffered SSE, and Caddy config |
| [Architecture, FSM & Deterministic Core](guides/architecture.md) | Core Contributors | Four-layer dependency rules, 6-state / 12-action Task FSM, Two-Phase Rebalance sequence, multilingual reconciliation & ambiguity clamping, multi-DB SQL & checkpoints |
| [REST API, SSE, Webhooks & MCP](guides/api-and-integrations.md) | Integrators, Agent Builders | Token types (`oncue_session`, `oc_pat_*`, `oc_bot_*`, `oc_brg_*`), `ETag`/`Idempotency-Key`, RFC 7807 errors, `curl` examples, HMAC-SHA256 webhooks, 8 MCP tools & 3 resources |
| [Python Plugin & Adapter Development (SPI)](guides/plugin-development.md) | Plugin Authors | Building and packaging extensions across all 8 `importlib.metadata` SPI groups (`ChannelAdapter`, `IngestionParser`, `LLMProvider`, `CalendarSyncAdapter`, `DomainEventHook`, `StorageBackendFactory`, `BlobStorageFactory`, `CommercialExtension`) |
| [Localization & Translation Guide](guides/localization.md) | Translators, Contributors | Language negotiation, copy/plural/placeholder rules, adding new locales to backend & Web (`src/i18n/`), and bundle verification |

---

## 2. Maintainer Guides (`docs/maintainers/`)

| Guide | Scope | Link |
| ----- | ----- | ---- |
| **Releasing & Versioning** | SemVer tags, `CHANGELOG.md` workflow, GitHub Release Notes standard & template, signing & R8 verification | [maintainers/releasing.md](maintainers/releasing.md) |
| **Documentation, Copy & Style** | README structure, anti-fluff / anti-jargon rules, cross-platform UI terminology glossary, visual asset rules | [maintainers/writing-and-style.md](maintainers/writing-and-style.md) |

---

## 3. Repository Governance & Extensions

- [English README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Commercial Extensions SPI](../extensions/README.md)
- [Contributing Guide](../CONTRIBUTING.md) · [Code of Conduct](../CODE_OF_CONDUCT.md)
- [Security Policy](../SECURITY.md) · [Changelog](../CHANGELOG.md) · [Apache-2.0 License](../LICENSE)

---

## 4. Historical Design Specifications (`docs/specs/`)

> [!NOTE]
> The documents under `docs/specs/` record the original Phase 1 design baseline. Some counts and constraints (such as SQLite-only storage, early 11 FSM actions, 7 SPIs, 5 prompts, or the early Indigo palette) have been superseded by later releases. Treat [`docs/guides/`](guides/getting-started.md), the live OpenAPI schema (`/api/v1/openapi.json`), and [`core/backend/oncue/domain/`](../core/backend/oncue/domain/ports.py) as the current source of truth.

| Specification | Scope | Link |
| ------------- | ----- | ---- |
| **Core Specification (Historical Baseline)** | Product non-goals, canonical entities, 3-tier isolation, deterministic matrix & LangGraph contracts | [specs/spec.md](specs/spec.md) |
| **Extensibility & Open Protocol (Historical Baseline)** | Initial REST v1 design, error codes, SSE/Webhook/Federation & SPI contracts | [specs/extensibility-and-api.md](specs/extensibility-and-api.md) |
| **HCI, Motion & Frontend (Historical Baseline)** | Calm Tech rules, `GestureCoach` design, 7-day Week Grid interactions & IME safety | [specs/hci-and-frontend.md](specs/hci-and-frontend.md) |
| **Engineering & Testing Standard (Historical Baseline)** | Phase 1 SQLite constraints, zero-mock policy, AST layer checks & L0–L4 test tiers | [specs/engineering-and-testing.md](specs/engineering-and-testing.md) |

---

## 5. Archived Visual Baseline (`docs/prototypes/`)

- [prototypes/oncue_ref.html](prototypes/oncue_ref.html): Initial static single-file visual prototype (read-only historical reference; superseded by [`core/clients/web`](../core/clients/web)).
