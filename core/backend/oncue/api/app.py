"""FastAPI application factory with RFC 7807 error mapping, Idempotency-Key, and SPA hosting."""

from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from oncue import __version__
from oncue.api import mcp_server
from oncue.api.deps import AppContainer, extract_raw_token
from oncue.api.routes import (
    admin,
    attachments,
    auth,
    facts,
    integrations,
    me,
    negotiations,
    orchestration,
    organizations,
    scopes,
    system,
    tasks,
)
from oncue.domain.errors import DomainError
from oncue.domain.i18n import (
    get_request_locale,
    parse_accept_language,
    reset_request_locale,
    resolve_locale,
    set_request_locale,
    t,
)
from oncue.infra.config import Settings


def _append_vary_header(response: Response, header_name: str) -> None:
    existing = response.headers.get("Vary", "")
    parts = [p.strip() for p in existing.split(",") if p.strip()]
    if not any(p.lower() == header_name.lower() for p in parts):
        parts.append(header_name)
        response.headers["Vary"] = ", ".join(parts)


def _stamp_locale_headers(response: Response, request: Request | None = None) -> Response:
    loc = getattr(request.state, "locale", None) if request is not None else None
    response.headers["Content-Language"] = str(loc or get_request_locale())
    _append_vary_header(response, "Accept-Language")
    return response


def _problem_response(
    *,
    status: int,
    code: str,
    title: str,
    detail: str,
    instance: str,
    request_id: str,
    meta: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> JSONResponse:
    headers = {"X-Request-ID": request_id}
    if extra_headers:
        headers.update(extra_headers)
    return JSONResponse(
        status_code=status,
        media_type="application/problem+json",
        headers={
            "Content-Language": get_request_locale(),
            "Vary": "Accept-Language",
            **headers,
        },
        content={
            "type": f"https://oncue.dev/errors/{code}",
            "title": title,
            "status": status,
            "code": code,
            "detail": detail,
            "instance": instance,
            "request_id": request_id,
            "meta": meta or {},
        },
    )


def _body_too_large_response(max_bytes: int, path: str, req_id: str) -> JSONResponse:
    return _problem_response(
        status=413,
        code="REQUEST_TOO_LARGE",
        title="Request body exceeds maximum allowed size",
        detail=t("error.request_too_large", max_bytes=max_bytes),
        instance=path,
        request_id=req_id,
        meta={"max_bytes": max_bytes},
    )


async def _enforce_json_body_limit(request: Request, cfg: Settings, req_id: str) -> JSONResponse | None:
    raw_cl = request.headers.get("content-length")
    if raw_cl:
        try:
            cl_val = int(raw_cl)
        except ValueError:
            return _problem_response(
                status=400,
                code="VALIDATION_ERROR",
                title="Invalid Content-Length header",
                detail=t("error.invalid_content_length"),
                instance=request.url.path,
                request_id=req_id,
            )
        if cl_val > cfg.max_json_body_bytes:
            return _body_too_large_response(cfg.max_json_body_bytes, request.url.path, req_id)
    body_chunks: list[bytes] = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes > cfg.max_json_body_bytes:
            return _body_too_large_response(cfg.max_json_body_bytes, request.url.path, req_id)
        body_chunks.append(chunk)
    request._body = b"".join(body_chunks)
    return None


def _register_middleware(app: FastAPI, cfg: Settings, container: AppContainer) -> None:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["ETag", "Content-Disposition", "X-Request-ID", "Idempotent-Replayed", "Content-Language"],
    )

    @app.middleware("http")
    async def request_id_and_idempotency_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        req_id = request.headers.get("X-Request-ID") or container.id_gen.new_id("req")
        request.state.request_id = req_id

        header_locale = parse_accept_language(request.headers.get("Accept-Language"))
        request.state.has_accept_language = header_locale is not None
        if header_locale is not None:
            initial_locale = header_locale
        elif request.url.path.startswith("/api/"):
            try:
                policy, _ = container.auth_service.get_instance_policy_summary()
                inst_default = policy.default_locale
            except Exception:
                inst_default = cfg.default_locale
            initial_locale = resolve_locale(inst_default, cfg.default_locale)
        else:
            initial_locale = resolve_locale(cfg.default_locale)

        request.state.locale = initial_locale
        locale_token = set_request_locale(initial_locale)

        try:
            content_type = (request.headers.get("content-type") or "").lower()
            is_multipart = content_type.startswith("multipart/form-data")
            if (
                not is_multipart
                and request.method in {"POST", "PATCH", "PUT", "DELETE"}
                and request.url.path.startswith("/api/v1/")
            ):
                limit_err = await _enforce_json_body_limit(request, cfg, req_id)
                if limit_err is not None:
                    return _stamp_locale_headers(limit_err, request)

            idem_key = request.headers.get("Idempotency-Key")
            if (
                idem_key
                and not is_multipart
                and request.method in {"POST", "PATCH", "DELETE"}
                and request.url.path.startswith("/api/v1/")
            ):
                raw_body = await request.body()
                if len(raw_body) <= cfg.max_idempotency_body_bytes:
                    body_sha = hashlib.sha256(raw_body).hexdigest()
                    raw_tok = extract_raw_token(request, request.headers.get("Authorization"))
                    principal_key = hashlib.sha256(raw_tok.encode()).hexdigest()[:24] if raw_tok else "anonymous"
                    now = container.clock.now()
                    with container.uow_factory() as uow:
                        cached = uow.idempotency.get(principal_key, request.method, request.url.path, idem_key, now)
                    if cached is not None:
                        prev_sha, prev_status, prev_body = cached
                        if prev_sha != body_sha:
                            return _stamp_locale_headers(
                                _problem_response(
                                    status=409,
                                    code="IDEMPOTENCY_CONFLICT",
                                    title="Idempotency key reused with a different request payload",
                                    detail=t("error.idempotency_conflict"),
                                    instance=request.url.path,
                                    request_id=req_id,
                                )
                            )
                        return _stamp_locale_headers(
                            Response(
                                content=prev_body,
                                status_code=prev_status,
                                media_type="application/json",
                                headers={"X-Request-ID": req_id, "Idempotent-Replayed": "true"},
                            )
                        )

                    response = await call_next(request)
                    if 200 <= response.status_code < 500:
                        resp_chunks = [chunk async for chunk in response.body_iterator]  # type: ignore[attr-defined]
                        resp_bytes = b"".join(resp_chunks)
                        if len(resp_bytes) <= cfg.max_idempotency_body_bytes:
                            resp_text = resp_bytes.decode("utf-8", errors="replace")
                            with container.uow_factory() as uow:
                                uow.idempotency.save(
                                    principal_key=principal_key,
                                    method=request.method,
                                    path=request.url.path,
                                    idempotency_key=idem_key,
                                    request_sha256=body_sha,
                                    response_status=response.status_code,
                                    response_body=resp_text,
                                    expires_at=now + timedelta(hours=24),
                                )
                                uow.commit()
                        out_headers = dict(response.headers)
                        out_headers["X-Request-ID"] = req_id
                        out_headers.pop("content-length", None)
                        return _stamp_locale_headers(
                            Response(
                                content=resp_bytes,
                                status_code=response.status_code,
                                media_type=response.media_type,
                                headers=out_headers,
                            ),
                            request,
                        )
                    response.headers["X-Request-ID"] = req_id
                    return _stamp_locale_headers(response, request)

            response = await call_next(request)
            response.headers["X-Request-ID"] = req_id
            return _stamp_locale_headers(response, request)
        finally:
            reset_request_locale(locale_token)


def _register_exception_handlers(app: FastAPI, container: AppContainer) -> None:
    @app.exception_handler(DomainError)
    async def domain_error_handler(request: Request, exc: DomainError) -> JSONResponse:
        req_id = getattr(request.state, "request_id", container.id_gen.new_id("req"))
        extra_headers: dict[str, str] | None = None
        if exc.http_status == 429:
            retry = exc.meta.get("retry_after_seconds")
            if isinstance(retry, int) and retry > 0:
                extra_headers = {"Retry-After": str(retry)}
        return _problem_response(
            status=exc.http_status,
            code=exc.code,
            title=exc.title,
            detail=exc.detail,
            instance=request.url.path,
            request_id=req_id,
            meta=exc.meta,
            extra_headers=extra_headers,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        req_id = getattr(request.state, "request_id", container.id_gen.new_id("req"))
        return _problem_response(
            status=422,
            code="VALIDATION_ERROR",
            title="Request validation failed",
            detail=t("error.validation_failed"),
            instance=request.url.path,
            request_id=req_id,
            meta={"fields": exc.errors()},
        )

    @app.exception_handler(StarletteHTTPException)
    async def starlette_http_exception_handler(request: Request, exc: StarletteHTTPException) -> Response:
        if exc.status_code == 404 and (request.url.path == "/api" or request.url.path.startswith("/api/")):
            req_id = getattr(request.state, "request_id", container.id_gen.new_id("req"))
            return _problem_response(
                status=404,
                code="NOT_FOUND",
                title="Endpoint not found",
                detail=t("error.endpoint_not_found", path=request.url.path),
                instance=request.url.path,
                request_id=req_id,
            )
        return await http_exception_handler(request, exc)


def _mount_spa(app: FastAPI, cfg: Settings, container: AppContainer) -> None:
    dist_dir = (
        Path(cfg.static_dist_dir)
        if cfg.static_dist_dir.strip()
        else Path(__file__).resolve().parents[3] / "clients" / "web" / "dist"
    )
    if not (dist_dir.exists() and (dist_dir / "index.html").exists()):
        return

    dist_root = dist_dir.resolve()
    assets_dir = dist_dir / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="spa_assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str) -> Response:
        if full_path == "api" or full_path.startswith("api/"):
            return _problem_response(
                status=404,
                code="NOT_FOUND",
                title="Endpoint not found",
                detail=t("error.endpoint_not_found", path=f"/{full_path}"),
                instance=f"/{full_path}",
                request_id=container.id_gen.new_id("req"),
            )
        if full_path:
            candidate = (dist_root / full_path).resolve()
            if candidate.is_relative_to(dist_root) and candidate.is_file():
                return FileResponse(candidate)
        return FileResponse(dist_root / "index.html")


def create_app(
    settings: Settings | None = None,
    *,
    container_override: AppContainer | None = None,
) -> FastAPI:
    cfg = settings or Settings()
    container = container_override or AppContainer.build(cfg)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.container = container
        await container.startup()
        try:
            yield
        finally:
            await container.shutdown()

    app = FastAPI(
        title="OnCue API",
        version=__version__,
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
        lifespan=lifespan,
    )
    app.state.container = container
    _register_middleware(app, cfg, container)
    _register_exception_handlers(app, container)

    for router in (
        system.router,
        auth.router,
        me.router,
        admin.router,
        tasks.router,
        negotiations.router,
        attachments.router,
        facts.router,
        orchestration.router,
        organizations.router,
        integrations.router,
        mcp_server.router,
        scopes.router,
        scopes.catchall_router,
    ):
        app.include_router(router)
    for ext in container.commercial_extensions:
        ext_router = ext.get_api_router(container)
        if ext_router is not None:
            app.include_router(ext_router)

    _mount_spa(app, cfg, container)
    return app
