"""Real OpenAI-compatible & Ollama BYOK LLMProvider (strictly zero mock fallback)."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from typing import Any, Literal, TypeVar, cast
from urllib.parse import urlparse

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, SecretStr

from oncue.domain.errors import LLMNotConfiguredError, LLMUpstreamError
from oncue.domain.ports import LLMRole, SecretCipher, UnitOfWork
from oncue.infra.config import Settings

TModel = TypeVar("TModel")

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)


def _coerce_content_text(content: Any) -> str:
    """Extract plain string from LangChain AIMessage string or structured block content."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return str(content or "")


def _extract_json_payload(raw_text: str) -> str:
    """Extract clean JSON object text from markdown fences or surrounding commentary."""
    candidate = raw_text.strip()
    fence_match = _JSON_FENCE_RE.search(candidate)
    if fence_match:
        candidate = fence_match.group(1).strip()
    start = candidate.find("{")
    end = candidate.rfind("}")
    if 0 <= start < end:
        candidate = candidate[start : end + 1].strip()
    return candidate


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
        force_instance: bool = False,
    ) -> None:
        self._settings = settings
        self._uow_factory = uow_factory
        self._cipher = cipher
        self._user_id = user_id
        self._force_instance = force_instance

    def for_user(self, user_id: str | None) -> OpenAICompatibleLLMProvider:
        return OpenAICompatibleLLMProvider(
            settings=self._settings,
            uow_factory=self._uow_factory,
            cipher=self._cipher,
            user_id=user_id,
            force_instance=False,
        )

    def for_instance(self) -> OpenAICompatibleLLMProvider:
        return OpenAICompatibleLLMProvider(
            settings=self._settings,
            uow_factory=self._uow_factory,
            cipher=self._cipher,
            user_id=None,
            force_instance=True,
        )

    def is_configured(self, role: LLMRole = "extraction") -> bool:
        try:
            self._resolve_endpoint_with_origin(role)
            return True
        except LLMNotConfiguredError:
            return False

    def resolve_source(self, role: LLMRole = "extraction") -> Literal["user_byok", "managed_official", "none"]:
        try:
            _, _, _, origin = self._resolve_endpoint_with_origin(role)
            return "user_byok" if origin == "user_byok" else "managed_official"
        except LLMNotConfiguredError:
            return "none"

    def resolve_admin_source(self, role: LLMRole = "extraction") -> Literal["admin_db", "env", "none"]:
        try:
            _, _, _, origin = self.for_instance()._resolve_endpoint_with_origin(role)
            if origin == "admin_db":
                return "admin_db"
            if origin == "env":
                return "env"
            return "none"
        except LLMNotConfiguredError:
            return "none"

    def _resolve_endpoint(self, role: LLMRole) -> tuple[str, str, str]:
        base_url, api_key, model, _ = self._resolve_endpoint_with_origin(role)
        return base_url, api_key, model

    def _resolve_endpoint_with_origin(
        self, role: LLMRole
    ) -> tuple[str, str, str, Literal["user_byok", "admin_db", "env"]]:
        base_url = ""
        api_key = ""
        model = ""
        origin: Literal["user_byok", "admin_db", "env"] = "env"

        with self._uow_factory() as uow:
            inst = uow.admin.get_settings()
            rec = (
                uow.users.get_llm_config(self._user_id)
                if (self._user_id and not self._force_instance and inst.allow_user_byok)
                else None
            )

        if rec is not None:
            origin = "user_byok"
            base_url = rec.base_url.strip().rstrip("/")
            api_key = self._cipher.decrypt(rec.api_key_encrypted)
            if role == "planning" and rec.planning_model:
                model = rec.planning_model.strip()
            elif role == "negotiation" and rec.negotiation_model:
                model = rec.negotiation_model.strip()
            else:
                model = rec.model.strip()
        elif inst.llm_base_url.strip() and inst.llm_model.strip():
            origin = "admin_db"
            base_url = inst.llm_base_url.strip().rstrip("/")
            api_key = self._cipher.decrypt(inst.llm_api_key_encrypted) if inst.llm_api_key_encrypted else ""
            if role == "planning" and inst.llm_planning_model.strip():
                model = inst.llm_planning_model.strip()
            elif role == "negotiation" and inst.llm_negotiation_model.strip():
                model = inst.llm_negotiation_model.strip()
            else:
                model = inst.llm_model.strip()
        else:
            origin = "env"
            base_url = self._settings.llm_base_url.strip().rstrip("/")
            api_key = self._settings.llm_api_key.strip()
            if role == "planning" and self._settings.llm_planning_model.strip():
                model = self._settings.llm_planning_model.strip()
            elif role == "negotiation" and self._settings.llm_negotiation_model.strip():
                model = self._settings.llm_negotiation_model.strip()
            else:
                model = self._settings.llm_model.strip()

        if not base_url or not model:
            raise LLMNotConfiguredError(
                "尚未配置可用服务端大模型，请联系管理员在系统后台配置，或使用确定性快速直建。"
            )

        host = (urlparse(base_url).hostname or "").lower()
        is_local = host in {"127.0.0.1", "localhost", "::1"}
        if not api_key:
            if is_local:
                api_key = "ollama"
            else:
                raise LLMNotConfiguredError(
                    "尚未配置服务端大模型 API Key，请联系管理员在系统后台完善配置。"
                )

        return base_url, api_key, model, origin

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

        # 3rd fallback for OpenAI-compatible gateways/models lacking native tool/json_schema support
        try:
            schema_json = json.dumps(schema_cls.model_json_schema(), ensure_ascii=False)
            json_instruction = (
                "Return ONLY a valid JSON object matching this JSON Schema (no markdown fences or commentary):\n"
                f"{schema_json}"
            )
            fallback_messages: list[SystemMessage | HumanMessage] = [
                SystemMessage(content=json_instruction),
                *lc_messages,
            ]
            resp = await client.ainvoke(fallback_messages)
            payload = _extract_json_payload(_coerce_content_text(resp.content))
            if not payload:
                raise ValueError("Plain JSON fallback returned empty response")
            return cast(TModel, schema_cls.model_validate_json(payload))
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
