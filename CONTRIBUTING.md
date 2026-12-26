# Contributing to OnCue (`oncue-core`)

Thank you for contributing to **OnCue**. This guide covers the local development workflow, architectural boundaries, verification gates, and pull request standards.

Before opening a pull request, read:

- [Documentation Hub](docs/README.md)
- [Architecture, FSM & Deterministic Core](docs/guides/architecture.md)
- [Localization & Translation Guide](docs/guides/localization.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

The native Flutter client lives in a separate repository: [u4E0A/oncue-client](https://github.com/u4E0A/oncue-client).

---

## 1. Local Development Environment

OnCue isolates all dependencies inside project-local directories (`.venv/` for Python, `node_modules/` for Web) so global runtimes stay clean.

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended)
- **Node.js** `>= 20` and `npm`
- **Git**

### Setup

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build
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
```

</details>

Do not install project dependencies globally or into a shared Conda `base` environment.

---

## 2. Repository Map

```text
oncue-core/
├── .github/                  # CI/release workflows, scripts, issue forms, PR template
├── core/
│   ├── backend/
│   │   ├── pyproject.toml    # Dependencies, ruff/mypy/pytest config, SPI entry points
│   │   ├── oncue/
│   │   │   ├── domain/       # Pure Python deterministic core, prompts, i18n & SPI ports
│   │   │   ├── orchestrator/ # LangGraph workflows (Ingest, Planner, Negotiation)
│   │   │   ├── api/          # FastAPI REST, SSE & MCP gateway
│   │   │   ├── adapters/     # Built-in adapters & importlib.metadata registry (8 SPI groups)
│   │   │   └── infra/        # SQL (SQLite/PostgreSQL/MySQL), blobs (local/s3), LLM, cipher, SSRF/rate limits
│   │   └── tests/            # Architecture AST tests, domain, API, multi-DB, blob, orchestrator
│   └── clients/
│       └── web/              # React 19 + TypeScript + Tailwind v4 + Motion SPA
├── extensions/               # Commercial SPI contracts & out-of-core mounting guide
└── docs/
    ├── assets/               # Brand SVGs & workspace screenshots
    ├── guides/               # Current developer & operator guides
    ├── maintainers/          # Release SOP & writing style guide
    ├── specs/                # Historical Phase 1 design specifications (archival reference)
    └── prototypes/           # Archived static visual prototype
```

---

## 3. Core Engineering Rules

1. **Strict One-Way Layering (`domain` <- `orchestrator` <- `api`)**:
   - `core/backend/oncue/domain/` MUST import zero web frameworks (`fastapi`, `starlette`), zero LLM/graph frameworks (`langgraph`, `langchain*`, `openai`), zero Pydantic, and zero DB drivers (`sqlite3`, `psycopg`, `pymysql`, `boto3`).
   - `core/backend/oncue/orchestrator/` MUST NOT import `sqlite3` or `oncue.api`.
   - `core/backend/tests/test_architecture_boundaries.py` runs AST import checks on every `.py` file under `core/backend/oncue/` and fails CI on violations.
2. **No Mock Fallbacks in Production Code**:
   - `core/backend/oncue/` and `core/clients/web/src/` must never contain mock LLM providers, keyword pseudo-extraction fallbacks, or hardcoded demo switchers.
   - Test doubles belong exclusively inside `core/backend/tests/` and `core/clients/web/tests/`.
   - Without a configured LLM, AI endpoints deterministically return `503 LLM_NOT_CONFIGURED`.
3. **Deterministic Validation & Privacy Boundaries**:
   - Attribution (`domain.rules.perspective`), schedule anchor conversion (`domain.rules.time_resolver`), conflict checks, and cross-team privacy filtering run in pure Python post-LLM reconciliation (`domain.rules.reconcile`).
   - Availability radars (`ScheduleService.get_member_radar`) must never expose `scope_id`, team names, or task titles.
4. **Card Budgets & IME Safety**:
   - Task titles enforce a `30` Unicode visual-unit cap (`<= 15` CJK chars or `<= 30` ASCII/Latin chars); checklist items enforce `50` visual units (`<= 3` items).
   - Preserve CJK IME `isComposing` / `keyCode === 229` guards on all text inputs and global keyboard shortcuts.

---

## 4. Verification & Testing Gates

Run all offline checks locally before opening a pull request:

```bash
# Backend lint, strict typing, AST boundary checks & offline test suite
./.venv/bin/python -m ruff check core/backend
./.venv/bin/python -m mypy --config-file core/backend/pyproject.toml core/backend/oncue
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm and not live_db and not live_s3 and not live_redis" -v

# Frontend TypeScript check, Vitest suite & Vite production build
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
npm --prefix core/clients/web run verify:bundle
```

*(On Windows PowerShell, use `.\.venv\Scripts\python.exe` instead of `./.venv/bin/python`.)*

### Optional Live Integration Markers

Tests with these pytest markers run only when explicit runtime environment variables are supplied:

- `live_llm`: requires `ONCUE_TEST_LLM_BASE_URL`, `ONCUE_TEST_LLM_MODEL`, and `ONCUE_TEST_LLM_API_KEY`.
- `live_db`: requires `ONCUE_TEST_POSTGRES_URL` and/or `ONCUE_TEST_MYSQL_URL`.
- `live_s3`: requires `ONCUE_TEST_S3_ENDPOINT` and `ONCUE_TEST_S3_BUCKET` (plus credentials).
- `live_redis`: requires `ONCUE_TEST_REDIS_URL` (optionally paired with `ONCUE_TEST_POSTGRES_REDIS_URL` and S3 variables).

Never commit real API keys, `.env`, `.data/`, or test credentials.

---

## 5. Multi-Database Schema Migrations

OnCue uses shared multi-dialect SQL repositories (`core/backend/oncue/infra/sql/`) paired with engine-specific DDL migrations:

- SQLite (`0001`–`0012`): `core/backend/oncue/infra/sqlite/migrations/`
- PostgreSQL (`0001`–`0005`): `core/backend/oncue/infra/postgres/migrations/`
- MySQL / MariaDB (`0001`–`0005`): `core/backend/oncue/infra/mysql/migrations/`

Any schema change must update all three backends identically and preserve idempotent migration startup.

---

## 6. Submitting Pull Requests

1. Branch from up-to-date `main` using a descriptive branch name (e.g., `fix/week-grid-snap` or `feat/feishu-channel-adapter`).
2. Add or update unit/integration tests covering your changes in `core/backend/tests/` or `core/clients/web/tests/`.
3. Follow [Conventional Commits](https://www.conventionalcommits.org/) (e.g., `feat(domain): ...`, `fix(web): ...`, `docs(guides): ...`).
4. Verify `git status` contains no `.data/`, `.venv/`, `.env`, or build artifact files before pushing.

By contributing to `oncue-core`, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
