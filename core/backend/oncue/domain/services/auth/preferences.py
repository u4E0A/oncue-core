"""User schedule/privacy preferences, BYOK LLM configuration, and AI quota ledger accounting."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import AIQuotaExceededError, ForbiddenScopeError, NotFoundError, ValidationError
from oncue.domain.i18n import SUPPORTED_LOCALES, normalize_locale, t
from oncue.domain.models import (
    UNDO_GRACE_SECONDS,
    AIQuotaSnapshot,
    DirectAddPolicy,
    InstanceSettings,
    LLMConfigRecord,
    SearchVisibility,
    SubjectType,
    TaskState,
    TimeMode,
    User,
    UserPreferences,
    WorkPreset,
)
from oncue.domain.ports import Clock, IdGenerator, SecretCipher, UnitOfWork, UoWFactory
from oncue.domain.rules.notifications import compute_delivery_time
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import count_free_owned_organizations, validate_timezone

_VALID_SEARCH_VISIBILITY = {"public", "exact_username", "shared_scope_only", "hidden"}
_VALID_DIRECT_ADD_POLICY = {"anyone", "shared_scope_only", "confirm_always", "self_join_only"}


def is_usable_byok_config(rec: LLMConfigRecord | None, inst: InstanceSettings) -> bool:
    """Return True only when user BYOK is enabled and the saved record is usable for calls."""
    return bool(
        inst.allow_user_byok
        and rec is not None
        and (rec.base_url or "").strip()
        and (rec.model or "").strip()
        and rec.api_key_encrypted
    )


def compute_quota_snapshot(
    uow: UnitOfWork,
    owner_type: SubjectType,
    owner_id: str,
    inst: InstanceSettings,
    usage_date: str,
    *,
    billing_provider: BillingProvider | None,
    allow_byok: bool = True,
    actor_user_id: str | None = None,
) -> AIQuotaSnapshot:
    used_today = uow.admin.get_daily_ai_usage(owner_type, owner_id, usage_date)
    if billing_provider is None:
        return AIQuotaSnapshot(
            owner_type=owner_type,
            owner_id=owner_id,
            daily_limit=None,
            used_today=used_today,
            remaining_today=None,
            plan_id=None,
            plan_name=None,
            unlimited_reason="community_edition",
        )
    if allow_byok:
        byok_uid = actor_user_id or (owner_id if owner_type == "user" else None)
        if byok_uid and is_usable_byok_config(uow.users.get_llm_config(byok_uid), inst):
            return AIQuotaSnapshot(
                owner_type=owner_type,
                owner_id=owner_id,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                plan_id=None,
                plan_name=None,
                unlimited_reason="user_byok",
            )
    if owner_type == "user":
        user = uow.users.get_by_id(owner_id)
        if user is not None and user.is_instance_admin:
            return AIQuotaSnapshot(
                owner_type=owner_type,
                owner_id=owner_id,
                daily_limit=None,
                used_today=used_today,
                remaining_today=None,
                unlimited_reason="admin",
            )
    ent = billing_provider.resolve_entitlement(owner_type, owner_id, inst)
    remaining = max(0, ent.daily_limit - used_today) if ent.daily_limit is not None else None
    return AIQuotaSnapshot(
        owner_type=owner_type,
        owner_id=owner_id,
        daily_limit=ent.daily_limit,
        used_today=used_today,
        remaining_today=remaining,
        plan_id=ent.plan_id,
        plan_name=ent.plan_name,
        unlimited_reason=ent.unlimited_reason,
    )


def _reschedule_user_pending_notifications(
    uow: UnitOfWork,
    user_id: str,
    prefs: UserPreferences,
    now: datetime,
) -> None:
    pending = uow.notifications.list_pending_for_user(user_id)
    for notif in pending:
        task = uow.tasks.get_task(notif.task_id)
        scope = uow.scopes.get_scope(task.scope_id) if task is not None else None
        if notif.trigger_kind == "DUE_SOON":
            if (
                task is None
                or task.due_at is None
                or task.assignee_id != user_id
                or task.state not in {TaskState.READY, TaskState.PENDING_CONFIRM}
                or task.time_mode != TimeMode.EXACT
                or prefs.due_soon_minutes <= 0
            ):
                uow.notifications.cancel_pending_by_id(notif.notif_id, now)
                continue
            due_dt = (
                task.due_at if task.due_at.tzinfo is not None else task.due_at.replace(tzinfo=now.tzinfo)
            )
            if due_dt <= now:
                uow.notifications.cancel_pending_by_id(notif.notif_id, now)
                continue
            candidate_base = max(now, due_dt - timedelta(minutes=prefs.due_soon_minutes))
            desired = compute_delivery_time(
                now=candidate_base,
                prefs=prefs,
                scope=scope,
                use_undo_grace=False,
            )
            if desired >= due_dt:
                uow.notifications.cancel_pending_by_id(notif.notif_id, now)
            else:
                uow.notifications.reschedule_pending(notif.notif_id, desired)
        else:
            created_cmp = (
                notif.created_at
                if notif.created_at.tzinfo is not None
                else notif.created_at.replace(tzinfo=now.tzinfo)
            )
            grace_until = created_cmp + timedelta(seconds=UNDO_GRACE_SECONDS)
            base = max(now, grace_until)
            desired = compute_delivery_time(
                now=base,
                prefs=prefs,
                scope=scope,
                use_undo_grace=False,
            )
            uow.notifications.reschedule_pending(notif.notif_id, desired)


class AuthPreferencesMixin:
    """User preferences, BYOK LLM config, and AI quota ledger methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _cipher: SecretCipher
    _billing_provider: BillingProvider | None
    _url_validator: Callable[[str], str] | None

    def update_preferences(
        self,
        user_id: str,
        *,
        display_name: str | None = None,
        work_preset: WorkPreset | None = None,
        work_start_min: int | None = None,
        work_end_min: int | None = None,
        timezone: str | None = None,
        quiet_start_min: int | None = None,
        quiet_end_min: int | None = None,
        clear_quiet_hours: bool = False,
        cooldown_minutes: int | None = None,
        due_soon_minutes: int | None = None,
        locale: str | None = None,
        locale_provided: bool = False,
        search_visibility: SearchVisibility | None = None,
        direct_add_policy: DirectAddPolicy | None = None,
    ) -> tuple[User, UserPreferences]:
        if timezone is not None:
            validate_timezone(timezone)
        if search_visibility is not None and search_visibility not in _VALID_SEARCH_VISIBILITY:
            raise ValidationError(t("auth.invalid_search_visibility"))
        if direct_add_policy is not None and direct_add_policy not in _VALID_DIRECT_ADD_POLICY:
            raise ValidationError(t("auth.invalid_direct_add_policy"))
        normalized_locale: str | None = None
        if locale_provided or locale is not None:
            if locale is None or not locale.strip():
                normalized_locale = None
            else:
                normalized_locale = normalize_locale(locale)
                if normalized_locale is None:
                    raise ValidationError(
                        t(
                            "error.invalid_locale",
                            locale=locale.strip(),
                            supported=", ".join(SUPPORTED_LOCALES),
                        )
                    )
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            if display_name is not None and display_name.strip():
                user.display_name = display_name.strip()[:30]
                uow.users.save(user)

            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            if work_preset is not None:
                prefs.work_preset = work_preset
                if work_preset != WorkPreset.CUSTOM:
                    s, e = preset_bounds(work_preset, prefs.work_start_min, prefs.work_end_min)
                    prefs.work_start_min = s
                    prefs.work_end_min = e
            if work_start_min is not None:
                prefs.work_start_min = max(0, min(23 * 60 + 45, work_start_min))
            if work_end_min is not None:
                prefs.work_end_min = max(prefs.work_start_min + 30, min(24 * 60, work_end_min))
            if timezone is not None:
                prefs.timezone = timezone
            if clear_quiet_hours:
                prefs.quiet_start_min = None
                prefs.quiet_end_min = None
            else:
                if quiet_start_min is not None:
                    prefs.quiet_start_min = max(0, min(23 * 60 + 59, quiet_start_min))
                if quiet_end_min is not None:
                    prefs.quiet_end_min = max(0, min(23 * 60 + 59, quiet_end_min))
            if cooldown_minutes is not None:
                prefs.cooldown_minutes = max(0, min(24 * 60, cooldown_minutes))
            if due_soon_minutes is not None:
                prefs.due_soon_minutes = 0 if due_soon_minutes <= 0 else max(5, min(24 * 60, due_soon_minutes))
            if locale_provided or locale is not None:
                prefs.locale = normalized_locale
            if search_visibility is not None:
                prefs.search_visibility = search_visibility
            if direct_add_policy is not None:
                prefs.direct_add_policy = direct_add_policy
            uow.users.save_preferences(prefs)
            if (
                any(
                    v is not None
                    for v in (
                        work_preset,
                        work_start_min,
                        work_end_min,
                        timezone,
                        quiet_start_min,
                        quiet_end_min,
                        due_soon_minutes,
                    )
                )
                or clear_quiet_hours
            ):
                _reschedule_user_pending_notifications(uow, user_id, prefs, self._clock.now())
            uow.commit()
            return user, prefs

    def save_llm_config(
        self,
        user_id: str,
        *,
        base_url: str,
        model: str,
        api_key: str,
        planning_model: str | None = None,
        negotiation_model: str | None = None,
    ) -> LLMConfigRecord:
        if not base_url.strip() or not model.strip():
            raise ValidationError(t("llm.missing_config_user"))
        with self._uow_factory() as uow:
            inst = uow.admin.get_settings()
            if not inst.allow_user_byok:
                raise ForbiddenScopeError(
                    t("auth.byok_disabled_save"),
                    code="USER_BYOK_DISABLED",
                )
            clean_base_url = (
                self._url_validator(base_url).rstrip("/")
                if self._url_validator is not None
                else base_url.strip().rstrip("/")
            )
            existing = uow.users.get_llm_config(user_id)
            encrypted_key = (
                self._cipher.encrypt(api_key.strip())
                if api_key.strip()
                else (existing.api_key_encrypted if existing else "")
            )
            cfg = LLMConfigRecord(
                user_id=user_id,
                base_url=clean_base_url,
                model=model.strip(),
                api_key_encrypted=encrypted_key,
                planning_model=planning_model.strip() if planning_model else None,
                negotiation_model=negotiation_model.strip() if negotiation_model else None,
                updated_at=self._clock.now(),
            )
            uow.users.save_llm_config(cfg)
            uow.commit()
            return cfg

    def get_llm_config(self, user_id: str) -> LLMConfigRecord | None:
        with self._uow_factory() as uow:
            return uow.users.get_llm_config(user_id)

    def delete_llm_config(self, user_id: str) -> None:
        with self._uow_factory() as uow:
            inst = uow.admin.get_settings()
            if not inst.allow_user_byok:
                raise ForbiddenScopeError(
                    t("auth.byok_disabled_save"),
                    code="USER_BYOK_DISABLED",
                )
            uow.users.delete_llm_config(user_id)
            uow.commit()

    def get_ai_quota_snapshot(
        self,
        owner_id: str,
        *,
        owner_type: SubjectType = "user",
        allow_byok: bool = True,
        actor_user_id: str | None = None,
    ) -> AIQuotaSnapshot:
        usage_date = self._clock.now().strftime("%Y-%m-%d")
        with self._uow_factory() as uow:
            if owner_type == "user" and uow.users.get_by_id(owner_id) is None:
                raise NotFoundError(t("auth.user_not_found"))
            inst = uow.admin.get_settings()
            return compute_quota_snapshot(
                uow,
                owner_type,
                owner_id,
                inst,
                usage_date,
                billing_provider=self._billing_provider,
                allow_byok=allow_byok,
                actor_user_id=actor_user_id,
            )

    def consume_ai_quota_or_raise(
        self,
        owner_id: str,
        *,
        owner_type: SubjectType = "user",
        request_id: str | None = None,
        units: int = 1,
        scope_id: str | None = None,
        actor_user_id: str | None = None,
        token_id: str | None = None,
        allow_byok: bool = True,
    ) -> tuple[AIQuotaSnapshot, str]:
        required = max(1, int(units))
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        req_id = request_id or self._id_gen.new_id("aiq")
        with self._uow_factory() as uow:
            if owner_type == "user" and uow.users.get_by_id(owner_id) is None:
                raise NotFoundError(t("auth.user_not_found"))
            inst = uow.admin.get_settings()
            snap = compute_quota_snapshot(
                uow,
                owner_type,
                owner_id,
                inst,
                usage_date,
                billing_provider=self._billing_provider,
                allow_byok=allow_byok,
                actor_user_id=actor_user_id,
            )
            if snap.unlimited_reason == "user_byok":
                return snap, ""
            consumed, current_used, _already = uow.admin.consume_daily_ai_usage_if_within_limit(
                request_id=req_id,
                owner_type=owner_type,
                owner_id=owner_id,
                usage_date=usage_date,
                now=now,
                limit=snap.daily_limit,
                delta=required,
                scope_id=scope_id,
                actor_user_id=actor_user_id,
                token_id=token_id,
            )
            if not consumed and snap.daily_limit is not None:
                remaining = max(0, snap.daily_limit - current_used)
                detail = (
                    t("auth.ai_quota_exceeded", used=current_used, limit=snap.daily_limit)
                    if required == 1
                    else t(
                        "auth.ai_quota_insufficient_batch",
                        required=required,
                        remaining=remaining,
                        used=current_used,
                        limit=snap.daily_limit,
                    )
                )
                raise AIQuotaExceededError(
                    detail,
                    meta={
                        "owner_type": owner_type,
                        "owner_id": owner_id,
                        "plan_id": snap.plan_id,
                        "plan_name": snap.plan_name,
                        "daily_limit": snap.daily_limit,
                        "used_today": current_used,
                        "remaining_today": remaining,
                        "required_units": required,
                    },
                )
            uow.commit()
            return (
                AIQuotaSnapshot(
                    owner_type=owner_type,
                    owner_id=owner_id,
                    plan_id=snap.plan_id,
                    plan_name=snap.plan_name,
                    daily_limit=snap.daily_limit,
                    used_today=current_used,
                    remaining_today=max(0, snap.daily_limit - current_used) if snap.daily_limit is not None else None,
                    unlimited_reason=snap.unlimited_reason,
                ),
                req_id,
            )

    def refund_ai_quota_by_request(self, request_id: str | None) -> bool:
        if not request_id:
            return False
        now = self._clock.now()
        with self._uow_factory() as uow:
            entry = uow.admin.refund_ai_usage_by_request(request_id, now)
            uow.commit()
            return entry is not None

    def get_user_usage_summary(self, user_id: str) -> dict[str, object]:
        """Return canonical personal resource usage (single query source)."""
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            inst = uow.admin.get_settings()
            ai_quota = compute_quota_snapshot(
                uow,
                "user",
                user_id,
                inst,
                usage_date,
                billing_provider=self._billing_provider,
            )
            used_storage = uow.attachments.total_bytes_for_owner("user", user_id)
            max_owned_members = uow.scopes.max_member_count_for_owned_scopes(user_id)
            free_orgs, owned_orgs = count_free_owned_organizations(
                uow, self._billing_provider, user_id, inst
            )
            ent = (
                self._billing_provider.resolve_entitlement("user", user_id, inst)
                if self._billing_provider is not None
                else None
            )
            return {
                "owner_type": "user",
                "owner_id": user_id,
                "plan_id": ent.plan_id if ent else None,
                "plan_name": ent.plan_name if ent else None,
                "used_storage_bytes": used_storage,
                "max_storage_bytes": ent.max_storage_bytes if ent else None,
                "max_attachment_bytes": ent.max_attachment_bytes if ent else None,
                "max_team_members": ent.max_team_members if ent else None,
                "max_owned_scope_members": max_owned_members,
                "owned_organizations": owned_orgs,
                "free_organizations": free_orgs,
                "max_free_orgs": ent.max_free_orgs if ent else None,
                "ai_quota": ai_quota,
            }
