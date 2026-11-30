## Summary

<!-- Describe what this PR changes and why. Reference related issue(s) if applicable. -->

Fixes #

## Layer Impact

- [ ] `backend/oncue/domain/` (Pure Python core & ports)
- [ ] `backend/oncue/orchestrator/` (LangGraph workflows & prompts)
- [ ] `backend/oncue/api/` (FastAPI REST / SSE / MCP gateway)
- [ ] `backend/oncue/infra/` (SQLite WAL/FTS5 / BYOK LLM / Security)
- [ ] `clients/web/` (React 19 SPA)
- [ ] `docs/` / `.github/`

## Engineering Checklist

- [ ] Zero mocks/fake fallbacks in production code (`backend/oncue/`, `clients/web/src/`)
- [ ] `domain/` remains free of FastAPI, LangGraph, LLM SDK, and SQLite imports
- [ ] Availability radar & cross-team rebalance privacy boundaries preserved
- [ ] No API keys, `.env`, or `.data/` runtime files included in the diff
- [ ] Tests added or updated for changed behavior (`backend/tests/` or `clients/web/tests/`)

## Verification

Paste the commands you ran and observed output summaries:

```text
- ruff check backend:
- mypy backend/oncue:
- pytest backend/tests -m "not live_llm":
- npm --prefix clients/web run typecheck && test && build:
```
