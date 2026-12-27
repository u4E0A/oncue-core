"""Pure-Python Commercialization & Billing Extension SPI contracts (zero third-party imports)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from oncue.domain.models import InstanceSettings, SubjectType

COMMERCIAL_SPI_VERSION = 2


@dataclass(frozen=True, slots=True)
class CommercialCapabilities:
    """Normalized commercial UI and checkout capability flags exposed via `/capabilities`."""

    billing_enabled: bool = False
    subscription_management: bool = False
    checkout_enabled: bool = False
    quota_enforcement_enabled: bool = False


def normalize_commercial_capabilities(
    *,
    billing_enabled: bool,
    subscription_management: bool = False,
    checkout_enabled: bool = False,
    quota_enforcement_enabled: bool = False,
) -> CommercialCapabilities:
    """Clamp flags into the four legal states: community, free hosted, paused, paid hosted."""
    if not billing_enabled:
        return CommercialCapabilities(
            billing_enabled=False,
            subscription_management=False,
            checkout_enabled=False,
            quota_enforcement_enabled=False,
        )
    sub_mgmt = bool(subscription_management)
    checkout = bool(checkout_enabled) if sub_mgmt else False
    return CommercialCapabilities(
        billing_enabled=True,
        subscription_management=sub_mgmt,
        checkout_enabled=checkout,
        quota_enforcement_enabled=bool(quota_enforcement_enabled),
    )


@dataclass(frozen=True, slots=True)
class PlanDefinition:
    """Metadata describing a commercial subscription plan exposed by a billing extension."""

    plan_id: str
    subject_type: SubjectType
    display_name: str
    monthly_price_cents: int
    yearly_price_cents: int | None = None
    currency: str = "CNY"
    daily_ai_limit: int | None = None
    max_team_members: int | None = None
    max_org_seats: int | None = None
    max_free_orgs: int | None = None
    features: tuple[str, ...] = ()
    max_attachment_bytes: int | None = None
    max_storage_bytes: int | None = None
    is_default_free: bool = False


@dataclass(frozen=True, slots=True)
class EntitlementSnapshot:
    """Resolved read-only runtime entitlement returned by a commercial billing provider."""

    subject_type: SubjectType
    subject_id: str
    daily_limit: int | None
    unlimited_reason: str | None = None
    subscription_status: Literal["active", "trialing", "past_due", "canceled", "free"] = "free"
    current_period_end: str | None = None
    external_customer_id: str | None = None
    plan_id: str | None = None
    plan_name: str | None = None
    max_team_members: int | None = None
    max_org_seats: int | None = None
    max_free_orgs: int | None = None
    max_attachment_bytes: int | None = None
    max_storage_bytes: int | None = None
    is_default_free: bool = False


@dataclass(frozen=True, slots=True)
class CheckoutSessionRequest:
    """Parameters passed into a payment gateway checkout session."""

    subject_type: SubjectType
    subject_id: str
    buyer_user_id: str
    plan_id: str
    billing_cycle: Literal["monthly", "yearly"]
    success_url: str
    cancel_url: str
    payment_channel: str = ""
    currency: str = ""
    quote_snapshot_hash: str | None = None
    ack_quota_decrease: bool = False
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
    subject_type: SubjectType | None = None
    subject_id: str | None = None
    granted_plan_id: str | None = None
    order_id: str | None = None
    message: str = ""


class BillingProvider(Protocol):
    """Commercial plan & payment adapter SPI implemented outside the open-source core."""

    provider_id: str

    def capabilities(self) -> CommercialCapabilities: ...

    def list_plans(self, *, subject_type: SubjectType | None = None) -> list[PlanDefinition]: ...

    def resolve_entitlement(
        self,
        subject_type: SubjectType,
        subject_id: str,
        settings: InstanceSettings,
    ) -> EntitlementSnapshot: ...

    def has_active_paid_obligations(self, subject_type: SubjectType, subject_id: str) -> bool: ...

    def create_checkout(self, req: CheckoutSessionRequest) -> CheckoutSessionResult: ...

    def handle_webhook(self, *, headers: dict[str, str], raw_body: bytes) -> PaymentWebhookResult: ...

    def health_summary(self) -> dict[str, Any]: ...


class CommercialExtension(Protocol):
    """Entry-point plugin contract registered under `oncue.extensions.commercial`."""

    extension_id: str
    display_name: str
    version: str
    spi_version: int

    def run_storage_migrations(self, container: Any) -> None: ...

    def billing_provider(self, container: Any) -> BillingProvider | None: ...

    def get_api_router(self, container: Any) -> Any | None: ...

    def admin_nav_panels(self) -> list[dict[str, str]]: ...
