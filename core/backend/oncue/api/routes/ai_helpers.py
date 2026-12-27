"""Shared helpers for AI-powered HTTP route endpoints with Bot BYOK isolation & idempotent ledger."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from oncue.api.deps import AppContainer
from oncue.domain.errors import LLMNotConfiguredError, LLMUpstreamError
from oncue.domain.models import Principal, PromptKey
from oncue.domain.ports import LLMProvider, LLMRole
from oncue.domain.prompts import PROMPT_SPECS
from oncue.domain.services.resource_owner import resolve_scope_resource_owner


@asynccontextmanager
async def user_ai_call(
    container: AppContainer,
    principal: Principal,
    *,
    scope_id: str | None = None,
    role: LLMRole = "extraction",
    prompt_key: PromptKey,
    unconfigured_detail: str,
) -> AsyncIterator[tuple[LLMProvider, str]]:
    """Validate LLM config, consume idempotent quota ledger, and refund on upstream failure."""
    llm = container.llm_provider.for_principal(principal, scope_id=scope_id)
    if not llm.is_configured(role):
        raise LLMNotConfiguredError(unconfigured_detail)

    with container.uow_factory() as uow:
        owner_type, owner_id = resolve_scope_resource_owner(
            uow, scope_id, principal=principal, fallback_user_id=principal.user_id
        )
        override = uow.admin.get_active_prompt(prompt_key)

    quota_req_id: str | None = None
    resolve_source_fn = getattr(llm, "resolve_source", None)
    actual_source = resolve_source_fn(role) if callable(resolve_source_fn) else None
    if owner_id and actual_source != "user_byok":
        allow_byok = (
            False
            if actual_source == "managed_official"
            else (
                principal.principal_type != "bot"
                or (principal.bot_kind == "personal" and scope_id == f"personal/{principal.user_id}")
            )
        )
        _snap, quota_req_id = container.auth_service.consume_ai_quota_or_raise(
            owner_id,
            owner_type=owner_type,
            scope_id=scope_id,
            actor_user_id=principal.user_id,
            token_id=principal.token_id,
            allow_byok=allow_byok,
        )
        if not quota_req_id:
            quota_req_id = None

    prompt_tpl = override.content if override is not None else PROMPT_SPECS[prompt_key].default_content
    try:
        yield llm, prompt_tpl
    except LLMUpstreamError:
        if quota_req_id:
            container.auth_service.refund_ai_quota_by_request(quota_req_id)
        raise
