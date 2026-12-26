"""Workspace, membership, invite, attachment transfer, and scope link request schemas."""

from __future__ import annotations

from pydantic import BaseModel, Field

from oncue.domain.models import ScopeGovernanceMode, ScopeRole, ScopeTier, SubjectType, WorkPreset


class CreateScopeRequest(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    scope_id: str | None = None
    parent_scope_id: str | None = None
    accent_color: str = "#4F46E5"
    default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18


class UpdateScopeRequest(BaseModel):
    name: str | None = None
    liaison_user_id: str | None = None
    accent_color: str | None = None
    default_work_preset: WorkPreset | None = None
    governance_mode: ScopeGovernanceMode | None = None
    allow_subordinate_direct_decline: bool | None = None
    allow_member_assign_others: bool | None = None
    allow_subordinate_cancel_superior_task: bool | None = None


class UpdateMemberRoleRequest(BaseModel):
    role: ScopeRole


class CreateShadowMemberRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=40)
    unique_aliases: list[str] = Field(default_factory=list)


class AddRegisteredMemberRequest(BaseModel):
    target_username: str | None = None
    target_user_id: str | None = None
    unique_aliases: list[str] = Field(default_factory=list)
    claim_shadow_user_id: str | None = None
    role: ScopeRole = "MEMBER"


class CreateInviteRequest(BaseModel):
    shadow_user_id: str | None = None
    expires_days: int = Field(default=7, ge=1, le=90)


class CreateScopeLinkRequest(BaseModel):
    target_scope_id: str
    tier: ScopeTier


class TransferAttachmentRequest(BaseModel):
    to_owner_type: SubjectType
    to_owner_id: str = Field(min_length=1, max_length=128)
    reason: str = Field(default="", max_length=240)
