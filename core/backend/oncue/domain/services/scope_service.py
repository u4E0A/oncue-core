"""Scope management, permanent single-user personal space, privacy-aware invites, and ScopeLinks."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    ForbiddenScopeError,
    NotFoundError,
    PlanLimitExceededError,
    ValidationError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    AttachmentTransferAudit,
    DomainEvent,
    MemberStatus,
    Principal,
    Scope,
    ScopeGovernanceMode,
    ScopeInvite,
    ScopeLink,
    ScopeMember,
    ScopeRole,
    ScopeTier,
    TaskAuditEntry,
    TaskState,
    WorkPreset,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.governance import (
    apply_governance_patch,
    can_manage_scope_governance,
    evaluate_member_role_change,
)
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access, is_personal_scope
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import (
    emit_domain_event,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
    require_scope_access,
    resolve_scope_quota_owner_id,
)
from oncue.domain.services.task_support import sync_time_block
from oncue.domain.services.types import VisibleScopeEntry


class ScopeService:
    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        *,
        billing_provider: BillingProvider | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._billing_provider = billing_provider

    def set_billing_provider(self, provider: BillingProvider | None) -> None:
        self._billing_provider = provider

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    @staticmethod
    def _is_org_admin_for_scope(uow: UnitOfWork, scope: Scope | None, user_id: str | None) -> bool:
        if scope is None or not scope.organization_id or not user_id:
            return False
        org = uow.organizations.get(scope.organization_id)
        if org is None or org.status != "active":
            return False
        org_mem = uow.organizations.get_member(scope.organization_id, user_id)
        return org_mem is not None and org_mem.status == "active" and org_mem.role in {"OWNER", "ADMIN"}

    def _enforce_member_limit(self, uow: UnitOfWork, scope_id: str) -> None:
        if self._billing_provider is None or is_personal_scope(scope_id):
            return
        uow.scopes.lock_scope(scope_id)
        scope = uow.scopes.get_scope(scope_id)
        members = uow.scopes.list_members(scope_id)
        inst = uow.admin.get_settings()
        if scope is not None and scope.organization_id:
            ent = self._billing_provider.resolve_entitlement("organization", scope.organization_id, inst)
            owner_type = "organization"
            owner_id = scope.organization_id
        else:
            owner_uid = resolve_scope_quota_owner_id(uow, scope_id)
            owner = uow.users.get_by_id(owner_uid) if owner_uid else None
            if owner is None or owner.is_instance_admin:
                return
            ent = self._billing_provider.resolve_entitlement("user", owner.user_id, inst)
            owner_type = "user"
            owner_id = owner.user_id
        if ent.max_team_members is not None and len(members) >= ent.max_team_members:
            raise PlanLimitExceededError(
                t("scope.member_limit", current=len(members), limit=ent.max_team_members),
                meta={
                    "limit_kind": "max_team_members",
                    "owner_type": owner_type,
                    "owner_id": owner_id,
                    "current": len(members),
                    "limit": ent.max_team_members,
                    "plan_id": ent.plan_id,
                    "plan_name": ent.plan_name,
                },
            )

    def list_visible_scopes(self, principal: Principal) -> list[VisibleScopeEntry]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
            results: list[VisibleScopeEntry] = []
            if principal.user_id and (
                principal.principal_type in {"user", "pat"}
                or (principal.principal_type == "bot" and principal.bot_kind == "personal")
            ):
                p_sid = f"personal/{principal.user_id}"
                p_scope = uow.scopes.get_scope(p_sid)
                if p_scope and (principal.allowed_scope_ids is None or p_sid in principal.allowed_scope_ids):
                    results.append({"scope": p_scope, "effective_tier": "PERSONAL"})

            if principal.principal_type == "bot":
                allowed = principal.allowed_scope_ids or frozenset()
                scopes = [
                    s
                    for sid in sorted(allowed)
                    if not is_personal_scope(sid) and (s := uow.scopes.get_scope(sid)) is not None
                ]
            elif principal.user_id:
                scopes = uow.scopes.list_scopes_for_user(principal.user_id)
            else:
                scopes = []

            for s in scopes:
                if is_personal_scope(s.scope_id):
                    continue
                if principal.allowed_scope_ids is not None and s.scope_id not in principal.allowed_scope_ids:
                    continue
                links = uow.scopes.list_links(s.scope_id)
                tier = self._effective_tier_from_links(links)
                results.append({"scope": s, "effective_tier": tier})
            return results

    @staticmethod
    def _effective_tier_from_links(links: list[ScopeLink]) -> str:
        if any(lk.tier == ScopeTier.FEDERATED for lk in links):
            return ScopeTier.FEDERATED.value
        if any(lk.tier == ScopeTier.SCOPED for lk in links):
            return ScopeTier.SCOPED.value
        return ScopeTier.SHARED.value

    def get_visible_scope(self, principal: Principal, scope_id: str) -> VisibleScopeEntry:
        ensure_permission(principal, "schedule:read", scope_id=scope_id)
        if principal.allowed_scope_ids is not None and scope_id not in principal.allowed_scope_ids:
            raise NotFoundError(t("scope.not_found_or_denied"))
        if is_personal_scope(scope_id):
            if not principal.user_id or (
                principal.principal_type == "bot" and principal.bot_kind != "personal"
            ):
                raise NotFoundError(t("scope.not_found_or_denied"))
            if scope_id != f"personal/{principal.user_id}":
                raise NotFoundError(t("scope.not_found_or_denied"))
            with self._uow() as uow:
                p_scope = uow.scopes.get_scope(scope_id)
            if p_scope is None:
                raise NotFoundError(t("scope.not_found_or_denied"))
            return {"scope": p_scope, "effective_tier": "PERSONAL"}

        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_or_denied"))
            if principal.principal_type != "bot" and (
                not principal.user_id or uow.scopes.get_member(scope_id, principal.user_id) is None
            ):
                raise NotFoundError(t("scope.not_found_or_denied"))
            links = uow.scopes.list_links(scope_id)
            return {"scope": scope, "effective_tier": self._effective_tier_from_links(links)}

    def create_scope(
        self,
        principal: Principal,
        *,
        name: str,
        scope_id: str | None = None,
        parent_scope_id: str | None = None,
        accent_color: str = "#4F46E5",
        default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18,
    ) -> Scope:
        ensure_permission(principal, "scopes:admin")
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.create_user_required"))
        if not name.strip():
            raise ValidationError(t("scope.name_required"))
        sid = (scope_id or self._id_gen.new_id("scope")).strip()
        if is_personal_scope(sid):
            raise ValidationError(t("scope.personal_prefix_denied"))

        with self._uow() as uow:
            if uow.scopes.get_scope(sid) is not None:
                raise ValidationError(t("scope.already_exists", scope_id=sid))
            if parent_scope_id and uow.scopes.get_scope(parent_scope_id) is None:
                raise NotFoundError(t("scope.parent_not_found", parent_id=parent_scope_id))

            user = uow.users.get_by_id(principal.user_id)
            start_m, end_m = preset_bounds(default_work_preset, 9 * 60, 18 * 60)
            now = self._clock.now()
            scope = Scope(
                scope_id=sid,
                name=name.strip()[:40],
                parent_scope_id=parent_scope_id,
                liaison_user_id=principal.user_id,
                accent_color=accent_color,
                default_work_preset=default_work_preset,
                default_work_start_min=start_m,
                default_work_end_min=end_m,
                created_at=now,
            )
            uow.scopes.save_scope(scope)
            uow.scopes.save_member(
                ScopeMember(
                    scope_id=sid,
                    user_id=principal.user_id,
                    display_name=user.display_name if user else principal.user_id,
                    unique_aliases=[],
                    status=MemberStatus.ACTIVE,
                    role="OWNER",
                    username=user.username if user else None,
                )
            )
            uow.commit()
            return scope

    def list_members(self, principal: Principal, scope_id: str) -> list[ScopeMember]:
        ensure_permission(principal, "schedule:read", scope_id=scope_id)
        with self._uow() as uow:
            _, is_member, links, _ = require_scope_access(
                uow,
                principal,
                scope_id,
                write=False,
                not_found_message=t("scope.not_found", scope_id=scope_id),
            )
            if (
                not is_member
                and principal.principal_type != "bot"
                and any(lk.tier == ScopeTier.FEDERATED for lk in links)
            ):
                return []
            return uow.scopes.list_members(scope_id)

    def add_shadow_member(
        self,
        principal: Principal,
        scope_id: str,
        *,
        display_name: str,
        unique_aliases: list[str] | None = None,
    ) -> ScopeMember:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if is_personal_scope(scope_id):
            raise ValidationError(t("scope.personal_no_external_member"))
        if principal.principal_type == "bot":
            raise ForbiddenScopeError(t("privacy.bot_action_denied"))
        clean_name = display_name.strip()
        if not clean_name:
            raise ValidationError(t("scope.member_name_required"))

        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                not_found_message=t("scope.not_found", scope_id=scope_id),
            )
            self._enforce_member_limit(uow, scope_id)

            existing = uow.scopes.list_members(scope_id)
            aliases = [a.strip() for a in (unique_aliases or []) if a.strip()]
            taken = {m.display_name.lower() for m in existing}
            for m in existing:
                taken.update(a.lower() for a in m.unique_aliases)
            if clean_name.lower() in taken or any(a.lower() in taken for a in aliases):
                raise ValidationError(t("scope.member_duplicate"))

            shadow_uid = self._id_gen.new_id("u_shd")
            member = ScopeMember(
                scope_id=scope_id,
                user_id=shadow_uid,
                display_name=clean_name,
                unique_aliases=aliases,
                status=MemberStatus.SHADOW,
                role="MEMBER",
            )
            uow.scopes.save_member(member)
            uow.commit()
            return member

    def add_registered_member(
        self,
        principal: Principal,
        scope_id: str,
        *,
        target_username: str | None = None,
        target_user_id: str | None = None,
        unique_aliases: list[str] | None = None,
        claim_shadow_user_id: str | None = None,
        role: ScopeRole = "MEMBER",
        expected_organization_id: str | None = None,
    ) -> tuple[Literal["joined", "pending"], ScopeMember | None, ScopeInvite | None, int, list[DomainEvent]]:
        """Add registered account respecting org-inside roster vs org-outside privacy policy."""
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("scope.member_manage_user_required"))
        if is_personal_scope(scope_id):
            raise ValidationError(t("scope.personal_no_external_member"))
        clean_username = normalize_handle(target_username)
        clean_uid = (target_user_id or "").strip()
        if not clean_username and not clean_uid:
            raise ValidationError(t("scope.target_handle_required"))

        now = self._clock.now()
        with self._uow() as uow:
            if expected_organization_id is not None:
                org = uow.organizations.get(expected_organization_id)
                if org is None:
                    raise NotFoundError(t("org.not_found"))
                if org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            uow.scopes.lock_scope(scope_id)
            scope = uow.scopes.get_scope(scope_id)
            if scope is None or (
                expected_organization_id is not None
                and scope.organization_id != expected_organization_id
            ):
                raise NotFoundError(
                    t("scope.not_found_plain")
                    if expected_organization_id is not None
                    else t("scope.not_found", scope_id=scope_id)
                )
            actor_member = uow.scopes.get_member(scope_id, principal.user_id)
            is_org_admin = self._is_org_admin_for_scope(uow, scope, principal.user_id)
            if not is_org_admin:
                ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)
                if actor_member is None or actor_member.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))

            target = (
                uow.users.get_by_username(clean_username)
                if clean_username
                else uow.users.get_by_id(clean_uid)
            )
            if target is None or target.is_disabled:
                raise NotFoundError(t("scope.target_user_not_found"))

            existing_self = uow.scopes.get_member(scope_id, target.user_id)
            if existing_self is not None and existing_self.status == MemberStatus.ACTIVE:
                raise ValidationError(t("scope.target_already_member", name=target.display_name))

            merged_aliases: list[str] = []
            for raw_alias in unique_aliases or []:
                cleaned_a = raw_alias.strip()
                if cleaned_a and cleaned_a not in merged_aliases:
                    merged_aliases.append(cleaned_a)

            if claim_shadow_user_id:
                shadow_m = uow.scopes.get_member(scope_id, claim_shadow_user_id)
                if shadow_m is None or shadow_m.status != MemberStatus.SHADOW:
                    raise ValidationError(t("scope.not_shadow_member"))

            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
                # Inside an org: target must be an active org member; external anti-stranger prefs do not block.
                target_org_mem = uow.organizations.get_member(scope.organization_id, target.user_id)
                if target_org_mem is None or target_org_mem.status != "active":
                    raise ForbiddenScopeError(
                        t("org.membership_required_for_scope"),
                        code="ORG_MEMBERSHIP_REQUIRED",
                    )
                should_join_directly = claim_shadow_user_id is None
            else:
                # Outside an organization: strictly respect target's direct_add_policy; shadow claims always confirm.
                target_prefs = uow.users.get_preferences(target.user_id)
                policy = target_prefs.direct_add_policy if target_prefs is not None else "confirm_always"
                if policy == "self_join_only":
                    raise ForbiddenScopeError(t("scope.direct_add_denied"), code="DIRECT_ADD_DENIED")
                if claim_shadow_user_id is not None:
                    should_join_directly = False
                elif policy == "anyone":
                    should_join_directly = True
                elif policy == "shared_scope_only":
                    should_join_directly = uow.scopes.share_non_personal_scope(principal.user_id, target.user_id)
                else:
                    should_join_directly = False

            if not should_join_directly:
                existing_inv = uow.scopes.find_pending_targeted_invite(scope_id, target.user_id)
                if existing_inv is not None and existing_inv.expires_at > now:
                    return "pending", None, existing_inv, 0, []
                inv = ScopeInvite(
                    invite_id=self._id_gen.new_id("inv"),
                    invite_kind="targeted",
                    invite_code_hash=None,
                    scope_id=scope_id,
                    created_by=principal.user_id,
                    target_user_id=target.user_id,
                    bound_user_id=target.user_id,
                    shadow_user_id=claim_shadow_user_id,
                    unique_aliases=merged_aliases,
                    status="pending",
                    expires_at=now + timedelta(days=7),
                    created_at=now,
                )
                uow.scopes.save_invite(inv)
                ev = emit_domain_event(
                    uow,
                    self._id_gen,
                    self._clock,
                    event_type="invite.created",
                    scope_id=None,
                    actor_id=principal.user_id,
                    target_user_ids=self._scope_admin_user_ids(uow, scope_id, target.user_id),
                    payload={"invite_id": inv.invite_id, "invite_type": "scope", "scope_id": scope_id},
                )
                uow.commit()
                return "pending", None, inv, 0, [ev]

            self._enforce_member_limit(uow, scope_id)
            self._validate_aliases_unique(uow, scope_id, merged_aliases, exclude_user_ids={target.user_id})
            assign_role: ScopeRole = role if role in {"ADMIN", "MEMBER"} else "MEMBER"
            member = ScopeMember(
                scope_id=scope_id,
                user_id=target.user_id,
                display_name=target.display_name,
                unique_aliases=merged_aliases,
                status=MemberStatus.ACTIVE,
                role=assign_role,
                username=target.username,
            )
            uow.scopes.save_member(member)
            event = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="member.added",
                scope_id=scope_id,
                actor_id=principal.user_id,
                target_user_ids=(target.user_id,),
                payload={"scope_id": scope_id, "user_id": target.user_id, "reclaimed_tasks": 0},
            )
            uow.commit()
            return "joined", member, None, 0, [event]

    @staticmethod
    def _validate_aliases_unique(
        uow: UnitOfWork,
        scope_id: str,
        aliases: list[str],
        *,
        exclude_user_ids: set[str],
    ) -> None:
        if not aliases:
            return
        existing_others = [m for m in uow.scopes.list_members(scope_id) if m.user_id not in exclude_user_ids]
        taken_aliases = {a.lower() for m in existing_others for a in m.unique_aliases}
        if any(a.lower() in taken_aliases for a in aliases):
            raise ValidationError(t("scope.alias_conflict"))

    def _takeover_shadow_member(
        self,
        uow: UnitOfWork,
        *,
        scope_id: str,
        shadow_user_id: str,
        user_id: str,
        display_name: str,
        unique_aliases: list[str],
        role: ScopeRole,
        username: str | None,
    ) -> tuple[ScopeMember, int]:
        reclaimed_count = self._reclaim_shadow_references(uow, scope_id, shadow_user_id, user_id)
        member = ScopeMember(
            scope_id=scope_id,
            user_id=user_id,
            display_name=display_name,
            unique_aliases=list(unique_aliases),
            status=MemberStatus.ACTIVE,
            role=role,
            username=username,
        )
        uow.scopes.save_member(member)
        return member, reclaimed_count

    @staticmethod
    def _reclaim_shadow_references(
        uow: UnitOfWork,
        scope_id: str,
        shadow_user_id: str,
        real_user_id: str,
    ) -> int:
        tasks_in_scope = uow.tasks.list_tasks_in_scope(scope_id, include_done=True)
        shadow_task_ids = [t.task_id for t in tasks_in_scope if t.assignee_id == shadow_user_id]
        reclaimed_count = uow.tasks.reassign_user_references(scope_id, shadow_user_id, real_user_id)
        if shadow_task_ids:
            uow.availability.reassign_blocks_user(shadow_task_ids, shadow_user_id, real_user_id)
        uow.scopes.delete_member(scope_id, shadow_user_id)
        return reclaimed_count

    @staticmethod
    def _scope_admin_user_ids(uow: UnitOfWork, scope_id: str, *extra: str | None) -> tuple[str, ...]:
        ids = {
            m.user_id
            for m in uow.scopes.list_members(scope_id)
            if m.status == MemberStatus.ACTIVE and m.role in {"OWNER", "ADMIN"}
        }
        scope = uow.scopes.get_scope(scope_id)
        if scope is not None and scope.organization_id:
            for om in uow.organizations.list_members(scope.organization_id):
                if om.status == "active" and om.role in {"OWNER", "ADMIN"}:
                    ids.add(om.user_id)
        for uid in extra:
            if uid:
                ids.add(uid)
        return tuple(sorted(ids))

    def create_invite_with_events(
        self,
        principal: Principal,
        scope_id: str,
        *,
        shadow_user_id: str | None = None,
        expires_days: int = 7,
    ) -> tuple[ScopeInvite, str, list[DomainEvent]]:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if is_personal_scope(scope_id):
            raise ValidationError(t("scope.personal_no_external_member"))
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.invite_create_user_required"))

        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found", scope_id=scope_id))
            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            actor_mem = uow.scopes.get_member(scope_id, principal.user_id)
            if not self._is_org_admin_for_scope(uow, scope, principal.user_id):
                ensure_scope_access(principal, scope_id, is_member=actor_mem is not None, write=True)
                if actor_mem is None or actor_mem.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))

            if shadow_user_id is not None:
                m = uow.scopes.get_member(scope_id, shadow_user_id)
                if m is None or m.status != MemberStatus.SHADOW:
                    raise ValidationError(t("scope.not_shadow_member"))

            now = self._clock.now()
            raw_code = generate_raw_token("oc_inv_")
            inv = ScopeInvite(
                invite_id=self._id_gen.new_id("inv"),
                invite_kind="link",
                invite_code_hash=hash_token_sha256(raw_code),
                scope_id=scope_id,
                created_by=principal.user_id,
                shadow_user_id=shadow_user_id,
                status="pending",
                expires_at=now + timedelta(days=max(1, min(90, expires_days))),
                created_at=now,
            )
            uow.scopes.save_invite(inv)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.created",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._scope_admin_user_ids(uow, scope_id, principal.user_id),
                payload={"invite_id": inv.invite_id, "invite_type": "scope", "scope_id": scope_id},
            )
            uow.commit()
            return inv, raw_code, [ev]

    def create_invite(
        self,
        principal: Principal,
        scope_id: str,
        *,
        shadow_user_id: str | None = None,
        expires_days: int = 7,
    ) -> tuple[ScopeInvite, str]:
        inv, raw_code, _ = self.create_invite_with_events(
            principal, scope_id, shadow_user_id=shadow_user_id, expires_days=expires_days
        )
        return inv, raw_code

    def list_scope_invites(self, principal: Principal, scope_id: str) -> list[dict[str, object]]:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found", scope_id=scope_id))
            actor_mem = uow.scopes.get_member(scope_id, principal.user_id)
            if not self._is_org_admin_for_scope(uow, scope, principal.user_id):
                ensure_scope_access(principal, scope_id, is_member=actor_mem is not None, write=False)
                if actor_mem is None or actor_mem.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))
            invites = uow.scopes.list_invites_for_scope(scope_id)
            now = self._clock.now()
            user_ids = {i.target_user_id for i in invites if i.target_user_id} | {i.created_by for i in invites}
            users = uow.users.get_by_ids(list(user_ids)) if user_ids else {}
            out: list[dict[str, object]] = []
            for inv in invites:
                eff_status = "expired" if (inv.status == "pending" and inv.expires_at <= now) else inv.status
                tgt = users.get(inv.target_user_id) if inv.target_user_id else None
                creator = users.get(inv.created_by)
                out.append(
                    {
                        "invite_id": inv.invite_id,
                        "invite_kind": inv.invite_kind,
                        "scope_id": inv.scope_id,
                        "status": eff_status,
                        "target_user_id": inv.target_user_id,
                        "target_username": tgt.username if tgt else None,
                        "target_display_name": tgt.display_name if tgt else None,
                        "inviter_name": creator.display_name if creator else None,
                        "shadow_user_id": inv.shadow_user_id,
                        "expires_at": inv.expires_at.isoformat(),
                        "created_at": inv.created_at.isoformat() if inv.created_at else None,
                        "accepted_at": inv.accepted_at.isoformat() if inv.accepted_at else None,
                    }
                )
            return out

    def revoke_invite(
        self,
        principal: Principal,
        scope_id: str,
        invite_id: str,
    ) -> tuple[ScopeInvite, list[DomainEvent]]:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))
        now = self._clock.now()
        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found", scope_id=scope_id))
            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            actor_mem = uow.scopes.get_member(scope_id, principal.user_id)
            if not self._is_org_admin_for_scope(uow, scope, principal.user_id):
                ensure_scope_access(principal, scope_id, is_member=actor_mem is not None, write=True)
                if actor_mem is None or actor_mem.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))
            inv = uow.scopes.get_invite_by_id(invite_id)
            if inv is None or inv.scope_id != scope_id or inv.status != "pending":
                raise NotFoundError(t("scope.invite_invalid"))
            inv.status = "revoked"
            inv.revoked_by = principal.user_id
            inv.revoked_at = now
            inv.decided_by = principal.user_id
            inv.decided_at = now
            uow.scopes.save_invite(inv)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._scope_admin_user_ids(
                    uow, scope_id, inv.target_user_id, inv.bound_user_id, inv.created_by
                ),
                payload={
                    "invite_id": inv.invite_id,
                    "invite_type": "scope",
                    "scope_id": scope_id,
                    "status": "revoked",
                },
            )
            uow.commit()
            return inv, [ev]

    def list_my_invites(self, principal: Principal) -> dict[str, list[dict[str, object]]]:
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED")
        now = self._clock.now()
        with self._uow() as uow:
            scope_invs = uow.scopes.list_targeted_invites_for_user(principal.user_id)
            org_invs = uow.organizations.list_invites_for_user(principal.user_id)
            inviter_ids = {i.created_by for i in scope_invs}
            users = uow.users.get_by_ids(list(inviter_ids)) if inviter_ids else {}
            s_items: list[dict[str, object]] = []
            for inv in scope_invs:
                scope = uow.scopes.get_scope(inv.scope_id)
                eff_status = "expired" if (inv.status == "pending" and inv.expires_at <= now) else inv.status
                creator = users.get(inv.created_by)
                shadow_m = (
                    uow.scopes.get_member(inv.scope_id, inv.shadow_user_id) if inv.shadow_user_id else None
                )
                shadow_task_count = 0
                if shadow_m is not None and shadow_m.status == MemberStatus.SHADOW:
                    shadow_task_count = sum(
                        1
                        for t_card in uow.tasks.list_tasks_in_scope(inv.scope_id, include_done=False)
                        if t_card.assignee_id == shadow_m.user_id
                    )
                s_items.append(
                    {
                        "invite_id": inv.invite_id,
                        "invite_kind": inv.invite_kind,
                        "scope_id": inv.scope_id,
                        "scope_name": scope.name if scope else inv.scope_id,
                        "inviter_name": creator.display_name if creator else t("scope.team_member_fallback"),
                        "shadow_user_id": inv.shadow_user_id,
                        "shadow_display_name": shadow_m.display_name if shadow_m else None,
                        "shadow_task_count": shadow_task_count,
                        "status": eff_status,
                        "expires_at": inv.expires_at.isoformat(),
                        "created_at": inv.created_at.isoformat() if inv.created_at else None,
                    }
                )
            o_items: list[dict[str, object]] = []
            for oinv in org_invs:
                eff_status = "expired" if (oinv.status == "pending" and oinv.expires_at <= now) else oinv.status
                o_items.append(
                    {
                        "invite_id": oinv.invite_id,
                        "org_id": oinv.org_id,
                        "org_name": oinv.org_name or oinv.org_id,
                        "inviter_name": oinv.inviter_name or t("scope.team_member_fallback"),
                        "role": oinv.role,
                        "status": eff_status,
                        "expires_at": oinv.expires_at.isoformat(),
                        "created_at": oinv.created_at.isoformat() if oinv.created_at else None,
                    }
                )
            return {"scope_invites": s_items, "org_invites": o_items}

    def preview_invite(self, raw_code: str) -> dict[str, object]:
        code_hash = hash_token_sha256(raw_code.strip())
        now = self._clock.now()
        with self._uow() as uow:
            inv = uow.scopes.get_invite(code_hash)
            if inv is None or inv.invite_kind != "link" or inv.status != "pending" or inv.expires_at <= now:
                raise NotFoundError(t("scope.invite_invalid"))
            scope = uow.scopes.get_scope(inv.scope_id)
            if scope is None:
                raise NotFoundError(t("scope.invite_workspace_missing"))
            inviter = uow.users.get_by_id(inv.created_by)
            shadow_m = (
                uow.scopes.get_member(inv.scope_id, inv.shadow_user_id)
                if inv.shadow_user_id
                else None
            )
            shadow_tasks = (
                [
                    t_card
                    for t_card in uow.tasks.list_tasks_in_scope(inv.scope_id, include_done=False)
                    if shadow_m is not None
                    and shadow_m.status == MemberStatus.SHADOW
                    and t_card.assignee_id == shadow_m.user_id
                ]
                if shadow_m is not None
                else []
            )
            return {
                "scope_id": scope.scope_id,
                "scope_name": scope.name,
                "inviter_name": inviter.display_name if inviter else t("scope.team_member_fallback"),
                "shadow_user_id": (
                    shadow_m.user_id
                    if shadow_m is not None and shadow_m.status == MemberStatus.SHADOW
                    else None
                ),
                "shadow_display_name": (
                    shadow_m.display_name
                    if shadow_m is not None and shadow_m.status == MemberStatus.SHADOW
                    else None
                ),
                "shadow_task_count": len(shadow_tasks),
                "bound": inv.bound_user_id is not None,
                "expires_at": inv.expires_at.isoformat(),
            }

    def _consume_invite_tx(
        self,
        uow: UnitOfWork,
        inv: ScopeInvite,
        user_id: str,
    ) -> tuple[dict[str, object], list[DomainEvent]]:
        now = self._clock.now()
        if is_personal_scope(inv.scope_id):
            raise ValidationError(t("scope.personal_no_external_member"))
        if inv.status != "pending":
            raise NotFoundError(t("scope.invite_invalid"))
        if inv.expires_at <= now:
            inv.status = "expired"
            uow.scopes.save_invite(inv)
            uow.commit()
            raise NotFoundError(t("scope.invite_invalid"))
        if inv.bound_user_id is not None and inv.bound_user_id != user_id:
            raise ForbiddenScopeError(t("scope.invite_bound_other_user"), code="INVITE_BOUND_OTHER")

        user = uow.users.get_by_id(user_id)
        if user is None:
            raise NotFoundError(t("auth.user_not_found"))
        settings = uow.admin.get_settings()
        if settings.email_verification_required and not user.is_instance_admin and user.email_verified_at is None:
            raise ForbiddenScopeError(t("auth.email_verification_required"), code="EMAIL_NOT_VERIFIED")

        scope = uow.scopes.get_scope(inv.scope_id)
        if scope is None:
            raise NotFoundError(t("scope.invite_workspace_missing"))
        if scope.organization_id:
            org = uow.organizations.get(scope.organization_id)
            if org is None or org.status != "active":
                raise ValidationError(t("org.archived_readonly"))
            org_mem = uow.organizations.get_member(scope.organization_id, user.user_id)
            if org_mem is None or org_mem.status != "active":
                raise ForbiddenScopeError(t("org.membership_required_for_scope"), code="ORG_MEMBERSHIP_REQUIRED")

        shadow_m = (
            uow.scopes.get_member(inv.scope_id, inv.shadow_user_id)
            if inv.shadow_user_id
            else None
        )
        claiming_active_shadow = shadow_m is not None and shadow_m.status == MemberStatus.SHADOW
        existing_member = uow.scopes.get_member(inv.scope_id, user.user_id)
        already_active_member = (
            existing_member is not None and existing_member.status == MemberStatus.ACTIVE
        )
        if not claiming_active_shadow and not already_active_member:
            self._enforce_member_limit(uow, inv.scope_id)

        reclaimed_count = 0
        if claiming_active_shadow and shadow_m is not None:
            if already_active_member:
                if shadow_m.user_id != user.user_id:
                    reclaimed_count = self._reclaim_shadow_references(
                        uow, inv.scope_id, shadow_m.user_id, user.user_id
                    )
            else:
                merged_aliases = list(shadow_m.unique_aliases)
                for a in inv.unique_aliases:
                    if a.strip() and a.strip() not in merged_aliases:
                        merged_aliases.append(a.strip())
                _, reclaimed_count = self._takeover_shadow_member(
                    uow,
                    scope_id=inv.scope_id,
                    shadow_user_id=shadow_m.user_id,
                    user_id=user.user_id,
                    display_name=shadow_m.display_name,
                    unique_aliases=merged_aliases,
                    role=shadow_m.role,
                    username=user.username,
                )
        elif existing_member is None:
            uow.scopes.save_member(
                ScopeMember(
                    scope_id=inv.scope_id,
                    user_id=user.user_id,
                    display_name=user.display_name,
                    unique_aliases=list(inv.unique_aliases),
                    status=MemberStatus.ACTIVE,
                    role="MEMBER",
                    username=user.username,
                )
            )

        inv.status = "accepted"
        inv.accepted_by_user_id = user.user_id
        inv.accepted_at = now
        inv.decided_by = user.user_id
        inv.decided_at = now
        uow.scopes.save_invite(inv)

        event = emit_domain_event(
            uow,
            self._id_gen,
            self._clock,
            event_type="member.shadow_promoted" if claiming_active_shadow else "member.added",
            scope_id=inv.scope_id,
            actor_id=user.user_id,
            target_user_ids=(user.user_id,),
            payload={
                "scope_id": inv.scope_id,
                "user_id": user.user_id,
                "shadow_user_id": inv.shadow_user_id,
                "reclaimed_tasks": reclaimed_count,
            },
        )
        inv_ev = emit_domain_event(
            uow,
            self._id_gen,
            self._clock,
            event_type="invite.updated",
            scope_id=None,
            actor_id=user.user_id,
            target_user_ids=self._scope_admin_user_ids(uow, inv.scope_id, user.user_id, inv.created_by),
            payload={
                "invite_id": inv.invite_id,
                "invite_type": "scope",
                "scope_id": inv.scope_id,
                "status": "accepted",
            },
        )
        uow.commit()
        return {
            "scope_id": inv.scope_id,
            "user_id": user.user_id,
            "reclaimed_tasks": reclaimed_count,
        }, [event, inv_ev]

    def accept_invite(self, principal: Principal, raw_code: str) -> tuple[dict[str, object], list[DomainEvent]]:
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.invite_accept_user_required"))
        code_hash = hash_token_sha256(raw_code.strip())
        with self._uow() as pre_uow:
            pre_inv = pre_uow.scopes.get_invite(code_hash)
            if pre_inv is None or pre_inv.invite_kind != "link" or pre_inv.status != "pending":
                raise NotFoundError(t("scope.invite_invalid"))
            target_scope_id = pre_inv.scope_id

        with self._uow() as uow:
            uow.scopes.lock_scope(target_scope_id)
            inv = uow.scopes.get_invite(code_hash)
            if inv is None or inv.invite_kind != "link":
                raise NotFoundError(t("scope.invite_invalid"))
            return self._consume_invite_tx(uow, inv, principal.user_id)

    @staticmethod
    def _is_invite_for_user(inv: ScopeInvite, user_id: str) -> bool:
        return (inv.invite_kind == "targeted" and inv.target_user_id == user_id) or (
            inv.invite_kind == "link" and inv.bound_user_id == user_id
        )

    def accept_targeted_invite(
        self,
        principal: Principal,
        invite_id: str,
    ) -> tuple[dict[str, object], list[DomainEvent]]:
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.invite_accept_user_required"))
        with self._uow() as pre_uow:
            pre_inv = pre_uow.scopes.get_invite_by_id(invite_id)
            if pre_inv is None or not self._is_invite_for_user(pre_inv, principal.user_id):
                raise NotFoundError(t("scope.invite_invalid"))
            target_scope_id = pre_inv.scope_id

        with self._uow() as uow:
            uow.scopes.lock_scope(target_scope_id)
            inv = uow.scopes.get_invite_by_id(invite_id)
            if inv is None or not self._is_invite_for_user(inv, principal.user_id):
                raise NotFoundError(t("scope.invite_invalid"))
            return self._consume_invite_tx(uow, inv, principal.user_id)

    def decline_targeted_invite(
        self,
        principal: Principal,
        invite_id: str,
    ) -> tuple[ScopeInvite, list[DomainEvent]]:
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.invite_accept_user_required"))
        now = self._clock.now()
        with self._uow() as pre_uow:
            pre_inv = pre_uow.scopes.get_invite_by_id(invite_id)
            if (
                pre_inv is None
                or not self._is_invite_for_user(pre_inv, principal.user_id)
                or pre_inv.status != "pending"
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            target_scope_id = pre_inv.scope_id

        with self._uow() as uow:
            uow.scopes.lock_scope(target_scope_id)
            inv = uow.scopes.get_invite_by_id(invite_id)
            if (
                inv is None
                or not self._is_invite_for_user(inv, principal.user_id)
                or inv.status != "pending"
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            inv.status = "declined"
            inv.decided_by = principal.user_id
            inv.decided_at = now
            uow.scopes.save_invite(inv)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._scope_admin_user_ids(uow, inv.scope_id, principal.user_id, inv.created_by),
                payload={
                    "invite_id": inv.invite_id,
                    "invite_type": "scope",
                    "scope_id": inv.scope_id,
                    "status": "declined",
                },
            )
            uow.commit()
            return inv, [ev]

    def _require_scope_admin_or_org_admin(
        self,
        uow: UnitOfWork,
        principal: Principal,
        scope: Scope,
    ) -> ScopeMember | None:
        if principal.principal_type == "bot" or not principal.user_id:
            raise ForbiddenScopeError(t("scope.member_manage_user_required"))
        if scope.organization_id:
            org = uow.organizations.get(scope.organization_id)
            if org is None or org.status != "active":
                raise ValidationError(t("org.archived_readonly"))
        is_org_admin = self._is_org_admin_for_scope(uow, scope, principal.user_id)
        actor_member = uow.scopes.get_member(scope.scope_id, principal.user_id)
        if not is_org_admin:
            ensure_scope_access(principal, scope.scope_id, is_member=actor_member is not None, write=True)
            if actor_member is None or actor_member.role not in {"OWNER", "ADMIN"}:
                raise ForbiddenScopeError(t("scope.governance_admin_only"))
        return actor_member

    def set_scope_link(
        self,
        principal: Principal,
        *,
        source_scope_id: str,
        target_scope_id: str,
        tier: ScopeTier,
    ) -> ScopeLink:
        ensure_permission(principal, "scopes:admin", scope_id=source_scope_id)
        if source_scope_id == target_scope_id:
            raise ValidationError(t("scope.link_self_denied"))
        if is_personal_scope(source_scope_id) or is_personal_scope(target_scope_id):
            raise ValidationError(t("scope.personal_no_external_share"))
        with self._uow() as uow:
            source_scope = uow.scopes.get_scope(source_scope_id)
            target_scope = uow.scopes.get_scope(target_scope_id)
            if source_scope is None or target_scope is None:
                raise NotFoundError(t("scope.link_scope_missing"))
            self._require_scope_admin_or_org_admin(uow, principal, source_scope)
            if tier == ScopeTier.SHARED:
                ensure_permission(principal, "scopes:admin", scope_id=target_scope_id)
                self._require_scope_admin_or_org_admin(uow, principal, target_scope)
            uow.scopes.delete_link(target_scope_id, source_scope_id)
            link = ScopeLink(
                source_scope_id=source_scope_id,
                target_scope_id=target_scope_id,
                tier=tier,
            )
            uow.scopes.save_link(link)
            uow.commit()
            return link

    def delete_scope_link(
        self,
        principal: Principal,
        *,
        source_scope_id: str,
        target_scope_id: str,
    ) -> bool:
        ensure_permission(principal, "scopes:admin", scope_id=source_scope_id)
        if source_scope_id == target_scope_id:
            raise ValidationError(t("scope.link_self_denied"))
        with self._uow() as uow:
            source_scope = uow.scopes.get_scope(source_scope_id)
            if source_scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            self._require_scope_admin_or_org_admin(uow, principal, source_scope)
            d1 = uow.scopes.delete_link(source_scope_id, target_scope_id)
            d2 = uow.scopes.delete_link(target_scope_id, source_scope_id)
            deleted = d1 or d2
            uow.commit()
            return deleted

    def list_links(self, principal: Principal, scope_id: str) -> list[ScopeLink]:
        ensure_permission(principal, "schedule:read", scope_id=scope_id)
        with self._uow() as uow:
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=False)
            return uow.scopes.list_links(scope_id)

    def get_scope(self, scope_id: str) -> Scope | None:
        with self._uow() as uow:
            return uow.scopes.get_scope(scope_id)

    def list_active_member_ids(
        self,
        principal: Principal,
        scope_id: str,
        *,
        allow_org_admin: bool = False,
    ) -> set[str]:
        ensure_permission(principal, "schedule:read", scope_id=scope_id)
        with self._uow() as uow:
            if allow_org_admin and principal.user_id and principal.principal_type != "bot":
                scope = uow.scopes.get_scope(scope_id)
                if scope is not None and scope.organization_id:
                    org_mem = uow.organizations.get_member(scope.organization_id, principal.user_id)
                    if org_mem is not None and org_mem.status == "active" and org_mem.role in {"OWNER", "ADMIN"}:
                        return {
                            m.user_id
                            for m in uow.scopes.list_members(scope_id)
                            if m.status == MemberStatus.ACTIVE
                        }
            require_scope_access(uow, principal, scope_id, write=False)
            return {
                m.user_id
                for m in uow.scopes.list_members(scope_id)
                if m.status == MemberStatus.ACTIVE
            }

    def update_scope_with_events(
        self,
        principal: Principal,
        scope_id: str,
        *,
        name: str | None = None,
        liaison_user_id: str | None = None,
        accent_color: str | None = None,
        default_work_preset: WorkPreset | None = None,
        governance_mode: ScopeGovernanceMode | None = None,
        allow_subordinate_direct_decline: bool | None = None,
        allow_member_assign_others: bool | None = None,
        allow_subordinate_cancel_superior_task: bool | None = None,
    ) -> tuple[Scope, list[DomainEvent]]:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            if is_personal_scope(scope_id):
                _, _, _, actor_member = require_scope_access(uow, principal, scope_id, write=True)
                is_org_admin = False
            else:
                actor_member = self._require_scope_admin_or_org_admin(uow, principal, scope)
                is_org_admin = self._is_org_admin_for_scope(uow, scope, principal.user_id)

            changing_governance = any(
                v is not None
                for v in (
                    governance_mode,
                    allow_subordinate_direct_decline,
                    allow_member_assign_others,
                    allow_subordinate_cancel_superior_task,
                )
            )
            if changing_governance:
                if is_personal_scope(scope_id):
                    raise ValidationError(t("scope.personal_no_governance"))
                if not is_org_admin and not can_manage_scope_governance(actor_member):
                    raise ForbiddenScopeError(t("scope.governance_admin_only"))
                scope.governance = apply_governance_patch(
                    scope.governance,
                    mode=governance_mode,
                    allow_subordinate_direct_decline=allow_subordinate_direct_decline,
                    allow_member_assign_others=allow_member_assign_others,
                    allow_subordinate_cancel_superior_task=allow_subordinate_cancel_superior_task,
                )

            if name is not None and name.strip():
                scope.name = name.strip()[:40]
            if liaison_user_id is not None:
                clean_liaison = liaison_user_id.strip()
                if is_personal_scope(scope_id):
                    if clean_liaison != scope.liaison_user_id:
                        raise ValidationError(t("scope.personal_no_external_member"))
                else:
                    if not clean_liaison:
                        raise ValidationError(t("scope.member_not_found"))
                    liaison_mem = uow.scopes.get_member(scope_id, clean_liaison)
                    if liaison_mem is None or liaison_mem.status != MemberStatus.ACTIVE:
                        raise ValidationError(t("scope.member_not_found"))
                    scope.liaison_user_id = clean_liaison
            if accent_color is not None:
                scope.accent_color = accent_color
            if default_work_preset is not None:
                scope.default_work_preset = default_work_preset
                s, e = preset_bounds(default_work_preset, 9 * 60, 18 * 60)
                scope.default_work_start_min = s
                scope.default_work_end_min = e
            scope.version += 1
            uow.scopes.save_scope(scope)
            members = uow.scopes.list_members(scope_id)
            targets = tuple(sorted({m.user_id for m in members if m.status == MemberStatus.ACTIVE}))
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="scope.updated",
                scope_id=scope.scope_id,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "scope_id": scope.scope_id,
                    "governance_mode": scope.governance.mode,
                    "version": scope.version,
                },
            )
            uow.commit()
            return scope, [ev]

    def update_member_role(
        self,
        principal: Principal,
        scope_id: str,
        target_user_id: str,
        new_role: ScopeRole,
    ) -> tuple[ScopeMember, list[DomainEvent]]:
        ensure_permission(principal, "scopes:admin", scope_id=scope_id)
        if not principal.user_id or principal.principal_type == "bot":
            raise ForbiddenScopeError(t("scope.member_manage_user_required"))
        if is_personal_scope(scope_id):
            raise ValidationError(t("scope.personal_no_roles"))
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            members = uow.scopes.list_members(scope_id)
            actor_member = next((m for m in members if m.user_id == principal.user_id), None)
            is_org_admin = self._is_org_admin_for_scope(uow, scope, principal.user_id)
            if not is_org_admin:
                ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)
            target_member = next((m for m in members if m.user_id == target_user_id), None)
            if target_member is None:
                raise NotFoundError(t("scope.member_not_found"))

            owner_count = sum(1 for m in members if m.role == "OWNER")
            if is_org_admin:
                if target_member.role == "OWNER" and new_role != "OWNER" and owner_count <= 1:
                    raise ValidationError(t("scope.role_update_failed"))
            else:
                allowed, error_kind, reason = evaluate_member_role_change(
                    actor_member=actor_member,
                    target_member=target_member,
                    new_role=new_role,
                    owner_count=owner_count,
                )
                if not allowed:
                    if error_kind == "sole_owner":
                        raise ValidationError(reason or t("scope.role_update_failed"))
                    raise ForbiddenScopeError(reason or t("scope.role_update_denied"))

            if target_member.role == new_role:
                return target_member, []

            target_member.role = new_role
            uow.scopes.save_member(target_member)
            prev_ver = scope.version
            scope.version = prev_ver + 1
            uow.scopes.save_scope(scope, expected_version=prev_ver)
            targets = tuple(sorted({m.user_id for m in members if m.status == MemberStatus.ACTIVE}))
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="scope.updated",
                scope_id=scope_id,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "scope_id": scope_id,
                    "member_user_id": target_user_id,
                    "new_role": new_role,
                    "version": scope.version,
                },
            )
            uow.commit()
            return target_member, [ev]

    def remove_member(
        self,
        principal: Principal,
        scope_id: str,
        member_user_id: str,
    ) -> tuple[dict[str, object], list[DomainEvent]]:
        ensure_permission(principal, "tasks:write", scope_id=scope_id)
        if not principal.user_id or principal.principal_type == "bot":
            raise ValidationError(t("scope.member_manage_user_required"))
        if is_personal_scope(scope_id):
            raise ForbiddenScopeError(t("scope.personal_no_remove"))

        now = self._clock.now()
        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            members = uow.scopes.list_members(scope_id)
            actor_member = next((m for m in members if m.user_id == principal.user_id), None)
            is_org_admin = self._is_org_admin_for_scope(uow, scope, principal.user_id)
            is_self = member_user_id == principal.user_id
            if not is_self:
                ensure_permission(principal, "scopes:admin", scope_id=scope_id)
            if not is_org_admin:
                ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)

            target_member = next((m for m in members if m.user_id == member_user_id), None)
            if target_member is None:
                raise NotFoundError(t("scope.member_not_found"))

            owner_count = sum(1 for m in members if m.role == "OWNER")
            if not is_self and not is_org_admin:
                if actor_member is None or actor_member.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("scope.remove_owner_admin_only"))
                if actor_member.role == "ADMIN" and target_member.role != "MEMBER":
                    raise ForbiddenScopeError(t("scope.remove_admin_member_only"))
            if target_member.role == "OWNER" and owner_count <= 1:
                raise ValidationError(t("scope.remove_sole_owner"))

            # On independent workspaces, auto-transfer attachments owned by the departing user to workspace OWNER
            # (preserving original uploader_id; soft-degradation allows owner overage without freezing uploads).
            transferred_attachments = 0
            if scope.organization_id is None:
                remaining_owners = [
                    m
                    for m in members
                    if m.user_id != member_user_id and m.role == "OWNER" and m.status == MemberStatus.ACTIVE
                ]
                owner_uid = (
                    scope.liaison_user_id
                    if any(m.user_id == scope.liaison_user_id for m in remaining_owners)
                    else (remaining_owners[0].user_id if remaining_owners else scope.liaison_user_id)
                )
                if owner_uid and owner_uid != member_user_id:
                    for att in uow.attachments.list_for_scope(scope_id):
                        if att.resource_owner_type == "user" and att.resource_owner_id == member_user_id:
                            uow.attachments.update_owner(att.attachment_id, owner_type="user", owner_id=owner_uid)
                            uow.attachments.append_transfer_audit(
                                AttachmentTransferAudit(
                                    transfer_audit_id=self._id_gen.new_id("ata"),
                                    attachment_id=att.attachment_id,
                                    scope_id=scope_id,
                                    from_owner_type="user",
                                    from_owner_id=member_user_id,
                                    to_owner_type="user",
                                    to_owner_id=owner_uid,
                                    actor_user_id=principal.user_id,
                                    reason="member_removed_auto_transfer",
                                    created_at=now,
                                )
                            )
                            transferred_attachments += 1

            # Revoke personal Bot grants bound to the departing user in this scope.
            for grant in uow.tokens.list_grants_for_scope(scope_id):
                tok = uow.tokens.get_by_id(grant.token_id)
                if (
                    tok is not None
                    and tok.bot_kind == "personal"
                    and tok.user_id == member_user_id
                    and grant.status != "revoked"
                ):
                    revoked_grant = grant
                    uow.tokens.save_grant(
                        type(grant)(
                            grant_id=revoked_grant.grant_id,
                            token_id=revoked_grant.token_id,
                            scope_id=revoked_grant.scope_id,
                            status="revoked",
                            permissions=revoked_grant.permissions,
                            resource_owner_type=revoked_grant.resource_owner_type,
                            resource_owner_id=revoked_grant.resource_owner_id,
                            granted_by=revoked_grant.granted_by,
                            approved_by=revoked_grant.approved_by,
                            expires_at=revoked_grant.expires_at,
                            grant_version=revoked_grant.grant_version + 1,
                            created_at=revoked_grant.created_at,
                            updated_at=now,
                            revoked_at=now,
                        )
                    )
                    uow.tokens.bump_grant_version(tok.token_id)

            scope_tasks = uow.tasks.list_tasks_in_scope(scope_id, include_done=False)
            unassigned_count = 0
            for task in scope_tasks:
                if task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
                    continue
                if task.assignee_id != member_user_id and task.pending_handoff_to != member_user_id:
                    continue
                prev_version = task.version
                if task.assignee_id == member_user_id:
                    task.assignee_id = "UNASSIGNED"
                    unassigned_count += 1
                if task.pending_handoff_to == member_user_id:
                    task.pending_handoff_to = None
                task.version = prev_version + 1
                task.updated_at = now
                uow.tasks.update_task(task, prev_version)
                sync_time_block(uow, task)
                if task.assignee_id == "UNASSIGNED":
                    uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
                    uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
                uow.tasks.append_audit(
                    TaskAuditEntry(
                        audit_id=self._id_gen.new_id("aud"),
                        task_id=task.task_id,
                        actor_id=principal.user_id,
                        action="unassign_member_removed",
                        diff={
                            "removed_user_id": member_user_id,
                            "assignee_id": task.assignee_id,
                        },
                        created_at=now,
                    )
                )

            uow.scopes.delete_member(scope_id, member_user_id)
            uow.webhooks.deactivate_member_subscriptions(scope_id, member_user_id)
            uow.scopes.revoke_pending_invites_for_scope_user(
                scope_id,
                member_user_id,
                revoked_by=principal.user_id,
                revoked_at=now,
            )
            if scope.liaison_user_id == member_user_id:
                rem_owners = [
                    m
                    for m in members
                    if m.user_id != member_user_id and m.status == MemberStatus.ACTIVE and m.role == "OWNER"
                ]
                rem_active = [
                    m for m in members if m.user_id != member_user_id and m.status == MemberStatus.ACTIVE
                ]
                if rem_owners:
                    scope.liaison_user_id = rem_owners[0].user_id
                elif rem_active:
                    scope.liaison_user_id = rem_active[0].user_id
            prev_ver = scope.version
            scope.version = prev_ver + 1
            uow.scopes.save_scope(scope, expected_version=prev_ver)
            targets = tuple(
                sorted(
                    {
                        member_user_id,
                        *(m.user_id for m in members if m.status == MemberStatus.ACTIVE),
                    }
                )
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="scope.member_removed",
                scope_id=scope_id,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "scope_id": scope_id,
                    "user_id": member_user_id,
                    "self_leave": is_self,
                    "unassigned_tasks": unassigned_count,
                    "transferred_attachments": transferred_attachments,
                },
            )
            uow.commit()
            return (
                {
                    "removed": True,
                    "scope_id": scope_id,
                    "user_id": member_user_id,
                    "unassigned_tasks": unassigned_count,
                    "transferred_attachments": transferred_attachments,
                },
                [ev],
            )
