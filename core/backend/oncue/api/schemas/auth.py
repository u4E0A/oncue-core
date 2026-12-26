"""Auth, profile, privacy preferences, BYOK LLM, notification, and Bot/PAT token schemas."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from oncue.domain.models import (
    BotGrantStatus,
    BotKind,
    DirectAddPolicy,
    NotificationCategory,
    SearchVisibility,
    WorkPreset,
)


class RegisterRequest(BaseModel):
    username: str | None = Field(default=None, max_length=32)
    display_name: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=6, max_length=128)
    confirm_password: str | None = None
    email: str | None = None
    timezone: str | None = None
    locale: str | None = None
    invite_code: str | None = None


class LoginRequest(BaseModel):
    """v0.4.0 login schema: `invite_code` has been permanently removed."""

    model_config = ConfigDict(extra="forbid")

    username_or_email: str
    password: str


class ProfileUpdateRequest(BaseModel):
    username: str | None = None
    display_name: str | None = None
    email: str | None = None
    clear_email: bool = False


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6, max_length=128)
    revoke_other_sessions: bool = True


class LogoutAllRequest(BaseModel):
    keep_current: bool = True


class PreferencesPatchRequest(BaseModel):
    display_name: str | None = None
    work_preset: WorkPreset | None = None
    work_start_min: int | None = None
    work_end_min: int | None = None
    timezone: str | None = None
    quiet_start_min: int | None = None
    quiet_end_min: int | None = None
    clear_quiet_hours: bool = False
    cooldown_minutes: int | None = None
    due_soon_minutes: int | None = Field(default=None, ge=0, le=1440)
    locale: str | None = None
    search_visibility: SearchVisibility | None = None
    direct_add_policy: DirectAddPolicy | None = None


class LLMConfigPutRequest(BaseModel):
    base_url: str
    model: str
    api_key: str = ""
    planning_model: str | None = None
    negotiation_model: str | None = None


class LLMModelsFetchRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""


class LLMTestRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    role: Literal["extraction", "planning", "negotiation"] = "extraction"


class CreateTokenRequest(BaseModel):
    token_type: Literal["pat", "bot"] = "pat"
    name: str = Field(min_length=1, max_length=60)
    permissions: list[str]
    allowed_scope_ids: list[str] | None = None
    expires_days: int | None = Field(default=None, ge=1, le=3650)
    bot_kind: BotKind | None = None
    organization_id: str | None = None
    allow_direct_write: bool = False


class UpsertBotGrantRequest(BaseModel):
    scope_id: str = Field(min_length=1, max_length=191)
    permissions: list[str]
    expires_days: int | None = Field(default=None, ge=1, le=3650)


class PatchBotGrantRequest(BaseModel):
    status: BotGrantStatus | None = None
    permissions: list[str] | None = None


class VerifyEmailRequest(BaseModel):
    token: str = Field(min_length=4, max_length=256)


class ResendVerificationRequest(BaseModel):
    username_or_email: str = Field(min_length=1, max_length=120)


class ForgotPasswordRequest(BaseModel):
    username_or_email: str = Field(min_length=1, max_length=120)


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=4, max_length=256)
    new_password: str = Field(min_length=6, max_length=128)


class NotificationMarkAllReadRequest(BaseModel):
    category: NotificationCategory | None = None
