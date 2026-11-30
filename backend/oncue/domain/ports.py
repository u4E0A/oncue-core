"""Pure Python domain ports and third-party SPI Protocol contracts."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol, TypeVar

from oncue.domain.models import (
    ApiToken,
    AuthSession,
    CanonicalFact,
    DomainEvent,
    FederationBridge,
    LLMConfigRecord,
    PendingNotification,
    RebalanceTransaction,
    Rigidity,
    Scope,
    ScopeInvite,
    ScopeLink,
    ScopeMember,
    TaskAuditEntry,
    TaskCard,
    TimeBlock,
    User,
    UserPreferences,
    WebhookDelivery,
    WebhookSubscription,
)

TModel = TypeVar("TModel")
LLMRole = Literal["extraction", "planning", "negotiation"]


class Clock(Protocol):
    def now(self) -> datetime: ...


class IdGenerator(Protocol):
    def new_id(self, prefix: str) -> str: ...


class PasswordHasher(Protocol):
    def hash_password(self, password: str) -> str: ...
    def verify_password(self, password: str, stored_hash: str) -> bool: ...


class SecretCipher(Protocol):
    def encrypt(self, plaintext: str) -> str: ...
    def decrypt(self, ciphertext: str) -> str: ...


class EventBus(Protocol):
    async def publish(self, events: list[DomainEvent]) -> None: ...


# ---------------------------------------------------------------------------
# Repository Protocols (implemented in infra/ without leaking SQL into domain)
# ---------------------------------------------------------------------------


class UserRepository(Protocol):
    def get_by_id(self, user_id: str) -> User | None: ...
    def get_by_username(self, username: str) -> User | None: ...
    def get_by_email(self, email: str) -> User | None: ...
    def count_users(self) -> int: ...
    def list_all(self) -> list[User]: ...
    def search_users(self, query: str, *, limit: int = 10) -> list[User]: ...
    def save(self, user: User) -> None: ...
    def get_preferences(self, user_id: str) -> UserPreferences | None: ...
    def save_preferences(self, prefs: UserPreferences) -> None: ...
    def get_llm_config(self, user_id: str | None) -> LLMConfigRecord | None: ...
    def save_llm_config(self, cfg: LLMConfigRecord) -> None: ...
    def delete_llm_config(self, user_id: str | None) -> None: ...
    def create_session(
        self,
        session_id: str,
        user_id: str,
        token_hash: str,
        created_at: datetime,
        expires_at: datetime,
    ) -> None: ...
    def get_session_info(self, token_hash: str, now: datetime) -> tuple[str, str] | None: ...
    def list_sessions(self, user_id: str, now: datetime) -> list[AuthSession]: ...
    def delete_session(self, token_hash: str) -> None: ...
    def delete_session_by_id(self, session_id: str, user_id: str) -> bool: ...
    def delete_other_sessions(self, user_id: str, keep_session_id: str) -> int: ...
    def delete_all_sessions(self, user_id: str) -> int: ...


class TokenRepository(Protocol):
    def create(self, token: ApiToken) -> None: ...
    def get_by_hash(self, token_hash: str) -> ApiToken | None: ...
    def list_for_user(self, user_id: str) -> list[ApiToken]: ...
    def revoke(self, token_id: str, owner_user_id: str, revoked_at: datetime) -> bool: ...
    def touch_last_used(self, token_id: str, used_at: datetime) -> None: ...


class ScopeRepository(Protocol):
    def get_scope(self, scope_id: str) -> Scope | None: ...
    def save_scope(self, scope: Scope) -> None: ...
    def list_scopes_for_user(self, user_id: str) -> list[Scope]: ...
    def list_all_scopes(self) -> list[Scope]: ...
    def get_member(self, scope_id: str, user_id: str) -> ScopeMember | None: ...
    def list_members(self, scope_id: str) -> list[ScopeMember]: ...
    def save_member(self, member: ScopeMember) -> None: ...
    def update_active_member_display_name(self, user_id: str, display_name: str) -> None: ...
    def delete_member(self, scope_id: str, user_id: str) -> None: ...
    def save_invite(self, invite: ScopeInvite) -> None: ...
    def get_invite(self, invite_code_hash: str) -> ScopeInvite | None: ...
    def save_link(self, link: ScopeLink) -> None: ...
    def delete_link(self, source_scope_id: str, target_scope_id: str) -> bool: ...
    def list_links(self, scope_id: str) -> list[ScopeLink]: ...
    def get_link(self, scope_a: str, scope_b: str) -> ScopeLink | None: ...


class FactRepository(Protocol):
    def get_fact(self, fact_id: str) -> CanonicalFact | None: ...
    def list_facts_in_scope(
        self, scope_id: str, include_parent_scopes: list[str] | None = None
    ) -> list[CanonicalFact]: ...
    def list_all_accessible_facts(self, scope_ids: list[str]) -> list[CanonicalFact]: ...
    def save_fact(self, fact: CanonicalFact, expected_version: int | None = None) -> None: ...


class TaskRepository(Protocol):
    def get_task(self, task_id: str) -> TaskCard | None: ...
    def get_by_external_ref(self, system: str, external_id: str, scope_ids: list[str]) -> TaskCard | None: ...
    def list_tasks_in_scope(self, scope_id: str, *, include_done: bool = False) -> list[TaskCard]: ...
    def list_tasks_for_assignee(self, user_id: str, *, include_done: bool = False) -> list[TaskCard]: ...
    def list_downstream_tasks(self, upstream_task_id: str, *, include_done: bool = False) -> list[TaskCard]: ...
    def list_tasks_referencing_fact(self, fact_id: str, *, include_done: bool = False) -> list[TaskCard]: ...
    def search_tasks(
        self,
        query: str,
        scope_ids: list[str],
        *,
        include_archive: bool = False,
        limit: int = 30,
    ) -> list[TaskCard]: ...
    def create_task(self, task: TaskCard) -> None: ...
    def update_task(self, task: TaskCard, expected_version: int) -> None: ...
    def touch_last_notified(self, task_id: str, notified_at: datetime) -> None: ...
    def reassign_user_references(self, scope_id: str, from_user_id: str, to_user_id: str) -> int: ...
    def append_audit(self, entry: TaskAuditEntry) -> None: ...
    def list_audits(self, task_id: str) -> list[TaskAuditEntry]: ...


class AvailabilityRepository(Protocol):
    def list_blocks_for_user(
        self,
        user_id: str,
        *,
        from_at: datetime | None = None,
        to_at: datetime | None = None,
    ) -> list[TimeBlock]: ...
    def upsert_task_block(self, block: TimeBlock) -> None: ...
    def delete_blocks_by_source(self, source_type: str, source_id: str) -> None: ...
    def replace_external_calendar_blocks(self, user_id: str, source_prefix: str, blocks: list[TimeBlock]) -> None: ...
    def reassign_blocks_user(self, block_source_ids: list[str], from_user_id: str, to_user_id: str) -> None: ...


class RebalanceRepository(Protocol):
    def get(self, rebalance_id: str) -> RebalanceTransaction | None: ...
    def list_for_user(self, user_id: str) -> list[RebalanceTransaction]: ...
    def list_awaiting_team_a_for_creator(self, creator_id: str) -> list[RebalanceTransaction]: ...
    def save(self, tx: RebalanceTransaction, expected_version: int | None = None) -> None: ...


class EventRepository(Protocol):
    def append_event(
        self,
        *,
        event_uid: str,
        event_type: str,
        occurred_at: datetime,
        scope_id: str | None,
        actor_id: str | None,
        target_user_ids: tuple[str, ...],
        payload: dict[str, Any],
    ) -> DomainEvent: ...
    def list_events_after(
        self,
        after_event_id: int,
        *,
        user_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 200,
    ) -> list[DomainEvent]: ...


class NotificationRepository(Protocol):
    def enqueue(self, notif: PendingNotification) -> None: ...
    def cancel_pending_for_task(self, task_id: str, trigger_kind: str, cancelled_at: datetime) -> int: ...
    def list_due(self, now: datetime, limit: int = 50) -> list[PendingNotification]: ...
    def mark_dispatched(self, notif_id: str, dispatched_at: datetime) -> None: ...


class WebhookRepository(Protocol):
    def create_subscription(self, sub: WebhookSubscription) -> None: ...
    def get_subscription(self, webhook_id: str) -> WebhookSubscription | None: ...
    def list_subscriptions(self, scope_id: str | None = None) -> list[WebhookSubscription]: ...
    def delete_subscription(self, webhook_id: str) -> bool: ...
    def enqueue_delivery(self, delivery: WebhookDelivery) -> None: ...
    def list_deliveries(self, webhook_id: str, limit: int = 50) -> list[WebhookDelivery]: ...
    def get_delivery(self, delivery_id: str) -> WebhookDelivery | None: ...
    def list_due_deliveries(self, now: datetime, limit: int = 50) -> list[WebhookDelivery]: ...
    def update_delivery(self, delivery: WebhookDelivery) -> None: ...


class BridgeRepository(Protocol):
    def create_bridge(self, bridge: FederationBridge) -> None: ...
    def get_bridge(self, bridge_id: str) -> FederationBridge | None: ...
    def get_bridge_by_task(self, task_id: str) -> FederationBridge | None: ...
    def list_bridges_for_scope(self, scope_id: str) -> list[FederationBridge]: ...
    def revoke_bridge(self, bridge_id: str) -> bool: ...


class IdempotencyRepository(Protocol):
    def get(
        self, principal_key: str, method: str, path: str, idempotency_key: str, now: datetime
    ) -> tuple[str, int, str] | None: ...
    def save(
        self,
        *,
        principal_key: str,
        method: str,
        path: str,
        idempotency_key: str,
        request_sha256: str,
        response_status: int,
        response_body: str,
        expires_at: datetime,
    ) -> None: ...


class UnitOfWork(Protocol):
    @property
    def users(self) -> UserRepository: ...
    @property
    def tokens(self) -> TokenRepository: ...
    @property
    def scopes(self) -> ScopeRepository: ...
    @property
    def facts(self) -> FactRepository: ...
    @property
    def tasks(self) -> TaskRepository: ...
    @property
    def availability(self) -> AvailabilityRepository: ...
    @property
    def rebalances(self) -> RebalanceRepository: ...
    @property
    def events(self) -> EventRepository: ...
    @property
    def notifications(self) -> NotificationRepository: ...
    @property
    def webhooks(self) -> WebhookRepository: ...
    @property
    def bridges(self) -> BridgeRepository: ...
    @property
    def idempotency(self) -> IdempotencyRepository: ...

    def __enter__(self) -> UnitOfWork: ...
    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None: ...
    def commit(self) -> None: ...
    def rollback(self) -> None: ...


# ---------------------------------------------------------------------------
# Third-Party SPI Protocols & Data Contracts
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class AdapterCapabilities:
    supports_interactive_cards: bool
    supports_in_place_update: bool
    supports_threads: bool
    supports_direct_message: bool
    max_text_length: int
    supported_action_buttons: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True, slots=True)
class InboundEvent:
    channel_name: str
    external_event_id: str
    event_kind: Literal["message", "card_action", "command"]
    channel_chat_type: Literal["dm", "group"]
    external_sender_id: str
    external_receiver_id: str | None
    external_channel_id: str
    received_at: datetime
    text: str | None = None
    action_name: str | None = None
    action_task_id: str | None = None
    action_payload: dict[str, Any] = field(default_factory=dict)
    raw_metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class InteractiveCardSpec:
    card_kind: Literal[
        "task_confirm",
        "task_unlocked",
        "task_conflict",
        "task_cancelled",
        "rebalance_choice",
        "rebalance_team_a",
        "slot_fill_request",
    ]
    title: str
    scope_label: str
    time_display: str | None
    checklist: tuple[str, ...]
    fact_links: tuple[tuple[str, str], ...]
    actions: tuple[dict[str, str], ...]
    deep_link_url: str


@dataclass(frozen=True, slots=True)
class OutboundAction:
    recipient_external_uid: str | None
    recipient_channel_id: str | None
    thread_id: str | None
    card: InteractiveCardSpec | None
    fallback_text: str
    correlation_id: str


class ChannelAdapter(Protocol):
    channel_name: str
    capabilities: AdapterCapabilities

    async def verify_inbound(self, headers: dict[str, str], raw_body: bytes) -> bool: ...
    async def parse_inbound(self, raw_payload: dict[str, Any]) -> InboundEvent: ...
    async def dispatch_action(self, action: OutboundAction) -> str | None: ...
    async def update_message(self, external_message_id: str, action: OutboundAction) -> None: ...


class LLMProvider(Protocol):
    provider_id: str

    async def generate_structured(
        self,
        *,
        role: LLMRole,
        messages: list[dict[str, str]],
        output_schema: type[TModel],
        temperature: float = 0.0,
        timeout_seconds: float = 45.0,
    ) -> TModel: ...

    async def test_connection(self, *, role: LLMRole = "extraction") -> dict[str, Any]: ...


@dataclass(frozen=True, slots=True)
class UtteranceSegment:
    segment_index: int
    speaker_name: str | None
    timestamp_hint: datetime | None
    text: str


@dataclass(frozen=True, slots=True)
class NormalizedDocument:
    doc_id: str
    source_filename: str | None
    detected_format: str
    document_date: datetime | None
    segments: tuple[UtteranceSegment, ...]
    raw_text: str


class IngestionParser(Protocol):
    parser_id: str
    supported_extensions: tuple[str, ...]

    def can_parse(self, *, filename: str | None, content_type: str | None, sample_text: str) -> float: ...
    def parse(self, raw_bytes: bytes, *, filename: str | None = None) -> NormalizedDocument: ...


@dataclass(frozen=True, slots=True)
class ExternalBusySlot:
    external_event_id: str
    start_at: datetime
    end_at: datetime
    default_rigidity: Rigidity = Rigidity.HARD_LOCK


class CalendarSyncAdapter(Protocol):
    adapter_id: str

    async def fetch_busy_slots(
        self, *, credentials: dict[str, Any], start_at: datetime, end_at: datetime
    ) -> list[ExternalBusySlot]: ...


class DomainEventHook(Protocol):
    hook_id: str

    async def on_event(self, event: DomainEvent) -> None: ...


class StorageBackendFactory(Protocol):
    backend_id: str

    def create_uow_factory(self, **options: Any) -> Callable[[], UnitOfWork]: ...
    def initialize(self, **options: Any) -> None: ...


EventPublishFn = Callable[[list[DomainEvent]], Awaitable[None]]
