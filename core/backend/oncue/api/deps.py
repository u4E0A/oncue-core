"""Application dependency container and request authentication / header parsers."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import Header, Request

from oncue.adapters.registry import PluginRegistry, discover_plugins
from oncue.domain.commercial import BillingProvider, CommercialExtension
from oncue.domain.errors import ForbiddenScopeError, ValidationError
from oncue.domain.i18n import normalize_locale, set_request_locale, t
from oncue.domain.models import BlobBackendKind, Principal, User
from oncue.domain.ports import BlobStorage, UnitOfWork
from oncue.domain.services import (
    AdminService,
    AttachmentService,
    AuthService,
    BridgeService,
    CalendarService,
    FactService,
    NotificationService,
    RebalanceService,
    ScheduleService,
    ScopeService,
    TaskNegotiationService,
    TaskService,
    WebhookService,
)
from oncue.infra.blob.factory import create_blob_storage
from oncue.infra.config import Settings, SortableIdGenerator, SystemClock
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
    event_bus: HybridEventBus
    llm_provider: OpenAICompatibleLLMProvider
    mailer: SmtpEmailSender
    auth_service: AuthService
    admin_service: AdminService
    scope_service: ScopeService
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
    def build(cls, settings: Settings | None = None) -> AppContainer:
        cfg = settings or Settings()
        cfg.data_dir.mkdir(parents=True, exist_ok=True)
        clock = SystemClock(cfg.default_timezone)
        id_gen = SortableIdGenerator()
        hasher = ScryptPasswordHasher()
        cipher = FernetSecretCipher(cfg.resolve_secret_key())

        storage_rt = create_storage_runtime(cfg)
        uow_factory = storage_rt.uow_factory
        sqlite_db_path = cfg.resolved_sqlite_path if storage_rt.backend_id == "sqlite" else None

        plugins = discover_plugins(include_commercial=cfg.commercial_extensions_enabled)
        event_bus = HybridEventBus(
            uow_factory=uow_factory,
            clock=clock,
            id_gen=id_gen,
            max_connections_per_user=cfg.sse_max_connections_per_user,
        )
        llm_provider = OpenAICompatibleLLMProvider(settings=cfg, uow_factory=uow_factory, cipher=cipher)
        mailer = SmtpEmailSender(cipher)

        def _validate_url(u: str) -> str:
            return validate_outbound_url(
                u,
                allow_private=cfg.allow_private_outbound_urls,
                allow_loopback=False,
            )

        url_validator = _validate_url
        auth_service = AuthService(
            uow_factory,
            clock,
            id_gen,
            hasher,
            cipher,
            mailer=mailer,
            quota_enforcement_enabled=cfg.quota_enforcement_enabled,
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
        blob_storage = create_blob_storage(cfg)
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
            url_validator=url_validator,
        )
        rate_limiter = SlidingWindowRateLimiter()

        container = cls(
            settings=cfg,
            clock=clock,
            id_gen=id_gen,
            hasher=hasher,
            cipher=cipher,
            uow_factory=uow_factory,
            plugins=plugins,
            event_bus=event_bus,
            llm_provider=llm_provider,
            mailer=mailer,
            auth_service=auth_service,
            admin_service=admin_service,
            scope_service=scope_service,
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
            if hasattr(ext_inst, "run_storage_migrations"):
                ext_inst.run_storage_migrations(container)
            elif sqlite_db_path is not None:
                ext_inst.run_migrations(sqlite_db_path)
            loaded_extensions.append(ext_inst)
            bp = ext_inst.billing_provider(container)
            if bp is not None and active_billing is None:
                active_billing = bp
        container.commercial_extensions = loaded_extensions
        container.billing_provider = active_billing
        if active_billing is not None:
            container.auth_service.set_billing_provider(active_billing)
            container.scope_service.set_billing_provider(active_billing)
            container.attachment_service.set_billing_provider(active_billing)
        return container

    async def startup(self) -> None:
        saver = await self.checkpointer_mgr.open()

        def _check_quota(uid: str, units: int = 1) -> None:
            self.auth_service.consume_ai_quota_or_raise(uid, units=units)

        def _refund_quota(uid: str, units: int = 1) -> None:
            self.auth_service.refund_ai_quota(uid, units=units)

        self.graph_runner = GraphRunner(
            uow_factory=self.uow_factory,
            clock=self.clock,
            id_gen=self.id_gen,
            llm_factory=lambda uid: self.llm_provider.for_user(uid),
            llm_configured_fn=lambda uid: self.llm_provider.for_user(uid).is_configured(),
            quota_check_fn=_check_quota,
            quota_refund_fn=_refund_quota,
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
        self.dispatcher.start()

    async def shutdown(self) -> None:
        await self.dispatcher.stop()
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
    if not getattr(request.state, "has_accept_language", False) and principal.user_id:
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
    container.rate_limiter.check_or_raise(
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
    container.rate_limiter.assert_not_limited(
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
