# Changelog

All notable changes to **OnCue (`oncue-core`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-03

Initial open-source release under the **Apache License 2.0**.

### Added
- **Pure-Python Deterministic Domain Kernel (`core/backend/oncue/domain/`)**:
  - 6-state / 12-action Task Finite State Machine (`accept`, `decline`, `request_reschedule`, `complete`, `undo_complete`, `handoff`, `complete_and_relay`, `toggle_rigidity`, `cancel`, `ack_cancel`, `fill_slot`, `request_slot_fill`) with DAG cycle rejection, hard AND dependency convergence, substantive ready-edit diffs, and a 5-second undo grace window.
  - Multilingual schema-first perspective matrix (`self_composer`, `im_dm`, `pasted_dm_to_me`, `pasted_dm_from_me`, `group_chat`), member grounding, shared surname/first-name ambiguity clamping, and East-Asian Unicode visual-width card budgets (`<= 30` title units, `<= 50` checklist item units).
  - Work-preset schedule anchoring (`STANDARD_9_18`, `DEV_10_20`, `CUSTOM`), sanitized availability radars (`HARD_LOCK` / `NEGOTIABLE`), ripple slack simulation, two-phase cross-team `RebalanceTransaction` with privacy redaction, and three-tier scope isolation (`SHARED` / `SCOPED` / `FEDERATED`).
  - Pointer-referenced `CanonicalFact` updates (`value_only` automatic sync vs `semantic_definition` change tracking).
  - Workspace role governance (`OWNER > ADMIN > MEMBER`, `FLAT` / `HIERARCHICAL` presets), direct decline, structured task negotiation with deterministic two-tier suggestions, and four-dimension quota contracts (`daily_ai_limit`, `max_team_members`, `max_attachment_bytes`, `max_storage_bytes`) via `oncue.extensions.commercial`.
- **LangGraph Multi-Graph Orchestrator (`core/backend/oncue/orchestrator/`)**:
  - `IngestGraph` (on-demand archive lookup loop, chunked extraction for long inputs, and `domain.reconcile()` validation), `PlannerGraph` (`Plan -> Verify -> Fix` loop), `NegotiationGraph` (`Command(resume=...)`), natural-language task negotiation parsing, and optional Layer 2 AI assignment/negotiation candidate suggestions.
  - Database-versioned prompt template registry (`prompt_templates`) covering all 8 system prompt keys with runtime editing and rollback.
- **Multi-Database Persistence & Attachment Blob Storage (`core/backend/oncue/infra/`)**:
  - Shared multi-dialect SQL repositories (`SQLiteDialect`, `PostgreSQLDialect`, `MySQLDialect`) and multi-dialect LangGraph `SQLCheckpointer`, with automatic advisory-locked migrations across SQLite (`0001`–`0009`), PostgreSQL (`0001`–`0002`), and MySQL 8.0+ / MariaDB 10.6+ (`0001`–`0002`).
  - Task card attachment storage via `oncue.storage.blob` (`local` filesystem default and `boto3` S3/MinIO backend with SigV4 presigned redirect support and XSS-safe download headers).
  - `scrypt` password hashing, Fernet encryption at rest for BYOK LLM keys/SMTP/webhooks, multi-session management, invite previews with `SHADOW -> ACTIVE` claim, and persistent multi-category Notification Center.
- **Open API Gateway, MCP & Extension SPIs (`core/backend/oncue/api/`, `core/backend/oncue/adapters/`)**:
  - FastAPI `/api/v1/*` gateway with OpenAPI 3.1, RFC 7807 `application/problem+json`, `ETag` / `If-Match` optimistic locking, `Idempotency-Key`, SSE streams with `Last-Event-ID` replay and `"*"` broadcast events, HMAC-SHA256 outbound webhooks, federation bridges, `.ics` calendar feed, MCP Server (stdio + HTTP JSON-RPC), CLI admin rescue subcommands, and 8 `importlib.metadata` SPI groups.
- **Web Workspace & Admin Console (`core/clients/web/`)**:
  - React 19 + TypeScript + Tailwind v4 + Motion workspace featuring Timeline (with live now indicator and quick overdue recovery), 7-Day Week Grid (15-minute snap drag/resize + ripple preview), Status Board, Composer with CJK IME guards and `@` radar strip, Review Panel, Inspector Drawer (including attachments), Inbox, Facts view, Notification Bell, `GestureCoach` interactive demos, Settings Dialog, and step-up `/admin` Console (including dynamic commercial UI tabs when enabled).
  - Audited and refined user-facing copy across Web UI and backend responses for consistent cross-client terminology and concise tone.
- **Packaging, Containers & CI**:
  - Multi-stage `Dockerfile` (`ONCUE_EXTRAS=all`), `docker-compose.yml`, `docker-compose.postgres.yml`, `docker-compose.mysql.yml`, `docker-compose.minio.yml`, production Nginx/Caddy HTTPS + unbuffered SSE guides, and GitHub Actions CI (`ruff`, strict `mypy`, offline `pytest`, `tsc`, `vitest`, `vite build`).
