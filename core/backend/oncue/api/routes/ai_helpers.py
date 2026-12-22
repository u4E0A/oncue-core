"""Shared helpers for AI-powered HTTP route endpoints."""

from __future__ import annotations

from oncue.api.deps import AppContainer
from oncue.domain.errors import LLMNotConfiguredError
from oncue.domain.models import Principal, PromptKey
from oncue.domain.ports import LLMProvider
from oncue.domain.prompts import PROMPT_SPECS


def prepare_user_ai_call(
    container: AppContainer,
    principal: Principal,
    *,
    prompt_key: PromptKey,
    unconfigured_detail: str,
) -> tuple[LLMProvider, str]:
    """Ensure user LLM is configured, charge quota once validated, and return active prompt template."""
    llm = container.llm_provider.for_user(principal.user_id)
    if not llm.is_configured():
        raise LLMNotConfiguredError(unconfigured_detail)
    if principal.user_id:
        container.auth_service.consume_ai_quota_or_raise(principal.user_id)
    with container.uow_factory() as uow:
        override = uow.admin.get_active_prompt(prompt_key)
    prompt_tpl = override.content if override is not None else PROMPT_SPECS[prompt_key].default_content
    return llm, prompt_tpl
