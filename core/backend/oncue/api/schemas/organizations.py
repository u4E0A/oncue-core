"""Organization management request schemas."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from oncue.domain.models import OrgRole, WorkPreset


class CreateOrganizationRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    slug: str | None = Field(default=None, max_length=64)


class UpdateOrganizationRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class PasswordConfirmRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)


class TransferOrganizationOwnershipRequest(BaseModel):
    target_user_id: str = Field(min_length=1, max_length=128)
    current_password: str = Field(min_length=1, max_length=128)


class CreateOrganizationInviteRequest(BaseModel):
    target_username: str | None = None
    target_user_id: str | None = None
    role: Literal["ADMIN", "MEMBER"] = "MEMBER"
    expires_days: int = Field(default=7, ge=1, le=30)


class UpdateOrganizationMemberRoleRequest(BaseModel):
    role: OrgRole


class CreateOrgScopeRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    scope_id: str | None = None
    accent_color: str = "#4F46E5"
    default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18


class RequestAdoptScopeRequest(BaseModel):
    scope_id: str = Field(min_length=1, max_length=191)
    transfer_existing_attachments: bool = False
    reason: str = Field(default="", max_length=240)


class RequestDetachScopeRequest(BaseModel):
    scope_id: str = Field(min_length=1, max_length=191)
    reason: str = Field(default="", max_length=240)
