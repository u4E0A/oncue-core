"""System administrator step-up, instance settings, user, and prompt request schemas."""

from __future__ import annotations

from pydantic import BaseModel, Field

from oncue.domain.models import NotificationCategory, PlanTier, RegistrationMode


class AdminStepUpRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class AdminSettingsPatchRequest(BaseModel):
    registration_mode: RegistrationMode | None = None
    email_verification_required: bool | None = None
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    clear_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool | None = None
    public_base_url: str | None = None
    site_name: str | None = None
    site_subtitle: str | None = None
    announcement_banner: str | None = None
    footer_text: str | None = None
    icp_number: str | None = None
    icp_url: str | None = None
    default_timezone: str | None = None
    default_locale: str | None = None
    notify_users_on_banner: bool = False
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_planning_model: str | None = None
    llm_negotiation_model: str | None = None
    llm_api_key: str | None = None
    clear_llm_api_key: bool = False
    allow_user_byok: bool | None = None
    free_daily_ai_limit: int | None = None
    pro_daily_ai_limit: int | None = None


class AdminTestSmtpRequest(BaseModel):
    to_email: str = Field(min_length=3, max_length=160)
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_username: str | None = None
    smtp_password: str | None = None
    clear_smtp_password: bool = False
    smtp_from: str | None = None
    smtp_use_tls: bool | None = None


class AdminUserPatchRequest(BaseModel):
    is_disabled: bool | None = None
    is_instance_admin: bool | None = None
    email_verified: bool | None = None
    plan_tier: PlanTier | None = None


class AdminResetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=128)


class AdminPromptUpdateRequest(BaseModel):
    content: str = Field(min_length=1, max_length=16000)
    change_note: str = Field(default="", max_length=200)


class AdminPromptRollbackRequest(BaseModel):
    version: int | None = Field(default=None, ge=0)


class AdminBroadcastNotificationRequest(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    body: str = Field(default="", max_length=1000)
    category: NotificationCategory = "platform"
