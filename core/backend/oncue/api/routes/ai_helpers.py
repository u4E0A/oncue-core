"""Shared helpers for AI-powered HTTP route endpoints."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from oncue.api.deps import AppContainer
from oncue.domain.errors import LLMNotConfiguredError, LLMUpstreamError
from oncue.domain.models import Principal, PromptKey
from oncue.domain.ports import LLMProvider, LLMRole
from oncue.domain.prompts import PROMPT_SPECS


@asynccontextmanager
async def user_ai_call(
    container: AppContainer,
    principal: Principal,
    *,
    role: LLMRole = "extraction",
    prompt_key: PromptKey,
    unconfigured_detail: str,
) -> AsyncIterator[tuple[LLMProvider, str]]:
    """Validate LLM config, consume quota before execution, and refund on upstream failure."""
    llm = container.llm_provider.for_user(principal.user_id)
    if not llm.is_configured():
        raise LLMNotConfiguredError(unconfigured_detail)
    charged = False
    if principal.user_id:
        container.auth_service.consume_ai_quota_or_raise(principal.user_id)
        charged = True
    with container.uow_factory() as uow:
        override = uow.admin.get_active_prompt(prompt_key)
    prompt_tpl = override.content if override is not None else PROMPT_SPECS[prompt_key].default_content
    try:
        yield llm, prompt_tpl
    except LLMUpstreamError:
        if charged and principal.user_id:
            container.auth_service.refund_ai_quota(principal.user_id)
        raise
