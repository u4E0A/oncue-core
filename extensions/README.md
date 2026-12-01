# OnCue Extensions (`extensions/`)

OnCue follows an **Open-Core** repository layout:

- `core/` — MIT-licensed open-source coordination kernel, LangGraph orchestrator, FastAPI backend, MCP server, and React workspace (`core/backend`, `core/clients/web`). Self-hosted teams run everything under `core/` directly with zero commercial limits or payment dependencies.
- `extensions/` — Optional add-on packages (e.g., commercial billing & payment gateways, paid tier catalogs, enterprise SSO/SAML, compliance exports). Extension packages live outside `core/` and plug into `core/` exclusively through stable Python entry-point SPI contracts without modifying open-source core files.

---

## Commercial & Payment Extension SPI

Commercial plugins register an entry point under group **`oncue.extensions.commercial`** in their own `pyproject.toml`:

```toml
[project.entry-points."oncue.extensions.commercial"]
billing = "oncue_billing_ext:BillingCommercialExtension"
```

### Contracts (`oncue.domain.commercial`)

Your extension class implements [`CommercialExtension`](../core/backend/oncue/domain/commercial.py):

1. `extension_id`, `display_name`, `version`: Metadata surfaced in `GET /api/v1/capabilities` under `commercial.extensions` and in `/admin` **概览 -> 已加载扩展**.
2. `run_migrations(db_path: Path)`: Runs your isolated schema migrations (prefix tables with `ext_<name>_*`, e.g., `ext_billing_orders`, `ext_billing_plans`, `ext_billing_channels`). Never alter core tables directly.
3. `billing_provider(container) -> BillingProvider | None`: Optional entitlement & payment adapter implementing:
   - `list_plans() -> list[PlanDefinition]`
   - `resolve_entitlement(user, settings) -> EntitlementSnapshot` — automatically invoked by `AuthService._compute_quota_snapshot` when enforcing per-user AI call allowances.
   - `create_checkout(req: CheckoutSessionRequest) -> CheckoutSessionResult` — Stripe / Alipay / WeChat Pay / Paddle session or QR creation.
   - `handle_webhook(headers, raw_body) -> PaymentWebhookResult` — signature verification, idempotent order settlement, and tier updates.
   - `health_summary() -> dict[str, Any]`
4. `get_api_router(container) -> APIRouter | None`: FastAPI router automatically mounted into `create_app()` (for example `/api/v1/billing/plans`, `/api/v1/billing/checkout`, `/api/v1/billing/webhooks/{channel}`, `/api/v1/admin/billing/*`).
5. `admin_nav_panels() -> list[dict[str, str]]`: Optional admin UI metadata descriptors for commercial tabs.

---

## Recommended Extension Folder Structure

```text
extensions/
  README.md
  billing-stripe-alipay/           # Example private/commercial plugin package
    pyproject.toml                 # Registers entry point under oncue.extensions.commercial
    oncue_billing/
      __init__.py                  # Implements CommercialExtension + BillingProvider
      migrations/
        0001_billing_tables.sql    # ext_billing_plans, ext_billing_channels, ext_billing_orders
      routes.py                    # Checkout, webhook verification, invoice & admin config APIs
      gateways/
        stripe.py
        alipay.py
        wechat_pay.py
```

Install an extension into the same `.venv`:

```bash
./.venv/Scripts/python.exe -m pip install -e extensions/billing-stripe-alipay
```

On server startup, `oncue` automatically discovers the entry point, applies isolated migrations, enforces entitlements from `BillingProvider`, and mounts its FastAPI routes.
