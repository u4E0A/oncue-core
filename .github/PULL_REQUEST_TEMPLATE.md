## Summary

<!-- Describe what this PR changes and why. Reference related issue(s) if applicable. -->

Fixes #

## Layer Impact

- [ ] `core/backend/oncue/domain/` (Pure Python core, ports & commercial SPI)
- [ ] `core/backend/oncue/orchestrator/` (LangGraph workflows & prompts)
- [ ] `core/backend/oncue/api/` (FastAPI REST / SSE / MCP gateway)
- [ ] `core/backend/oncue/infra/` (SQLite / PostgreSQL / MySQL, Local / S3 blobs, BYOK LLM, Security)
- [ ] `core/clients/web/` (React 19 SPA)
- [ ] `docs/` / `.github/` / `extensions/`

## Engineering Checklist

- [ ] Zero mocks/fake fallbacks in production code (`core/backend/oncue/`, `core/clients/web/src/`)
- [ ] `domain/` remains free of FastAPI, LangGraph, LLM SDK, and DB driver imports
- [ ] Availability radar & cross-team rebalance privacy boundaries preserved
- [ ] No API keys, `.env`, or `.data/` runtime files included in the diff
- [ ] Tests added or updated for changed behavior (`core/backend/tests/` or `core/clients/web/tests/`)

## Verification

Paste the commands you ran and observed output summaries:

```text
- ruff check core/backend:
- mypy --config-file core/backend/pyproject.toml core/backend/oncue:
- pytest core/backend/tests -m "not live_llm and not live_db and not live_s3 and not live_redis":
- npm --prefix core/clients/web run typecheck && test && build:
```
