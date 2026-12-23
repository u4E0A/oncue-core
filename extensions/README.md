# OnCue Extensions (`extensions/`)

OnCue uses an **Open-Core** architecture:

- `core/` — **Apache-2.0-licensed** open-source runtime (`core/backend`, `core/clients/web`). Self-hosted deployments run everything under `core/` independently with no commercial restrictions or quota gates (`ONCUE_QUOTA_ENFORCEMENT_ENABLED=false`).
- `extensions/` — Integration boundary for optional add-on packages (commercial billing, payment gateways, paid quota plans, enterprise SSO, compliance exports). External packages live outside `core/` in separate repositories and attach at runtime via Python `importlib.metadata` entry points without modifying open-source core files.

---

## Commercial & Payment Extension SPI

External commercial packages register an entry point under **`oncue.extensions.commercial`** in their own `pyproject.toml`:

```toml
[project.entry-points."oncue.extensions.commercial"]
billing = "example_billing_ext:ExampleBillingExtension"
```

### Contracts (`oncue.domain.commercial`)

Your extension implements [`CommercialExtension`](../core/backend/oncue/domain/commercial.py):

1. `extension_id`, `display_name`, `version`: Metadata surfaced in `GET /api/v1/capabilities` under `commercial.extensions` and in **Admin console (`/admin`) -> Overview**.
2. `run_storage_migrations(container)` *(preferred for multi-DB)* / `run_migrations(db_path: Path)` *(SQLite legacy fallback)*:
   - During `AppContainer.build()` (`core/backend/oncue/api/deps.py`), OnCue checks `hasattr(ext, "run_storage_migrations")` first and passes the container (exposing `sql_conn_factory`, `sql_dialect`, and `storage_backend` across SQLite, PostgreSQL, and MySQL).
   - Extensions must create isolated tables prefixed with `ext_<name>_*` (for example `ext_billing_plans`, `ext_billing_orders`) and never alter core tables directly.
   - Available core helpers for deadlock-free reads and rate checks (`v0.2.0+`): `current_uow_connection` (`infra/sql/uow.py`), `SlidingWindowRateLimiter.is_limited` / `assert_not_limited`, `check_rate_limit_not_exceeded` (`api/deps.py`), `UserRepository.get_by_ids`, and `ScopeRepository.max_member_count_for_owned_scopes`.
3. `billing_provider(container) -> BillingProvider | None`: Optional entitlement & payment adapter implementing:
   - `list_plans() -> list[PlanDefinition]`
   - `resolve_entitlement(user, settings) -> EntitlementSnapshot` — enforces **4 quota dimensions** across core services:
     1. `daily_ai_limit` (`AuthService`)
     2. `max_team_members` (`ScopeService`)
     3. `max_attachment_bytes` (`AttachmentService`)
     4. `max_storage_bytes` (`AttachmentService`)
   - `create_checkout(req: CheckoutSessionRequest) -> CheckoutSessionResult`
   - `handle_webhook(headers, raw_body) -> PaymentWebhookResult`
   - `health_summary() -> dict[str, Any]`
4. `get_api_router(container) -> APIRouter | None`: FastAPI router automatically mounted before the SPA catch-all in `create_app()`.
5. `admin_nav_panels() -> list[dict[str, str]]`: Optional admin UI tab descriptors.

### Web UI Integration & Runtime Toggle

- `core/clients/web` includes lazy-loaded commercial panels (**Settings -> Plans & billing**, **Admin console -> Billing**) that remain completely hidden unless `GET /api/v1/capabilities` reports `commercial.billing_enabled = true`.
- Set `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED=false` to disable loading `oncue.extensions.commercial` entry points without uninstalling packages.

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
