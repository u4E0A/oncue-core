"""Application dependency container and request authentication / header parsers."""

from __future__ import annotations

import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import Header, Request

from oncue.adapters.registry import PluginRegistry, discover_plugins
from oncue.domain.commercial import (
    COMMERCIAL_SPI_VERSION,
    BillingProvider,
    CommercialExtension,
)
from oncue.domain.errors import ForbiddenScopeError, ValidationError
from oncue.domain.i18n import normalize_locale, set_request_locale, t
from oncue.domain.models import BlobBackendKind, Principal, User
from oncue.domain.ports import BlobStorage, DomainEventHook, UnitOfWork
from oncue.domain.services import (
    AdminService,
    AttachmentService,
    AuthService,
    BridgeService,
    CalendarService,
    FactService,
    NotificationService,
    OrganizationService,
    RebalanceService,
    ScheduleService,
    ScopeService,
    TaskNegotiationService,
    TaskService,
    WebhookService,
)
from oncue.infra.blob.factory import create_blob_storage
from oncue.infra.config import Settings, SortableIdGenerator, SystemClock
from oncue.infra.coordination import (
    CoordinationBackend,
    InMemoryCoordinationBackend,
    RedisCoordinationBackend,
)
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider
from oncue.infra.mailer import SmtpEmailSender
from oncue.infra.net_guard import SlidingWindowRateLimiter, validate_outbound_url
from oncue.infra.security import FernetSecretCipher, ScryptPasswordHasher
from oncue.infra.sql.checkpointer import ManagedCheckpointer
from oncue.infra.sql.dialect import BackendKind, DBConnection, SQLDialect
from oncue.infra.storage import create_storage_runtime
from oncue.infra.worker import BackgroundDispatcher
from oncue.orchestrator.runner import GraphRunner


def _noop_close() -> None:
    return None


@dataclass
class AppContainer:
    settings: Settings
    clock: SystemClock
    id_gen: SortableIdGenerator
    hasher: ScryptPasswordHasher
    cipher: FernetSecretCipher
    uow_factory: Callable[[], UnitOfWork]
    plugins: PluginRegistry
    coordination: CoordinationBackend
    event_bus: HybridEventBus
    llm_provider: OpenAICompatibleLLMProvider
    mailer: SmtpEmailSender
    auth_service: AuthService
    admin_service: AdminService
    scope_service: ScopeService
    organization_service: OrganizationService
    fact_service: FactService
    task_service: TaskService
    negotiation_service: TaskNegotiationService
    schedule_service: ScheduleService
    rebalance_service: RebalanceService
    webhook_service: WebhookService
    bridge_service: BridgeService
    calendar_service: CalendarService
    notification_service: NotificationService
    blob_storage: BlobStorage
    attachment_service: AttachmentService
    blob_backend: BlobBackendKind
    storage_backend: BackendKind
    checkpointer_mgr: ManagedCheckpointer
    graph_runner: GraphRunner | None
    dispatcher: BackgroundDispatcher
    rate_limiter: SlidingWindowRateLimiter
    sql_conn_factory: Callable[[], DBConnection] | None = None
    sql_dialect: SQLDialect | None = None
    commercial_extensions: list[CommercialExtension] = field(default_factory=list)
    billing_provider: BillingProvider | None = None
    _close_storage: Callable[[], None] = field(default=_noop_close, repr=False)

    @classmethod
    def build(
        cls,
        settings: Settings | None = None,
        *,
        coordination_override: CoordinationBackend | None = None,
    ) -> AppContainer:
        cfg = settings or Settings()
        cfg.data_dir.mkdir(parents=True, exist_ok=True)
        clock = SystemClock(cfg.default_timezone)
        id_gen = SortableIdGenerator()
        hasher = ScryptPasswordHasher()
        cipher = FernetSecretCipher(cfg.resolve_secret_key())

        storage_rt = create_storage_runtime(cfg)
        blob_storage = create_blob_storage(cfg)

        # Enforce multi-instance invariants when ONCUE_REDIS_URL is configured.
        redis_url = cfg.redis_url.strip()
        if redis_url:
            if storage_rt.backend_id == "sqlite":
                storage_rt.close()
                raise RuntimeError(
                    "ONCUE_REDIS_URL enables multi-instance mode, which cannot run with SQLite. "
                    "Configure ONCUE_DATABASE_URL with PostgreSQL or MySQL."
                )
            if blob_storage.backend_id == "local":
                storage_rt.close()
                raise RuntimeError(
                    "ONCUE_REDIS_URL enables multi-instance mode, which cannot run with local attachment storage. "
                    "Configure ONCUE_BLOB_BACKEND=s3."
                )

        node_id = cfg.node_id.strip() or f"node_{secrets.token_hex(6)}"
        rate_limiter = SlidingWindowRateLimiter()
        coordination: CoordinationBackend
        if coordination_override is not None:
            coordination = coordination_override
        elif redis_url:
            coordination = RedisCoordinationBackend(
                redis_url=redis_url,
                key_prefix=cfg.redis_key_prefix,
                node_id=node_id,
            )
        else:
            coordination = InMemoryCoordinationBackend(node_id=node_id, rate_limiter=rate_limiter)

        uow_factory = storage_rt.uow_factory
        sqlite_db_path = cfg.resolved_sqlite_path if storage_rt.backend_id == "sqlite" else None

        plugins = discover_plugins(include_commercial=cfg.commercial_extensions_enabled)
        hooks: list[DomainEventHook] = []
        for hook_factory in plugins.hooks.values():
            hook_inst = hook_factory() if isinstance(hook_factory, type) else hook_factory
            hooks.append(hook_inst)

        event_bus = HybridEventBus(
            uow_factory=uow_factory,
            clock=clock,
            id_gen=id_gen,
            hooks=hooks,
            max_connections_per_user=cfg.sse_max_connections_per_user,
            coordination=coordination,
        )
        llm_provider = OpenAICompatibleLLMProvider(settings=cfg, uow_factory=uow_factory, cipher=cipher)
        mailer = SmtpEmailSender(cipher)

        def _validate_url(u: str) -> str:
            return validate_outbound_url(
                u,
                allow_private=cfg.allow_private_outbound_urls,
                allow_loopback=False,
            )

        def _validate_worker_url(u: str) -> str:
            return validate_outbound_url(
                u,
                allow_private=cfg.allow_private_outbound_urls,
                allow_loopback=False,
                fail_closed_on_dns_error=True,
            )

        url_validator = _validate_url
        auth_service = AuthService(
            uow_factory,
            clock,
            id_gen,
            hasher,
            cipher,
            mailer=mailer,
            url_validator=url_validator,
        )
        admin_service = AdminService(
            uow_factory,
            clock,
            id_gen,
            hasher,
            cipher,
            mailer,
            db_path=sqlite_db_path,
            session_ttl_minutes=cfg.admin_session_ttl_minutes,
        )
        scope_service = ScopeService(uow_factory, clock, id_gen)
        organization_service = OrganizationService(uow_factory, clock, id_gen, hasher)
        fact_service = FactService(uow_factory, clock, id_gen)
        task_service = TaskService(uow_factory, clock, id_gen)
        negotiation_service = TaskNegotiationService(uow_factory, clock, id_gen)
        schedule_service = ScheduleService(uow_factory, clock)
        rebalance_service = RebalanceService(uow_factory, clock, id_gen)
        webhook_service = WebhookService(
            uow_factory, clock, id_gen, cipher, url_validator=url_validator
        )
        bridge_service = BridgeService(
            uow_factory, clock, id_gen, url_validator=url_validator
        )
        calendar_service = CalendarService(uow_factory, clock, id_gen)
        notification_service = NotificationService(uow_factory, clock, id_gen)
        attachment_service = AttachmentService(
            uow_factory,
            clock,
            id_gen,
            blob_storage,
            max_file_bytes=cfg.attachment_max_bytes,
            max_per_task=cfg.attachment_max_per_task,
        )

        checkpointer_mgr = storage_rt.checkpointer_mgr
        dispatcher = BackgroundDispatcher(
            uow_factory=uow_factory,
            clock=clock,
            id_gen=id_gen,
            cipher=cipher,
            event_bus=event_bus,
            url_validator=_validate_worker_url,
            node_id=node_id,
            ai_run_timeout_seconds=cfg.ai_run_timeout_seconds,
            use_leases=(coordination.mode == "redis"),
        )

        container = cls(
            settings=cfg,
            clock=clock,
            id_gen=id_gen,
            hasher=hasher,
            cipher=cipher,
            uow_factory=uow_factory,
            plugins=plugins,
            coordination=coordination,
            event_bus=event_bus,
            llm_provider=llm_provider,
            mailer=mailer,
            auth_service=auth_service,
            admin_service=admin_service,
            scope_service=scope_service,
            organization_service=organization_service,
            fact_service=fact_service,
            task_service=task_service,
            negotiation_service=negotiation_service,
            schedule_service=schedule_service,
            rebalance_service=rebalance_service,
            webhook_service=webhook_service,
            bridge_service=bridge_service,
            calendar_service=calendar_service,
            notification_service=notification_service,
            blob_storage=blob_storage,
            attachment_service=attachment_service,
            blob_backend=blob_storage.backend_id,
            storage_backend=storage_rt.backend_id,
            checkpointer_mgr=checkpointer_mgr,
            graph_runner=None,
            dispatcher=dispatcher,
            rate_limiter=rate_limiter,
            sql_conn_factory=storage_rt.conn_factory,
            sql_dialect=storage_rt.dialect,
            _close_storage=storage_rt.close,
        )

        loaded_extensions: list[CommercialExtension] = []
        active_billing: BillingProvider | None = None
        for ext_factory in plugins.commercial_extensions.values():
            ext_inst: Any = ext_factory() if isinstance(ext_factory, type) else ext_factory
            ext_spi_ver = getattr(ext_inst, "spi_version", None)
            if ext_spi_ver != COMMERCIAL_SPI_VERSION:
                storage_rt.close()
                ext_id = getattr(ext_inst, "extension_id", repr(ext_inst))
                raise RuntimeError(
                    f"Commercial extension '{ext_id}' implements SPI version {ext_spi_ver!r}, "
                    f"but Core requires COMMERCIAL_SPI_VERSION={COMMERCIAL_SPI_VERSION}."
                )
            if not hasattr(ext_inst, "run_storage_migrations"):
                storage_rt.close()
                ext_id = getattr(ext_inst, "extension_id", repr(ext_inst))
                raise RuntimeError(
                    f"Commercial extension '{ext_id}' is missing required `run_storage_migrations(container)`."
                )
            ext_inst.run_storage_migrations(container)
            loaded_extensions.append(ext_inst)
            bp = ext_inst.billing_provider(container)
            if bp is not None and active_billing is None:
                active_billing = bp

        if cfg.require_commercial_extension and active_billing is None:
            storage_rt.close()
            raise RuntimeError(
                "ONCUE_REQUIRE_COMMERCIAL_EXTENSION=true, but no compatible commercial billing provider was loaded."
            )

        container.commercial_extensions = loaded_extensions
        container.billing_provider = active_billing
        if active_billing is not None:
            container.auth_service.set_billing_provider(active_billing)
            container.scope_service.set_billing_provider(active_billing)
            container.organization_service.set_billing_provider(active_billing)
            container.attachment_service.set_billing_provider(active_billing)
        return container

    async def startup(self) -> None:
        await self.coordination.start()
        saver = await self.checkpointer_mgr.open()

        def _check_quota(
            *,
            owner_id: str,
            owner_type: Any = "user",
            request_id: str,
            units: int = 1,
            scope_id: str | None = None,
            actor_user_id: str | None = None,
            token_id: str | None = None,
            allow_byok: bool = True,
        ) -> str:
            _snap, req_id = self.auth_service.consume_ai_quota_or_raise(
                owner_id,
                owner_type=owner_type,
                request_id=request_id,
                units=units,
                scope_id=scope_id,
                actor_user_id=actor_user_id,
                token_id=token_id,
                allow_byok=allow_byok,
            )
            return req_id

        def _refund_quota(request_id: str | None) -> None:
            self.auth_service.refund_ai_quota_by_request(request_id)

        def _acquire_slot(user_id: str, run_id: str) -> bool:
            return self.coordination.acquire_slot(
                "ai_concurrency",
                user_id,
                holder_id=run_id,
                limit=self.settings.ai_max_concurrency_per_user,
                ttl_seconds=self.settings.ai_run_timeout_seconds,
            )

        def _release_slot(user_id: str, run_id: str) -> None:
            self.coordination.release_slot("ai_concurrency", user_id, holder_id=run_id)

        async def _remote_cancel(run_id: str) -> None:
            await self.coordination.publish_run_cancel(run_id)

        self.graph_runner = GraphRunner(
            uow_factory=self.uow_factory,
            clock=self.clock,
            id_gen=self.id_gen,
            llm_factory=lambda principal, scope_id: self.llm_provider.for_principal(principal, scope_id=scope_id),
            llm_configured_fn=lambda principal, scope_id: self.llm_provider.for_principal(
                principal, scope_id=scope_id
            ).is_configured(),
            quota_check_fn=_check_quota,
            quota_refund_fn=_refund_quota,
            slot_acquire_fn=_acquire_slot,
            slot_release_fn=_release_slot,
            remote_cancel_fn=_remote_cancel,
            task_service=self.task_service,
            fact_service=self.fact_service,
            rebalance_service=self.rebalance_service,
            event_bus=self.event_bus,
            checkpointer=saver,
            ingest_max_chars=self.settings.ingest_max_chars,
            plan_max_chars=self.settings.plan_max_chars,
            ingest_chunk_size=self.settings.ingest_chunk_size,
            ingest_max_chunks=self.settings.ingest_max_chunks,
            ai_max_concurrency_per_user=self.settings.ai_max_concurrency_per_user,
            max_cached_runs=self.settings.max_cached_runs,
        )

        async def _on_run_cancel(run_id: str) -> None:
            if self.graph_runner is not None:
                self.graph_runner.handle_remote_cancel(run_id)

        self.coordination.register_handlers(on_run_cancel=_on_run_cancel)
        self.dispatcher.start()

    async def shutdown(self) -> None:
        await self.dispatcher.stop()
        await self.coordination.stop()
        await self.checkpointer_mgr.close()
        self._close_storage()


def get_container(request: Request) -> AppContainer:
    return request.app.state.container  # type: ignore[no-any-return]


def extract_raw_token(request: Request, authorization: str | None) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    cookie_tok = request.cookies.get("oncue_session")
    if cookie_tok:
        return cookie_tok.strip()
    query_tok = request.query_params.get("token")
    if query_tok:
        return query_tok.strip()
    return None


async def get_principal(
    request: Request,
    authorization: str | None = Header(default=None),
) -> Principal:
    container = get_container(request)
    raw = extract_raw_token(request, authorization)
    principal = container.auth_service.authenticate_bearer_or_session(raw)
    if (
        not getattr(request.state, "has_accept_language", False)
        and principal.user_id
        and principal.principal_type != "bot"
    ):
        try:
            _, prefs = container.auth_service.get_user_and_prefs(principal.user_id)
            normalized = normalize_locale(prefs.locale)
            if normalized is not None:
                set_request_locale(normalized)
                request.state.locale = normalized
        except Exception:
            pass
    return principal


def require_user_id(
    principal: Principal,
    detail: str,
    *,
    allow_pat: bool = False,
) -> str:
    allowed_types = {"user", "pat"} if allow_pat else {"user"}
    if not principal.user_id or principal.principal_type not in allowed_types:
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(detail, code="BOT_PERSONAL_ENDPOINT_DENIED")
        raise ForbiddenScopeError(detail)
    return principal.user_id


def extract_raw_admin_token(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> str | None:
    if x_admin_token and x_admin_token.strip():
        return x_admin_token.strip()
    cookie_tok = request.cookies.get("oncue_admin_session")
    if cookie_tok and cookie_tok.strip():
        return cookie_tok.strip()
    return None


def require_admin_session(
    request: Request,
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> User:
    container = get_container(request)
    raw = extract_raw_admin_token(request, x_admin_token)
    return container.admin_service.authenticate_admin_session(raw)


def is_https_request(request: Request) -> bool:
    if request.url.scheme.lower() == "https":
        return True
    forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if forwarded_proto == "https":
        return True
    forwarded_ssl = request.headers.get("x-forwarded-ssl", "").strip().lower()
    return forwarded_ssl == "on"


def parse_if_match(if_match: str | None = Header(default=None)) -> int | None:
    if not if_match:
        return None
    cleaned = if_match.strip().strip('"').strip("'")
    if cleaned.startswith("v"):
        cleaned = cleaned[1:]
    try:
        return int(cleaned)
    except ValueError as exc:
        raise ValidationError(t("error.invalid_if_match")) from exc


def extract_client_ip(request: Request | None, *, trust_proxy_headers: bool) -> str:
    if request is None:
        return "stdio"
    if trust_proxy_headers:
        xff = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if xff:
            return xff
        x_real = request.headers.get("x-real-ip", "").strip()
        if x_real:
            return x_real
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def enforce_rate_limit(
    container: AppContainer,
    *,
    bucket: str,
    key: str,
    limit: int,
    window_seconds: int = 60,
    detail: str | None = None,
) -> None:
    if not container.settings.rate_limit_enabled:
        return
    container.coordination.check_rate_limit(
        bucket,
        key,
        limit=limit,
        window_seconds=window_seconds,
        detail=detail or t("error.rate_limited"),
    )


def check_rate_limit_not_exceeded(
    container: AppContainer,
    *,
    bucket: str,
    key: str,
    limit: int,
    window_seconds: int = 60,
    detail: str | None = None,
) -> None:
    if not container.settings.rate_limit_enabled:
        return
    container.coordination.assert_not_rate_limited(
        bucket,
        key,
        limit=limit,
        window_seconds=window_seconds,
        detail=detail or t("error.rate_limited"),
    )


def enforce_ai_rate_limit(
    container: AppContainer,
    request: Request | None,
    principal: Principal,
) -> None:
    ip = extract_client_ip(request, trust_proxy_headers=container.settings.trust_proxy_headers)
    key = principal.user_id or f"ip:{ip}"
    enforce_rate_limit(
        container,
        bucket="ai",
        key=key,
        limit=container.settings.ai_rate_limit_per_min,
        detail=t("error.ai_rate_limited"),
    )
