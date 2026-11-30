"""Real OpenAI-compatible & Ollama BYOK LLMProvider (strictly zero mock fallback)."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any, TypeVar, cast
from urllib.parse import urlparse

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, SecretStr

from oncue.domain.errors import LLMNotConfiguredError, LLMUpstreamError
from oncue.domain.ports import LLMRole, SecretCipher, UnitOfWork
from oncue.infra.config import Settings

TModel = TypeVar("TModel")


class OpenAICompatibleLLMProvider:
    """Real BYOK provider supporting OpenAI, DeepSeek, OpenRouter, vLLM, and Ollama."""

    provider_id = "openai_compatible"

    def __init__(
        self,
        *,
        settings: Settings,
        uow_factory: Callable[[], UnitOfWork],
        cipher: SecretCipher,
        user_id: str | None = None,
    ) -> None:
        self._settings = settings
        self._uow_factory = uow_factory
        self._cipher = cipher
        self._user_id = user_id

    def for_user(self, user_id: str | None) -> OpenAICompatibleLLMProvider:
        return OpenAICompatibleLLMProvider(
            settings=self._settings,
            uow_factory=self._uow_factory,
            cipher=self._cipher,
            user_id=user_id,
        )

    def is_configured(self, role: LLMRole = "extraction") -> bool:
        try:
            self._resolve_endpoint(role)
            return True
        except LLMNotConfiguredError:
            return False

    def _resolve_endpoint(self, role: LLMRole) -> tuple[str, str, str]:
        base_url = self._settings.llm_base_url.strip()
        api_key = self._settings.llm_api_key.strip()
        model = self._settings.llm_model.strip()

        if self._user_id:
            with self._uow_factory() as uow:
                rec = uow.users.get_llm_config(self._user_id)
                if rec is not None:
                    base_url = rec.base_url.strip()
                    decrypted = self._cipher.decrypt(rec.api_key_encrypted)
                    if decrypted:
                        api_key = decrypted
                    if role == "planning" and rec.planning_model:
                        model = rec.planning_model.strip()
                    elif role == "negotiation" and rec.negotiation_model:
                        model = rec.negotiation_model.strip()
                    else:
                        model = rec.model.strip()
        else:
            if role == "planning" and self._settings.llm_planning_model.strip():
                model = self._settings.llm_planning_model.strip()
            elif role == "negotiation" and self._settings.llm_negotiation_model.strip():
                model = self._settings.llm_negotiation_model.strip()

        if not base_url or not model:
            raise LLMNotConfiguredError(
                "尚未配置可用大模型（Base URL 或 Model 为空）。"
                "请在「设置 → AI 模型」配置真实模型，或使用确定性结构化直建。"
            )

        host = (urlparse(base_url).hostname or "").lower()
        is_local = host in {"127.0.0.1", "localhost", "::1"}
        if not api_key:
            if is_local:
                api_key = "ollama"
            else:
                raise LLMNotConfiguredError("尚未配置外部大模型 API Key。请在「设置 → AI 模型」中填写有效密钥。")

        return base_url, api_key, model

    def _build_client(self, role: LLMRole, temperature: float, timeout_seconds: float) -> tuple[ChatOpenAI, str]:
        base_url, api_key, model = self._resolve_endpoint(role)
        client = ChatOpenAI(
            base_url=base_url,
            api_key=SecretStr(api_key),
            model=model,
            temperature=temperature,
            timeout=timeout_seconds,
            max_retries=1,
        )
        return client, model

    async def generate_structured(
        self,
        *,
        role: LLMRole,
        messages: list[dict[str, str]],
        output_schema: type[TModel],
        temperature: float = 0.0,
        timeout_seconds: float = 60.0,
    ) -> TModel:
        client, _ = self._build_client(role, temperature, timeout_seconds)
        lc_messages: list[SystemMessage | HumanMessage] = []
        for msg in messages:
            if msg.get("role") == "system":
                lc_messages.append(SystemMessage(content=msg.get("content", "")))
            else:
                lc_messages.append(HumanMessage(content=msg.get("content", "")))

        schema_cls = cast(type[BaseModel], output_schema)
        last_exc: Exception | None = None
        for method in (None, "json_schema"):
            try:
                structured = (
                    client.with_structured_output(schema_cls)
                    if method is None
                    else client.with_structured_output(schema_cls, method=method)
                )
                result = await structured.ainvoke(lc_messages)
                if result is None:
                    raise ValueError("Structured output returned empty response")
                if isinstance(result, output_schema):
                    return result
                validator = getattr(output_schema, "model_validate", None)
                if callable(validator):
                    return cast(TModel, validator(result))
                return cast(TModel, result)
            except LLMNotConfiguredError:
                raise
            except Exception as exc:
                last_exc = exc
        raise LLMUpstreamError(
            f"大模型结构化调用失败: {last_exc}",
            meta={"role": role},
        ) from last_exc

    async def test_connection(self, *, role: LLMRole = "extraction") -> dict[str, Any]:
        client, model = self._build_client(role, temperature=0.0, timeout_seconds=30.0)
        t0 = time.perf_counter()
        try:
            resp = await client.ainvoke([HumanMessage(content="Reply with just: OK")])
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            content_text = str(resp.content or "").strip()
            reasoning_text = str(resp.additional_kwargs.get("reasoning_content") or "").strip()
            if not content_text and not reasoning_text:
                raise ValueError("Model returned an empty response body.")
            preview = content_text[:80] if content_text else "OK (reasoning model)"
            return {
                "ok": True,
                "model": model,
                "latency_ms": elapsed_ms,
                "preview": preview,
            }
        except Exception as exc:
            raise LLMUpstreamError(
                f"模型连通性测试失败: {exc}",
                meta={"model": model},
            ) from exc
