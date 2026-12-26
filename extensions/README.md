# OnCue Extensions (`extensions/`)

OnCue uses an **Open-Core** architecture:

- `core/` — **Apache-2.0-licensed** open-source runtime (`core/backend`, `core/clients/web`). Self-hosted deployments run everything under `core/` independently with no commercial restrictions or quota gates (`quota_enforcement_enabled: false`).
- `extensions/` — Integration boundary for optional add-on packages (commercial billing, payment gateways, paid quota plans, enterprise SSO, compliance exports). External packages live outside `core/` in separate repositories and attach at runtime via Python `importlib.metadata` entry points without modifying open-source core files.

---

## Commercial & Payment Extension SPI

External commercial packages register an entry point under **`oncue.extensions.commercial`** in their own `pyproject.toml`:

```toml
[project.entry-points."oncue.extensions.commercial"]
billing = "example_billing_ext:ExampleBillingExtension"
```

### Contracts (`oncue.domain.commercial`, `COMMERCIAL_SPI_VERSION = 2`)

Your extension implements [`CommercialExtension`](../core/backend/oncue/domain/commercial.py):

1. `extension_id`, `display_name`, `version`, `spi_version` (`= 2`): Metadata surfaced in `GET /api/v1/capabilities` under `commercial.extensions` and in **Admin console (`/admin`) -> Overview**. Extensions with a mismatched `spi_version` are rejected at startup.
2. `run_storage_migrations(container)`:
   - During `AppContainer.build()` (`core/backend/oncue/api/deps.py`), OnCue calls `run_storage_migrations(container)` (exposing `sql_conn_factory`, `sql_dialect`, and `storage_backend` across SQLite, PostgreSQL, and MySQL). The legacy SQLite-only `run_migrations(db_path)` hook was removed in v0.4.0.
   - Extensions must create isolated tables prefixed with `ext_<name>_*` and never alter core tables directly.
   - Available core helpers for deadlock-free reads and rate checks: `current_uow_connection` (`infra/sql/uow.py`), `SlidingWindowRateLimiter.is_limited` / `assert_not_limited`, `check_rate_limit_not_exceeded` (`api/deps.py`), `UserRepository.get_by_ids`, and `ScopeRepository.max_member_count_for_owned_scopes`.
3. `billing_provider(container) -> BillingProvider | None`: Optional subject-typed (`"user"` / `"organization"`) entitlement & payment adapter supporting read-only quota checks inside core transactions (`daily_ai_limit`, `max_team_members`, `max_org_seats`, `max_free_orgs`, `max_attachment_bytes`, `max_storage_bytes`) plus 4-state commercial capability reporting (`billing_enabled`, `subscription_management`, `checkout_enabled`, `quota_enforcement_enabled`).
4. `get_api_router(container) -> APIRouter | None`: FastAPI router automatically mounted before the SPA catch-all in `create_app()`.
5. `admin_nav_panels() -> list[dict[str, str]]`: Optional admin UI tab descriptors.

### Web UI Integration & Runtime Toggle

- `core/clients/web` includes lazy-loaded commercial panels (**Settings -> Plans & billing**, **Admin console -> Billing**) that remain completely hidden unless `GET /api/v1/capabilities` reports `commercial.billing_enabled = true`.
- Set `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED=false` to disable loading `oncue.extensions.commercial` entry points without uninstalling packages, or set `ONCUE_REQUIRE_COMMERCIAL_EXTENSION=true` to fail startup when no compatible commercial extension is installed.

---

## Independent Mounting Example

Install an external commercial package (wheel or editable checkout) into the same project `.venv/`:

```bash
# macOS / Linux
./.venv/bin/python -m pip install /path/to/your_billing_extension-0.1.0-py3-none-any.whl
```

```powershell
# Windows (PowerShell)
.\.venv\Scripts\python.exe -m pip install <path-to-wheel>\your_billing_extension-0.1.0-py3-none-any.whl
```

On server restart (`oncue serve`), `oncue-core` discovers the entry point, runs dialect-matched migrations, applies `BillingProvider` entitlements, and mounts the extension's FastAPI routes.
