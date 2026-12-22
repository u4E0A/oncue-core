"""User schedule preferences, BYOK LLM configuration, and AI quota accounting."""

from __future__ import annotations

from collections.abc import Callable

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import AIQuotaExceededError, ForbiddenScopeError, NotFoundError, ValidationError
from oncue.domain.i18n import SUPPORTED_LOCALES, normalize_locale, t
from oncue.domain.models import AIQuotaSnapshot, InstanceSettings, LLMConfigRecord, User, UserPreferences, WorkPreset
from oncue.domain.ports import Clock, SecretCipher, UnitOfWork, UoWFactory
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import validate_timezone


def compute_quota_snapshot(
    uow: UnitOfWork,
    user: User,
    inst: InstanceSettings,
    usage_date: str,
    *,
    quota_enforcement_enabled: bool,
    billing_provider: BillingProvider | None,
) -> AIQuotaSnapshot:
    used_today = uow.admin.get_daily_ai_usage(user.user_id, usage_date)
    if not quota_enforcement_enabled and billing_provider is None:
        return AIQuotaSnapshot(
            plan_tier=user.plan_tier,
            daily_limit=None,
            used_today=used_today,
            remaining_today=None,
            unlimited_reason="community_edition",
        )
    has_byok = bool(inst.allow_user_byok and uow.users.get_llm_config(user.user_id) is not None)
    if has_byok:
        return AIQuotaSnapshot(
            plan_tier=user.plan_tier,
            daily_limit=None,
            used_today=used_today,
            remaining_today=None,
            unlimited_reason="user_byok",
        )
    if user.is_instance_admin:
        return AIQuotaSnapshot(
            plan_tier=user.plan_tier,
            daily_limit=None,
            used_today=used_today,
            remaining_today=None,
            unlimited_reason="admin",
        )
    if billing_provider is not None:
        ent = billing_provider.resolve_entitlement(user, inst)
        remaining = max(0, ent.daily_limit - used_today) if ent.daily_limit is not None else None
        return AIQuotaSnapshot(
            plan_tier=ent.plan_tier,
            daily_limit=ent.daily_limit,
            used_today=used_today,
            remaining_today=remaining,
            unlimited_reason=ent.unlimited_reason,
        )
    if user.plan_tier == "unlimited":
        return AIQuotaSnapshot(
            plan_tier=user.plan_tier,
            daily_limit=None,
            used_today=used_today,
            remaining_today=None,
            unlimited_reason="unlimited_plan",
        )
    daily_limit = inst.pro_daily_ai_limit if user.plan_tier == "pro" else inst.free_daily_ai_limit
    remaining = max(0, daily_limit - used_today)
    return AIQuotaSnapshot(
        plan_tier=user.plan_tier,
        daily_limit=daily_limit,
        used_today=used_today,
        remaining_today=remaining,
        unlimited_reason=None,
    )


class AuthPreferencesMixin:
    """User preferences, BYOK LLM config, and AI quota methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _cipher: SecretCipher
    _quota_enforcement_enabled: bool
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
    ) -> tuple[User, UserPreferences]:
        if timezone is not None:
            validate_timezone(timezone)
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
            uow.users.save_preferences(prefs)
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

    def get_ai_quota_snapshot(self, user_id: str) -> AIQuotaSnapshot:
        usage_date = self._clock.now().strftime("%Y-%m-%d")
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            inst = uow.admin.get_settings()
            return compute_quota_snapshot(
                uow,
                user,
                inst,
                usage_date,
                quota_enforcement_enabled=self._quota_enforcement_enabled,
                billing_provider=self._billing_provider,
            )

    def consume_ai_quota_or_raise(self, user_id: str, *, units: int = 1) -> AIQuotaSnapshot:
        required = max(1, int(units))
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            inst = uow.admin.get_settings()
            snap = compute_quota_snapshot(
                uow,
                user,
                inst,
                usage_date,
                quota_enforcement_enabled=self._quota_enforcement_enabled,
                billing_provider=self._billing_provider,
            )
            if snap.daily_limit is not None:
                consumed, current_used = uow.admin.consume_daily_ai_usage_if_within_limit(
                    user_id,
                    usage_date,
                    now,
                    limit=snap.daily_limit,
                    delta=required,
                )
                if not consumed:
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
                            "plan_tier": snap.plan_tier,
                            "daily_limit": snap.daily_limit,
                            "used_today": current_used,
                            "remaining_today": remaining,
                            "required_units": required,
                        },
                    )
                uow.commit()
                return AIQuotaSnapshot(
                    plan_tier=snap.plan_tier,
                    daily_limit=snap.daily_limit,
                    used_today=current_used,
                    remaining_today=max(0, snap.daily_limit - current_used),
                    unlimited_reason=None,
                )
            return snap

    def refund_ai_quota(self, user_id: str, *, units: int = 1) -> None:
        if not self._quota_enforcement_enabled and self._billing_provider is None:
            return
        step = max(1, int(units))
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow_factory() as uow:
            uow.admin.refund_daily_ai_usage(user_id, usage_date, now, delta=step)
            uow.commit()
