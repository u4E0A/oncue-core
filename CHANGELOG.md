# Changelog

All notable changes to **OnCue (`oncue-core`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-03

Initial open-source release under the **Apache License 2.0**.

### Added
- **Deterministic Scheduling & Task Coordination (`core/backend/oncue/domain/`)**:
  - Verb-first task lifecycle across 6 states and 12 workflow actions, with dependency cycle rejection, strict dependency convergence, and a 5-second undo grace window.
  - Multilingual intake normalization (Chinese, English, Japanese, and mixed text) with sender perspective mapping, member disambiguation, timezone-aware work schedules, conflict impact simulation, privacy-preserving availability radars, and two-phase cross-team rebalancing.
  - Workspace roles (`OWNER` / `ADMIN` / `MEMBER`), `FLAT` / `HIERARCHICAL` governance presets, direct decline vs. structured task negotiation, shared project facts (automatic value sync vs. semantic-change confirmation), and four-dimension quota contracts via `oncue.extensions.commercial`.
- **Optional BYOK AI Orchestration (`core/backend/oncue/orchestrator/`)**:
  - Three interrupt-safe LangGraph workflows for message capture, goal breakdown, and schedule conflict resolution—completely optional, with database-versioned prompts editable and rollback-ready in `/admin` and zero mock fallbacks when no LLM is configured.
  - Model provider verification and discovery supporting DeepSeek (including reasoning-model handling), OpenAI, local Ollama loopback endpoints, and OpenRouter/vLLM.
- **Multi-Database Persistence & Attachment Storage (`core/backend/oncue/infra/`)**:
  - Unified repository layer and LangGraph checkpointer with advisory-locked schema migrations across **SQLite**, **PostgreSQL**, and **MySQL 8.0+ / MariaDB 10.6+**.
  - Task card attachments supporting local disk and **Amazon S3 / MinIO (`boto3`)**, MIME/filename hardening (`X-Content-Type-Options: nosniff`), and optional SigV4 presigned redirects.
  - `scrypt` password hashing, Fernet encryption at rest for BYOK LLM keys/SMTP/webhooks, multi-session auth, claimable member invites, and persistent Notification Center.
- **Web Workspace, Admin Console & Open Protocols (`core/clients/web/`, `core/backend/oncue/api/`)**:
  - React 19 + TypeScript workspace featuring Timeline, 7-Day Week Grid (15-minute snap drag/resize + conflict preview), Status Board, Composer with CJK IME guards, Pending Inbox, Project Facts, Task Inspector (with attachments), Notification Center, Settings, and interactive gesture tutorials.
  - Step-up authenticated `/admin` console for site settings, announcement banners, model discovery, prompt versioning, SQLite hot backups, and dynamically revealed commercial tabs when an extension enables billing.
  - Versioned `/api/v1/*` REST API with OpenAPI 3.1, RFC 7807 errors, `ETag` / `Idempotency-Key`, live SSE sync, HMAC-SHA256 webhooks, `.ics` calendar feed, stdio/HTTP MCP server, `oncue` CLI rescue tools, and 8 Python SPI extension entry points.
- **Deployment & CI**:
  - Multi-stage `Dockerfile`, Docker Compose stacks (SQLite, PostgreSQL, MySQL, MinIO), Nginx/Caddy HTTPS + unbuffered SSE guides, and GitHub Actions CI (`ruff`, strict `mypy`, offline `pytest`, `tsc`, `vitest`, `vite build`).
