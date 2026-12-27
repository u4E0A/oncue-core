"""Real OpenAI-compatible & Ollama BYOK LLMProvider (strictly zero mock fallback)."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any, Literal, TypeVar, cast
from urllib.parse import urlparse

import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, SecretStr

from oncue.domain.errors import LLMNotConfiguredError, LLMUpstreamError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.ports import LLMRole, SecretCipher, UnitOfWork
from oncue.infra.config import Settings
from oncue.infra.net_guard import validate_outbound_url

TModel = TypeVar("TModel")

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


@dataclass(frozen=True, slots=True)
class _ResolvedEndpoint:
    base_url: str
    api_key: str
    model: str
    origin: Literal["user_byok", "admin_db", "env"]
    allow_loopback: bool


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


def _pick_role_model(
    role: LLMRole,
    primary: str,
    planning: str = "",
    negotiation: str = "",
) -> str:
    if role == "planning" and planning.strip():
        return planning.strip()
    if role == "negotiation" and negotiation.strip():
        return negotiation.strip()
    return primary.strip()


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

    def for_principal(self, principal: Any, *, scope_id: str | None = None) -> OpenAICompatibleLLMProvider:
        """Resolve LLM provider strictly isolating Bots from creator's personal BYOK key."""
        p_type = getattr(principal, "principal_type", "user")
        bot_kind = getattr(principal, "bot_kind", None)
        uid = getattr(principal, "user_id", None)
        if p_type == "bot":
            # Workspace and organization Bots NEVER load the creator's personal BYOK credentials.
            if bot_kind == "personal" and uid and scope_id == f"personal/{uid}":
                return self.for_user(uid)
            return self.for_instance()
        return self.for_user(uid)

    def is_configured(self, role: LLMRole = "extraction") -> bool:
        try:
            self._resolve_endpoint_spec(role=role)
            return True
        except (LLMNotConfiguredError, ValidationError):
            return False

    def resolve_source(self, role: LLMRole = "extraction") -> Literal["user_byok", "managed_official", "none"]:
        try:
            ep = self._resolve_endpoint_spec(role=role)
            return "user_byok" if ep.origin == "user_byok" else "managed_official"
        except (LLMNotConfiguredError, ValidationError):
            return "none"

    def resolve_admin_source(self, role: LLMRole = "extraction") -> Literal["admin_db", "env", "none"]:
        try:
            ep = self.for_instance()._resolve_endpoint_spec(role=role)
            return ep.origin if ep.origin in {"admin_db", "env"} else "none"
        except (LLMNotConfiguredError, ValidationError):
            return "none"

    def _resolve_endpoint(self, role: LLMRole = "extraction") -> tuple[str, str, str]:
        ep = self._resolve_endpoint_spec(role=role)
        return ep.base_url, ep.api_key, ep.model

    def _resolve_endpoint_spec(
        self,
        *,
        role: LLMRole = "extraction",
        base_url_override: str = "",
        api_key_override: str = "",
        model_override: str = "",
        allow_override_mode: bool = False,
        validate_url: bool = True,
        require_model: bool = True,
        require_api_key: bool = True,
    ) -> _ResolvedEndpoint:
        with self._uow_factory() as uow:
            inst = uow.admin.get_settings()
            rec = (
                uow.users.get_llm_config(self._user_id)
                if (self._user_id and not self._force_instance and inst.allow_user_byok)
                else None
            )

        clean_base_override = base_url_override.strip().rstrip("/")
        clean_key_override = api_key_override.strip()
        clean_model_override = model_override.strip()

        if allow_override_mode:
            if not self._force_instance:
                # Security: never leak or fall back to admin/env credentials for user-side tests or model discovery.
                origin: Literal["user_byok", "admin_db", "env"] = "user_byok"
                allow_loopback = False
                saved_base = rec.base_url.strip().rstrip("/") if rec else ""
                base_url = clean_base_override or saved_base
                same_endpoint = rec is not None and (not clean_base_override or clean_base_override == saved_base)
                if clean_key_override:
                    api_key = clean_key_override
                elif same_endpoint and rec is not None and rec.api_key_encrypted:
                    api_key = self._cipher.decrypt(rec.api_key_encrypted)
                else:
                    api_key = ""
                saved_model = (
                    _pick_role_model(role, rec.model, rec.planning_model or "", rec.negotiation_model or "")
                    if rec is not None
                    else ""
                )
                model = clean_model_override or saved_model
            else:
                has_admin_db = bool(inst.llm_base_url.strip() and inst.llm_model.strip())
                origin = "admin_db" if has_admin_db else "env"
                allow_loopback = True
                saved_base = inst.llm_base_url.strip().rstrip("/") or self._settings.llm_base_url.strip().rstrip("/")
                base_url = clean_base_override or saved_base
                same_endpoint = not clean_base_override or clean_base_override == saved_base
                if clean_key_override:
                    api_key = clean_key_override
                elif same_endpoint and inst.llm_api_key_encrypted:
                    api_key = self._cipher.decrypt(inst.llm_api_key_encrypted)
                elif same_endpoint:
                    api_key = self._settings.llm_api_key.strip()
                else:
                    api_key = ""
                saved_model = (
                    _pick_role_model(role, inst.llm_model, inst.llm_planning_model, inst.llm_negotiation_model)
                    if has_admin_db
                    else _pick_role_model(
                        role,
                        self._settings.llm_model,
                        self._settings.llm_planning_model,
                        self._settings.llm_negotiation_model,
                    )
                )
                model = clean_model_override or saved_model
        else:
            if rec is not None:
                origin = "user_byok"
                base_url = rec.base_url.strip().rstrip("/")
                api_key = self._cipher.decrypt(rec.api_key_encrypted) if rec.api_key_encrypted else ""
                model = _pick_role_model(role, rec.model, rec.planning_model or "", rec.negotiation_model or "")
            elif inst.llm_base_url.strip() and inst.llm_model.strip():
                origin = "admin_db"
                base_url = inst.llm_base_url.strip().rstrip("/")
                api_key = self._cipher.decrypt(inst.llm_api_key_encrypted) if inst.llm_api_key_encrypted else ""
                model = _pick_role_model(role, inst.llm_model, inst.llm_planning_model, inst.llm_negotiation_model)
            else:
                origin = "env"
                base_url = self._settings.llm_base_url.strip().rstrip("/")
                api_key = self._settings.llm_api_key.strip()
                model = _pick_role_model(
                    role,
                    self._settings.llm_model,
                    self._settings.llm_planning_model,
                    self._settings.llm_negotiation_model,
                )
            allow_loopback = origin != "user_byok"

        if not base_url or (require_model and not model):
            msg = (
                t("llm.missing_config_user")
                if allow_override_mode
                else t("llm.missing_config_admin")
            )
            raise LLMNotConfiguredError(msg)

        if validate_url:
            base_url = validate_outbound_url(
                base_url,
                allow_private=self._settings.allow_private_outbound_urls,
                allow_loopback=allow_loopback,
                field_label=t("url.llm_endpoint_label"),
            ).rstrip("/")

        host = (urlparse(base_url).hostname or "").lower()
        if not api_key and allow_loopback and host in _LOOPBACK_HOSTS:
            api_key = "ollama"
        if require_api_key and not api_key:
            msg = (
                t("llm.missing_key_user")
                if allow_override_mode
                else t("llm.missing_key_admin")
            )
            raise LLMNotConfiguredError(msg)

        return _ResolvedEndpoint(
            base_url=base_url,
            api_key=api_key,
            model=model,
            origin=origin,
            allow_loopback=allow_loopback,
        )

    def _chat_client_from_endpoint(
        self,
        ep: _ResolvedEndpoint,
        *,
        temperature: float,
        timeout_seconds: float,
    ) -> ChatOpenAI:
        return ChatOpenAI(
            base_url=ep.base_url,
            api_key=SecretStr(ep.api_key),
            model=ep.model,
            temperature=temperature,
            timeout=timeout_seconds,
            max_retries=1,
            max_completion_tokens=self._settings.llm_max_output_tokens,
        )

    def _build_client(
        self,
        role: LLMRole,
        temperature: float,
        timeout_seconds: float,
    ) -> tuple[ChatOpenAI, str]:
        ep = self._resolve_endpoint_spec(role=role)
        return self._chat_client_from_endpoint(ep, temperature=temperature, timeout_seconds=timeout_seconds), ep.model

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
        lc_messages: list[SystemMessage | HumanMessage] = [
            SystemMessage(content=msg.get("content", ""))
            if msg.get("role") == "system"
            else HumanMessage(content=msg.get("content", ""))
            for msg in messages
        ]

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
            t("llm.call_failed", error=last_exc),
            meta={"role": role},
        ) from last_exc

    async def test_connection(
        self,
        *,
        role: LLMRole = "extraction",
        base_url_override: str = "",
        api_key_override: str = "",
        model_override: str = "",
    ) -> dict[str, Any]:
        has_override = bool(base_url_override.strip() or api_key_override.strip() or model_override.strip())
        ep = self._resolve_endpoint_spec(
            role=role,
            base_url_override=base_url_override,
            api_key_override=api_key_override,
            model_override=model_override,
            allow_override_mode=has_override,
        )
        client = self._chat_client_from_endpoint(ep, temperature=0.0, timeout_seconds=30.0)
        t0 = time.perf_counter()
        try:
            resp = await client.ainvoke([HumanMessage(content="Reply with just: OK")])
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            content_text = _coerce_content_text(resp.content).strip()
            reasoning_text = str(resp.additional_kwargs.get("reasoning_content") or "").strip()
            if not content_text and not reasoning_text:
                raise ValueError("Model returned an empty response body.")
            preview = content_text[:80] if content_text else "OK (reasoning model)"
            return {
                "ok": True,
                "model": ep.model,
                "latency_ms": elapsed_ms,
                "preview": preview,
            }
        except Exception as exc:
            raise LLMUpstreamError(
                t("llm.test_failed", error=exc),
                meta={"model": ep.model},
            ) from exc

    async def list_models(
        self,
        *,
        base_url_override: str = "",
        api_key_override: str = "",
    ) -> dict[str, Any]:
        try:
            ep = self._resolve_endpoint_spec(
                base_url_override=base_url_override,
                api_key_override=api_key_override,
                allow_override_mode=True,
                validate_url=False,
                require_model=False,
                require_api_key=False,
            )
            base_url = ep.base_url
            api_key = ep.api_key
            allow_loopback = ep.allow_loopback
        except LLMNotConfiguredError:
            base_url = ""
            api_key = ""
            allow_loopback = bool(self._force_instance)

        parsed = urlparse(base_url)
        if not base_url or parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return {
                "ok": False,
                "models": [],
                "latency_ms": 0,
                "error": t("llm.models_bad_url"),
            }
        try:
            base_url = validate_outbound_url(
                base_url,
                allow_private=self._settings.allow_private_outbound_urls,
                allow_loopback=allow_loopback,
                field_label=t("url.llm_endpoint_label"),
            ).rstrip("/")
        except ValidationError as exc:
            return {
                "ok": False,
                "models": [],
                "latency_ms": 0,
                "error": exc.detail,
            }

        headers: dict[str, str] = {"Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        candidates = [f"{base_url}/models"]
        if not base_url.endswith("/v1"):
            candidates.append(f"{base_url}/v1/models")

        t0 = time.perf_counter()
        last_err = t("llm.models_no_list")
        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
                for idx, url in enumerate(candidates):
                    resp = await client.get(url, headers=headers)
                    if resp.status_code == 404 and idx + 1 < len(candidates):
                        continue
                    if resp.status_code >= 400:
                        last_err = t("llm.models_upstream_status", status=resp.status_code)
                        continue
                    payload = resp.json()
                    models = self._extract_model_ids(payload)
                    elapsed_ms = int((time.perf_counter() - t0) * 1000)
                    if not models:
                        return {
                            "ok": False,
                            "models": [],
                            "latency_ms": elapsed_ms,
                            "error": t("llm.models_empty"),
                        }
                    return {
                        "ok": True,
                        "models": models,
                        "latency_ms": elapsed_ms,
                        "error": None,
                    }
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc) or exc.__class__.__name__

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "ok": False,
            "models": [],
            "latency_ms": elapsed_ms,
            "error": t("llm.models_failed", error=last_err),
        }

    @staticmethod
    def _extract_model_ids(payload: Any) -> list[str]:
        found: set[str] = set()

        def _collect(items: Iterable[Any], keys: tuple[str, ...]) -> None:
            for item in items:
                if isinstance(item, str) and item.strip():
                    found.add(item.strip())
                elif isinstance(item, dict):
                    for key in keys:
                        val = item.get(key)
                        if isinstance(val, str) and val.strip():
                            found.add(val.strip())
                            break

        if isinstance(payload, dict):
            if isinstance(payload.get("data"), list):
                _collect(payload["data"], ("id",))
            if isinstance(payload.get("models"), list):
                _collect(payload["models"], ("name", "model", "id"))
        elif isinstance(payload, list):
            _collect(payload, ("id",))
        return sorted(found)
