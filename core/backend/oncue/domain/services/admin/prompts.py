"""Prompt strategy registry lookup and DB-backed version management."""

from __future__ import annotations

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import PromptKey, PromptTemplateRecord, User
from oncue.domain.ports import Clock, IdGenerator, UoWFactory
from oncue.domain.prompts import PROMPT_KEY_ORDER, PROMPT_SPECS, PromptSpec
from oncue.domain.services.admin.audit import append_audit_log
from oncue.domain.services.types import PromptViewDict


def validate_prompt_key(prompt_key: str) -> PromptSpec:
    if prompt_key not in PROMPT_SPECS:
        raise NotFoundError(t("admin.prompt_unknown", prompt_key=prompt_key))
    return PROMPT_SPECS[prompt_key]


def build_prompt_view(
    spec: PromptSpec,
    active: PromptTemplateRecord | None,
    versions: list[PromptTemplateRecord],
) -> PromptViewDict:
    return {
        "prompt_key": spec.key,
        "title": t(f"prompt.{spec.key}.title"),
        "description": t(f"prompt.{spec.key}.description"),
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
            raise ValidationError(t("admin.prompt_empty"))
        if len(clean_content) > 16000:
            raise ValidationError(t("admin.prompt_too_long"))
        clean_note = change_note.strip()[:200]
        now = self._clock.now()
        actor_label = f"@{actor.username}"
        key: PromptKey = spec.key
        with self._uow_factory() as uow:
            loc = uow.admin.get_settings().default_locale
            rec = uow.admin.save_prompt_version(
                prompt_key=key,
                content=clean_content,
                change_note=clean_note,
                updated_by=actor_label,
                created_at=now,
            )
            audit_summary = t("admin.audit.prompt_updated", locale=loc, prompt_key=key, version=rec.version)
            if clean_note:
                audit_summary = f"{audit_summary}: {clean_note}" if loc == "en" else f"{audit_summary}：{clean_note}"
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id=actor.user_id,
                actor_label=actor_label,
                action="prompt.updated",
                target_type="prompt_template",
                target_id=key,
                summary=audit_summary,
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
            loc = uow.admin.get_settings().default_locale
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
                    summary=t("admin.audit.prompt_reset", locale=loc, prompt_key=key),
                    meta={"prompt_key": key},
                    now=now,
                )
            else:
                active = uow.admin.activate_prompt_version(key, version)
                if active is None:
                    raise NotFoundError(t("admin.prompt_version_missing", prompt_key=key, version=version))
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=actor_label,
                    action="prompt.rolled_back",
                    target_type="prompt_template",
                    target_id=key,
                    summary=t("admin.audit.prompt_rollback", locale=loc, prompt_key=key, version=version),
                    meta={"prompt_key": key, "version": version},
                    now=now,
                )
            versions = uow.admin.list_prompt_versions(key, limit=20)
            uow.commit()
            return build_prompt_view(spec, active, versions)
