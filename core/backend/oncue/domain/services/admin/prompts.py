"""Prompt strategy registry lookup and DB-backed version management."""

from __future__ import annotations

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.models import PromptKey, PromptTemplateRecord, User
from oncue.domain.ports import Clock, IdGenerator, UoWFactory
from oncue.domain.prompts import PROMPT_KEY_ORDER, PROMPT_SPECS, PromptSpec
from oncue.domain.services.admin.audit import append_audit_log
from oncue.domain.services.types import PromptViewDict


def validate_prompt_key(prompt_key: str) -> PromptSpec:
    if prompt_key not in PROMPT_SPECS:
        raise NotFoundError(f"未知 Prompt 策略键：'{prompt_key}'。")
    return PROMPT_SPECS[prompt_key]


def build_prompt_view(
    spec: PromptSpec,
    active: PromptTemplateRecord | None,
    versions: list[PromptTemplateRecord],
) -> PromptViewDict:
    return {
        "prompt_key": spec.key,
        "title": spec.title,
        "description": spec.description,
        "role": spec.role,
        "variables": list(spec.variables),
        "default_content": spec.default_content,
        "active_content": active.content if active is not None else spec.default_content,
        "active_version": active.version if active is not None else 0,
        "is_override": active is not None,
        "updated_by": active.updated_by if active is not None else None,
        "updated_at": active.created_at.isoformat() if active and active.created_at else None,
        "versions": [
            {
                "version": v.version,
                "content": v.content,
                "is_active": v.is_active,
                "change_note": v.change_note,
                "updated_by": v.updated_by,
                "created_at": v.created_at.isoformat() if v.created_at else None,
            }
            for v in versions
        ],
    }


class AdminPromptsMixin:
    """Prompt template version management methods mixed into AdminService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator

    def list_prompts(self) -> list[PromptViewDict]:
        with self._uow_factory() as uow:
            active_map = {rec.prompt_key: rec for rec in uow.admin.list_active_prompts()}
            return [
                build_prompt_view(
                    PROMPT_SPECS[key],
                    active_map.get(key),
                    uow.admin.list_prompt_versions(key, limit=20),
                )
                for key in PROMPT_KEY_ORDER
            ]

    def update_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        content: str,
        change_note: str = "",
    ) -> PromptViewDict:
        spec = validate_prompt_key(prompt_key)
        clean_content = content.strip()
        if not clean_content:
            raise ValidationError("Prompt 模板内容不能为空。")
        if len(clean_content) > 16000:
            raise ValidationError("Prompt 模板内容不得超过 16000 字符。")
        clean_note = change_note.strip()[:200]
        now = self._clock.now()
        actor_label = f"@{actor.username}"
        key: PromptKey = spec.key
        with self._uow_factory() as uow:
            rec = uow.admin.save_prompt_version(
                prompt_key=key,
                content=clean_content,
                change_note=clean_note,
                updated_by=actor_label,
                created_at=now,
            )
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id=actor.user_id,
                actor_label=actor_label,
                action="prompt.updated",
                target_type="prompt_template",
                target_id=key,
                summary=f"更新 Prompt 策略 {key}（v{rec.version}）" + (f"：{clean_note}" if clean_note else ""),
                meta={"prompt_key": key, "version": rec.version, "change_note": clean_note},
                now=now,
            )
            versions = uow.admin.list_prompt_versions(key, limit=20)
            uow.commit()
            return build_prompt_view(spec, rec, versions)

    def rollback_prompt(
        self,
        actor: User,
        prompt_key: str,
        *,
        version: int | None = None,
    ) -> PromptViewDict:
        spec = validate_prompt_key(prompt_key)
        now = self._clock.now()
        actor_label = f"@{actor.username}"
        key: PromptKey = spec.key
        with self._uow_factory() as uow:
            if version is None or version == 0:
                uow.admin.deactivate_prompt_overrides(key)
                active: PromptTemplateRecord | None = None
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=actor_label,
                    action="prompt.reset_default",
                    target_type="prompt_template",
                    target_id=key,
                    summary=f"将 Prompt 策略 {key} 恢复为内置默认模板",
                    meta={"prompt_key": key},
                    now=now,
                )
            else:
                active = uow.admin.activate_prompt_version(key, version)
                if active is None:
                    raise NotFoundError(f"未找到 Prompt {key} 的第 {version} 版记录。")
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=actor_label,
                    action="prompt.rolled_back",
                    target_type="prompt_template",
                    target_id=key,
                    summary=f"将 Prompt 策略 {key} 回滚至 v{version}",
                    meta={"prompt_key": key, "version": version},
                    now=now,
                )
            versions = uow.admin.list_prompt_versions(key, limit=20)
            uow.commit()
            return build_prompt_view(spec, active, versions)
