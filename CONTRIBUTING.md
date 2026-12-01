# Contributing to OnCue

Thank you for your interest in contributing to **OnCue**. This document outlines our local development workflow, strict architectural invariants, testing gates, and pull request standards.

Before contributing, please familiarize yourself with:

- [Architecture & Deterministic Core](docs/guides/architecture.md)
- [Documentation Hub](docs/README.md)
- [Core Specification (SPEC v2.0)](docs/specs/spec.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)

---

## 1. Local Development Environment

OnCue strictly isolates all dependencies inside project-local directories so your global Python/Node environments stay clean.

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended)
- **Node.js** `>= 20` and `npm`
- **Git**

### Setup

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build
```

</details>

Never install project packages globally or into a shared Conda `base` environment.

---

## 2. Repository Map

```text
OnCue/
├── .github/                  # CI workflows, Issue forms, PR template
├── core/
│   ├── backend/
│   │   ├── pyproject.toml    # Python dependencies, ruff/mypy/pytest config, SPI entry points
│   │   ├── oncue/
│   │   │   ├── domain/       # [Layer 1] Pure Python deterministic core, ports & commercial SPI
│   │   │   ├── orchestrator/ # [Layer 2] LangGraph 3-graph state machines & prompts
│   │   │   ├── api/          # [Layer 3] FastAPI REST/SSE/MCP thin gateway
│   │   │   ├── adapters/     # [Layer 4a] Built-in adapters & importlib.metadata registry
│   │   │   └── infra/        # SQLite WAL/FTS5 repos, SqliteSaver, Fernet cipher, LLM providers
│   │   └── tests/            # L0 boundary AST tests, L1 domain, L2 API/SQLite, L3 orchestrator
│   └── clients/
│       └── web/              # [Layer 4b] React 19 + TypeScript + Tailwind v4 + Motion SPA
├── extensions/               # Commercial / payment / private SPI extensions blueprint
└── docs/
    ├── guides/               # Practical developer & operator guides
    ├── specs/                # Authoritative architecture & protocol specifications
    └── prototypes/           # Archived static visual baseline (oncue_ref.html)
```

---

## 3. Non-Negotiable Engineering Rules

1. **Strict One-Way Layering (`domain` <- `orchestrator` <- `api`)**:
   - `core/backend/oncue/domain/` MUST import **zero** web frameworks (`fastapi`, `starlette`), **zero** LLM/graph frameworks (`langgraph`, `langchain*`, `openai`), **zero** Pydantic, and **zero** DB drivers (`sqlite3`, `sqlalchemy`).
   - `core/backend/oncue/orchestrator/` MUST NOT import `sqlite3` or `oncue.api`.
   - `core/backend/tests/test_architecture_boundaries.py` parses the AST of every `.py` file under `core/backend/oncue/` and fails CI on any violation.
2. **Zero Mock Logic in Production Code**:
   - `core/backend/oncue/` and `core/clients/web/src/` MUST NEVER contain `MockLLMProvider`, `FakeIngestService`, keyword-based pseudo-extraction fallbacks, or hardcoded demo account switchers.
   - Controlled test doubles live exclusively inside `core/backend/tests/` and `core/clients/web/tests/`.
   - When no BYOK model is configured, AI endpoints deterministically return `503 LLM_NOT_CONFIGURED`.
3. **Deterministic Guardrails Over Model Guessing**:
   - All identity/perspective assignment (`domain.rules.perspective`), schedule anchor conversion (`domain.rules.time_resolver`), conflict checks, and cross-team privacy filtering run in pure Python post-LLM reconciliation (`domain.rules.reconcile`).
   - Availability radars (`ScheduleService.get_member_radar`) must never expose `scope_id`, team names, or task titles.
4. **No Calm-Tech Regression**:
   - Keep main-list task cards scannable (4 elements max: verb-first `title <= 15` chars, `<= 3` checklist items, deliverable + timing, dependencies/facts/ghost slots).
   - Prefer short looping visual micro-animations (`GestureCoach`) over verbose instructional paragraphs, and preserve CJK IME `isComposing` / `keyCode === 229` guards on all text inputs and shortcuts.

---

## 4. Code Style & Testing Gates

Run every gate locally before submitting a pull request:

```bash
# Backend lint (ruff, line-length 120)
./.venv/bin/python -m ruff check core/backend

# Backend strict type checking (mypy strict=true with pydantic.mypy)
./.venv/bin/python -m mypy core/backend/oncue

# Backend L0–L3 offline test suite (no live LLM network calls)
./.venv/bin/python -m pytest core/backend/tests -m "not live_llm" -v

# Frontend TypeScript check, Vitest unit/HCI suite & Vite production build
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

*(On Windows, substitute `./.venv/Scripts/python.exe` for `./.venv/bin/python`.)*

### Live LLM Integration Tests

Tests marked `@pytest.mark.live_llm` run against real OpenAI-compatible endpoints using temporary runtime environment variables:

```bash
ONCUE_TEST_LLM_BASE_URL=https://api.deepseek.com \
ONCUE_TEST_LLM_MODEL=deepseek-flash \
ONCUE_TEST_LLM_API_KEY=sk-your-key \
./.venv/bin/python -m pytest core/backend/tests -m live_llm -v -s
```

Never hardcode real API keys in tests, `.env.example`, documentation, or commit messages.

---

## 5. SQLite Migrations

- Schema migrations reside in `core/backend/oncue/infra/sqlite/migrations/`.
- Keep DDL idempotent or cleanly versioned so upgrading an existing `.data/oncue.db` requires zero manual intervention.
- Never leak `sqlite3` SQL outside `core/backend/oncue/infra/sqlite/`.

---

## 6. Submitting Pull Requests

1. Branch from up-to-date `main` using a descriptive branch name (e.g., `fix/week-grid-snap` or `feat/feishu-channel-adapter`).
2. Add or update unit/integration tests covering your changes:
   - Domain rule changes -> add L1 pure-Python tests in `core/backend/tests/domain/`.
   - REST/SSE/auth changes -> add L2 integration tests in `core/backend/tests/api/`.
   - LangGraph prompt/node changes -> add L3 graph tests in `core/backend/tests/orchestrator/`.
   - Web interaction changes -> add Vitest tests in `core/clients/web/tests/`.
3. Follow [Conventional Commits](https://www.conventionalcommits.org/):
   - `feat(domain): ...`, `fix(web): ...`, `docs(guides): ...`, `test(orchestrator): ...`, `refactor(infra): ...`
4. Ensure `git status` leaves no `.data/`, `.venv/`, or secret material staged.
