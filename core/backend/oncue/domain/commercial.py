"""Pure-Python Commercialization & Billing Extension SPI contracts (zero third-party imports)."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Protocol

from oncue.domain.models import InstanceSettings, PlanTier, User


@dataclass(frozen=True, slots=True)
class PlanDefinition:
    """Metadata describing a commercial subscription plan exposed by a billing extension."""

    plan_id: str
    tier: PlanTier
    display_name: str
    monthly_price_cents: int
    yearly_price_cents: int | None = None
    currency: str = "CNY"
    daily_ai_limit: int | None = None
    max_team_members: int | None = None
    features: tuple[str, ...] = ()
    max_attachment_bytes: int | None = None
    max_storage_bytes: int | None = None


@dataclass(frozen=True, slots=True)
class EntitlementSnapshot:
    """Resolved runtime entitlement returned by a commercial billing provider."""

    plan_tier: PlanTier
    daily_limit: int | None
    unlimited_reason: str | None = None
    subscription_status: Literal["active", "trialing", "past_due", "canceled", "free"] = "free"
    current_period_end: str | None = None
    external_customer_id: str | None = None
    plan_id: str | None = None
    plan_name: str | None = None
    max_team_members: int | None = None
    max_attachment_bytes: int | None = None
    max_storage_bytes: int | None = None


@dataclass(frozen=True, slots=True)
class CheckoutSessionRequest:
    """Parameters passed into a payment gateway checkout session."""

    user_id: str
    plan_id: str
    billing_cycle: Literal["monthly", "yearly"]
    success_url: str
    cancel_url: str
    payment_channel: str = ""
    currency: str = ""
    metadata: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class CheckoutSessionResult:
    """Hosted checkout URL or payment QR code returned to client."""

    session_id: str
    checkout_url: str
    channel: str
    expires_at: str | None = None
    checkout_mode: Literal["redirect", "qrcode"] = "redirect"
    qr_code_url: str | None = None
    order_id: str | None = None


@dataclass(frozen=True, slots=True)
class PaymentWebhookResult:
    """Normalized outcome produced after verifying and applying a payment webhook."""

    accepted: bool
    event_type: str
    user_id: str | None = None
    granted_plan_tier: PlanTier | None = None
    order_id: str | None = None
    message: str = ""


class BillingProvider(Protocol):
    """Commercial plan & payment adapter SPI implemented outside the open-source core."""

    provider_id: str

    def list_plans(self) -> list[PlanDefinition]: ...

    def resolve_entitlement(self, user: User, settings: InstanceSettings) -> EntitlementSnapshot: ...

    def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult: ...

    def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult: ...

    def health_summary(self) -> dict[str, Any]: ...


class CommercialExtension(Protocol):
    """Entry-point plugin contract registered under `oncue.extensions.commercial`."""

    extension_id: str
    display_name: str
    version: str

    def run_migrations(self, db_path: Path) -> None: ...

    def billing_provider(self, container: Any) -> BillingProvider | None: ...

    def get_api_router(self, container: Any) -> Any | None: ...

    def admin_nav_panels(self) -> list[dict[str, str]]: ...
