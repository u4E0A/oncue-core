"""Lightweight organization lifecycle, membership, workspace adoption, offboarding, and audits."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    ForbiddenScopeError,
    NotFoundError,
    PlanLimitExceededError,
    UnauthorizedError,
    ValidationError,
    VersionConflictError,
)
from oncue.domain.i18n import t
from oncue.domain.models import (
    AttachmentTransferAudit,
    DomainEvent,
    MemberStatus,
    Organization,
    OrganizationAuditLog,
    OrganizationInvite,
    OrganizationMember,
    OrganizationScopeTransfer,
    OrgRole,
    Principal,
    Scope,
    ScopeMember,
    SubjectType,
    TaskAuditEntry,
    TaskState,
    WorkPreset,
)
from oncue.domain.ports import Clock, IdGenerator, PasswordHasher, UnitOfWork, UoWFactory
from oncue.domain.rules.privacy import ensure_human_or_pat, is_personal_scope
from oncue.domain.rules.time_resolver import preset_bounds
from oncue.domain.services.common import count_free_owned_organizations, emit_domain_event, normalize_handle
from oncue.domain.services.resource_owner import lock_resource_owner_pair
from oncue.domain.services.task_support import sync_time_block


class OrganizationService:
    """Domain service governing organizations, separate from workspace content access."""

    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        password_hasher: PasswordHasher,
        *,
        billing_provider: BillingProvider | None = None,
    ) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._hasher = password_hasher
        self._billing_provider = billing_provider

    def set_billing_provider(self, provider: BillingProvider | None) -> None:
        self._billing_provider = provider

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def _verify_password_once(self, uow: UnitOfWork, user_id: str, password: str) -> None:
        if not password:
            raise UnauthorizedError(t("org.password_confirm_required"), code="PASSWORD_CONFIRM_REQUIRED")
        user = uow.users.get_by_id(user_id)
        if user is None or not user.password_hash or not self._hasher.verify_password(password, user.password_hash):
            raise UnauthorizedError(t("org.password_confirm_failed"), code="INVALID_PASSWORD")

    @staticmethod
    def _require_org_member(
        uow: UnitOfWork,
        org_id: str,
        user_id: str,
        *,
        roles: set[OrgRole] | None = None,
        allow_archived: bool = False,
    ) -> tuple[Organization, OrganizationMember]:
        org = uow.organizations.get(org_id)
        if org is None:
            raise NotFoundError(t("org.not_found"))
        if not allow_archived and org.status != "active":
            raise ValidationError(t("org.archived_readonly"))
        mem = uow.organizations.get_member(org_id, user_id)
        if mem is None or mem.status != "active":
            raise ForbiddenScopeError(t("org.membership_required"), code="ORG_MEMBERSHIP_REQUIRED")
        if roles is not None and mem.role not in roles:
            raise ForbiddenScopeError(t("org.admin_required"), code="ORG_ROLE_REQUIRED")
        return org, mem

    def _record_audit(
        self,
        uow: UnitOfWork,
        *,
        org_id: str,
        actor_user_id: str,
        action: str,
        target_type: str,
        target_id: str | None,
        summary: str,
        meta: dict[str, Any] | None = None,
    ) -> None:
        actor = uow.users.get_by_id(actor_user_id)
        label = f"@{actor.username}" if actor else actor_user_id
        uow.organizations.append_audit_log(
            OrganizationAuditLog(
                log_id=self._id_gen.new_id("oaud"),
                org_id=org_id,
                actor_user_id=actor_user_id,
                actor_label=label,
                action=action,
                target_type=target_type,
                target_id=target_id,
                summary=summary[:240],
                meta=meta or {},
                created_at=self._clock.now(),
            )
        )

    def _enforce_org_seat_limit(self, uow: UnitOfWork, org_id: str) -> None:
        if self._billing_provider is None:
            return
        inst = uow.admin.get_settings()
        ent = self._billing_provider.resolve_entitlement("organization", org_id, inst)
        seats = uow.organizations.count_occupied_seats(org_id)
        if ent.max_org_seats is not None and seats >= ent.max_org_seats:
            raise PlanLimitExceededError(
                t("org.seat_limit", current=seats, limit=ent.max_org_seats),
                meta={
                    "limit_kind": "max_org_seats",
                    "owner_type": "organization",
                    "owner_id": org_id,
                    "current": seats,
                    "limit": ent.max_org_seats,
                    "plan_id": ent.plan_id,
                    "plan_name": ent.plan_name,
                },
            )

    def list_my_organizations(
        self,
        principal: Principal,
        *,
        include_archived: bool = False,
    ) -> list[tuple[Organization, OrganizationMember]]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            return uow.organizations.list_for_user(principal.user_id, include_archived=include_archived)

    def create_organization(
        self,
        principal: Principal,
        *,
        name: str,
        slug: str | None = None,
    ) -> tuple[Organization, OrganizationMember]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        clean_name = name.strip()[:80]
        if not clean_name:
            raise ValidationError(t("org.name_required"))
        clean_slug = (slug or "").strip().lower() or None
        now = self._clock.now()
        with self._uow() as uow:
            uow.users.lock_user(principal.user_id)
            user = uow.users.get_by_id(principal.user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            if self._billing_provider is not None and not user.is_instance_admin:
                inst = uow.admin.get_settings()
                ent = self._billing_provider.resolve_entitlement("user", user.user_id, inst)
                if ent.max_free_orgs is not None:
                    free_owned, _ = count_free_owned_organizations(
                        uow, self._billing_provider, user.user_id, inst
                    )
                    if free_owned >= ent.max_free_orgs:
                        raise PlanLimitExceededError(
                            t("org.create_limit", current=free_owned, limit=ent.max_free_orgs),
                            meta={
                                "limit_kind": "max_free_orgs",
                                "current": free_owned,
                                "limit": ent.max_free_orgs,
                                "plan_id": ent.plan_id,
                                "plan_name": ent.plan_name,
                            },
                        )
            if clean_slug and uow.organizations.get_by_slug(clean_slug) is not None:
                raise ValidationError(t("org.slug_taken"))
            org = Organization(
                org_id=self._id_gen.new_id("org"),
                name=clean_name,
                slug=clean_slug,
                status="active",
                created_by=user.user_id,
                created_at=now,
                updated_at=now,
            )
            mem = OrganizationMember(
                org_id=org.org_id,
                user_id=user.user_id,
                role="OWNER",
                status="active",
                joined_at=now,
                updated_at=now,
                username=user.username,
                display_name=user.display_name,
            )
            uow.organizations.create(org)
            uow.organizations.save_member(mem)
            self._record_audit(
                uow,
                org_id=org.org_id,
                actor_user_id=user.user_id,
                action="org.created",
                target_type="organization",
                target_id=org.org_id,
                summary=f"Created organization {clean_name}",
            )
            uow.commit()
            return org, mem

    def get_organization(
        self,
        principal: Principal,
        org_id: str,
    ) -> tuple[Organization, OrganizationMember]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            return self._require_org_member(uow, org_id, principal.user_id, allow_archived=True)

    def update_organization(
        self,
        principal: Principal,
        org_id: str,
        *,
        name: str | None = None,
    ) -> tuple[Organization, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            org, _ = self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            if name is not None and name.strip():
                org.name = name.strip()[:80]
            org.updated_at = now
            uow.organizations.save(org)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.updated",
                target_type="organization",
                target_id=org_id,
                summary=f"Updated organization name to {org.name}",
            )
            members = uow.organizations.list_members(org_id)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=tuple(m.user_id for m in members if m.status == "active"),
                payload={"org_id": org_id, "name": org.name},
            )
            uow.commit()
            return org, [ev]

    def transfer_ownership(
        self,
        principal: Principal,
        org_id: str,
        *,
        target_user_id: str,
        current_password: str,
    ) -> tuple[OrganizationMember, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            self._verify_password_once(uow, principal.user_id, current_password)
            if target_user_id == principal.user_id:
                raise ValidationError(t("org.transfer_self_denied"))
            target_mem = uow.organizations.get_member(org_id, target_user_id)
            if target_mem is None or target_mem.status != "active":
                raise NotFoundError(t("org.member_not_found"))
            actor_mem = uow.organizations.get_member(org_id, principal.user_id)
            assert actor_mem is not None
            target_mem.role = "OWNER"
            target_mem.updated_at = now
            actor_mem.role = "ADMIN"
            actor_mem.updated_at = now
            uow.organizations.save_member(target_mem)
            uow.organizations.save_member(actor_mem)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.ownership_transferred",
                target_type="user",
                target_id=target_user_id,
                summary="Transferred organization ownership",
                meta={"from_user_id": principal.user_id, "to_user_id": target_user_id},
            )
            members = uow.organizations.list_members(org_id)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=tuple(m.user_id for m in members if m.status == "active"),
                payload={"org_id": org_id, "ownership_transferred_to": target_user_id},
            )
            uow.commit()
            return target_mem, [ev]

    def archive_organization(
        self,
        principal: Principal,
        org_id: str,
        *,
        current_password: str,
    ) -> tuple[Organization, list[DomainEvent], list[str]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        revoked_token_ids: list[str] = []
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            org, _ = self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            self._verify_password_once(uow, principal.user_id, current_password)
            if self._billing_provider is not None and self._billing_provider.has_active_paid_obligations(
                "organization", org_id
            ):
                raise ValidationError(
                    t("org.archive_blocked_active_subscription"),
                    code="ORG_ACTIVE_SUBSCRIPTION",
                )
            org.status = "archived"
            org.archived_at = now
            org.updated_at = now
            uow.organizations.save(org)
            for inv in uow.organizations.list_invites_for_org(org_id, status="pending"):
                uow.organizations.transition_invite_status(
                    inv.invite_id,
                    org_id=org_id,
                    to_status="revoked",
                    decided_by=principal.user_id,
                    decided_at=now,
                )
            for tx in uow.organizations.list_transfers_for_org(org_id, status="pending"):
                uow.organizations.transition_transfer_status(
                    tx.transfer_id,
                    org_id=org_id,
                    to_status="cancelled",
                    updated_at=now,
                )
            for s in uow.scopes.list_scopes_for_organization(org_id):
                revoked_token_ids.extend(uow.tokens.revoke_grants_for_scope(s.scope_id, now))
                uow.scopes.revoke_pending_invites_for_scope(
                    s.scope_id, revoked_by=principal.user_id, revoked_at=now
                )
                uow.webhooks.deactivate_scope_subscriptions(s.scope_id, now)
            for tok in uow.tokens.list_for_organization(org_id):
                if uow.tokens.revoke_by_id(tok.token_id, now):
                    revoked_token_ids.append(tok.token_id)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.archived",
                target_type="organization",
                target_id=org_id,
                summary="Archived organization",
            )
            members = uow.organizations.list_members(org_id)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=tuple(m.user_id for m in members),
                payload={"org_id": org_id, "status": "archived"},
            )
            uow.commit()
            return org, [ev], list(dict.fromkeys(revoked_token_ids))

    def list_members(self, principal: Principal, org_id: str) -> list[OrganizationMember]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id, allow_archived=True)
            return uow.organizations.list_members(org_id)

    def create_invite(
        self,
        principal: Principal,
        org_id: str,
        *,
        target_username: str | None = None,
        target_user_id: str | None = None,
        role: Literal["ADMIN", "MEMBER"] = "MEMBER",
        expires_days: int = 7,
    ) -> tuple[OrganizationInvite, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            org, actor_mem = self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"})
            if role == "ADMIN" and actor_mem.role != "OWNER":
                raise ForbiddenScopeError(t("org.owner_required_admin_role"))
            clean_un = normalize_handle(target_username)
            target = (
                uow.users.get_by_username(clean_un)
                if clean_un
                else (uow.users.get_by_id((target_user_id or "").strip()) if target_user_id else None)
            )
            if target is None or target.is_disabled:
                raise NotFoundError(t("scope.target_user_not_found"))
            target_prefs = uow.users.get_preferences(target.user_id)
            if target_prefs is not None and target_prefs.direct_add_policy == "self_join_only":
                raise ForbiddenScopeError(t("scope.direct_add_denied"), code="DIRECT_ADD_DENIED")

            existing_mem = uow.organizations.get_member(org_id, target.user_id)
            if existing_mem is not None and existing_mem.status == "active":
                raise ValidationError(t("org.already_member"))

            existing_inv = uow.organizations.find_pending_invite(org_id, target.user_id)
            if existing_inv is not None:
                if existing_inv.expires_at > now:
                    return existing_inv, []
                uow.organizations.transition_invite_status(
                    existing_inv.invite_id,
                    org_id=org_id,
                    to_status="expired",
                    decided_by=None,
                    decided_at=now,
                )

            inv = OrganizationInvite(
                invite_id=self._id_gen.new_id("oinv"),
                org_id=org_id,
                target_user_id=target.user_id,
                role=role,
                invited_by=principal.user_id,
                status="pending",
                expires_at=now + timedelta(days=max(1, min(30, expires_days))),
                created_at=now,
                org_name=org.name,
                target_username=target.username,
                target_display_name=target.display_name,
            )
            uow.organizations.save_invite(inv)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.invite_created",
                target_type="user",
                target_id=target.user_id,
                summary=f"Invited @{target.username} as {role}",
                meta={"invite_id": inv.invite_id, "role": role},
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.created",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._org_admin_user_ids(uow, org_id, target.user_id),
                payload={"invite_id": inv.invite_id, "invite_type": "organization", "org_id": org_id},
            )
            uow.commit()
            return inv, [ev]

    def list_org_invites(self, principal: Principal, org_id: str) -> list[OrganizationInvite]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"}, allow_archived=True)
            return uow.organizations.list_invites_for_org(org_id)

    @staticmethod
    def _org_admin_user_ids(uow: UnitOfWork, org_id: str, *extra: str | None) -> tuple[str, ...]:
        ids = {
            m.user_id
            for m in uow.organizations.list_members(org_id)
            if m.status == "active" and m.role in {"OWNER", "ADMIN"}
        }
        for uid in extra:
            if uid:
                ids.add(uid)
        return tuple(sorted(ids))

    def _emit_org_updated(
        self,
        uow: UnitOfWork,
        *,
        org_id: str,
        actor_id: str,
        extra_targets: tuple[str, ...] = (),
        payload: dict[str, Any] | None = None,
    ) -> DomainEvent:
        return emit_domain_event(
            uow,
            self._id_gen,
            self._clock,
            event_type="organization.updated",
            scope_id=None,
            actor_id=actor_id,
            target_user_ids=self._org_admin_user_ids(uow, org_id, actor_id, *extra_targets),
            payload={"org_id": org_id, **(payload or {})},
        )

    def revoke_invite_with_events(
        self, principal: Principal, org_id: str, invite_id: str
    ) -> tuple[OrganizationInvite, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"})
            inv = uow.organizations.get_invite(invite_id)
            if inv is None or inv.org_id != org_id or inv.status != "pending":
                raise NotFoundError(t("scope.invite_invalid"))
            if not uow.organizations.transition_invite_status(
                invite_id,
                org_id=org_id,
                to_status="revoked",
                decided_by=principal.user_id,
                decided_at=now,
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            inv.status = "revoked"
            inv.decided_by = principal.user_id
            inv.decided_at = now
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.invite_revoked",
                target_type="org_invite",
                target_id=invite_id,
                summary="Revoked organization invite",
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._org_admin_user_ids(uow, org_id, inv.target_user_id, inv.invited_by),
                payload={
                    "invite_id": inv.invite_id,
                    "invite_type": "organization",
                    "org_id": org_id,
                    "status": "revoked",
                },
            )
            uow.commit()
            return inv, [ev]

    def revoke_invite(self, principal: Principal, org_id: str, invite_id: str) -> OrganizationInvite:
        inv, _ = self.revoke_invite_with_events(principal, org_id, invite_id)
        return inv

    def accept_invite(
        self,
        principal: Principal,
        invite_id: str,
    ) -> tuple[OrganizationMember, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as pre_uow:
            pre = pre_uow.organizations.get_invite(invite_id)
            if pre is None or pre.target_user_id != principal.user_id:
                raise NotFoundError(t("scope.invite_invalid"))
            target_org_id = pre.org_id

        with self._uow() as uow:
            # Lock organization BEFORE any SELECT in this transaction (avoids InnoDB REPEATABLE READ snapshot skew).
            uow.organizations.lock_organization(target_org_id)
            org = uow.organizations.get(target_org_id)
            if org is None or org.status != "active":
                raise NotFoundError(t("org.not_found"))
            inv = uow.organizations.get_invite(invite_id)
            if (
                inv is None
                or inv.org_id != target_org_id
                or inv.target_user_id != principal.user_id
                or inv.status != "pending"
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            if inv.expires_at <= now:
                uow.organizations.transition_invite_status(
                    invite_id,
                    org_id=target_org_id,
                    to_status="expired",
                    decided_by=None,
                    decided_at=now,
                )
                uow.commit()
                raise NotFoundError(t("scope.invite_invalid"))

            existing_mem = uow.organizations.get_member(inv.org_id, principal.user_id)
            if existing_mem is None:
                self._enforce_org_seat_limit(uow, inv.org_id)
            if not uow.organizations.transition_invite_status(
                invite_id,
                org_id=target_org_id,
                to_status="accepted",
                decided_by=principal.user_id,
                decided_at=now,
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            user = uow.users.get_by_id(principal.user_id)
            mem = OrganizationMember(
                org_id=inv.org_id,
                user_id=principal.user_id,
                role=inv.role,
                status="active",
                joined_at=existing_mem.joined_at if existing_mem else now,
                updated_at=now,
                username=user.username if user else None,
                display_name=user.display_name if user else None,
            )
            uow.organizations.save_member(mem)
            self._record_audit(
                uow,
                org_id=inv.org_id,
                actor_user_id=principal.user_id,
                action="org.member_joined",
                target_type="user",
                target_id=principal.user_id,
                summary=f"Accepted invite and joined as {inv.role}",
                meta={"invite_id": invite_id},
            )
            targets = self._org_admin_user_ids(uow, inv.org_id, principal.user_id, inv.invited_by)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={"org_id": inv.org_id, "joined_user_id": principal.user_id},
            )
            inv_ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "invite_id": invite_id,
                    "invite_type": "organization",
                    "org_id": inv.org_id,
                    "status": "accepted",
                },
            )
            uow.commit()
            return mem, [ev, inv_ev]

    def decline_invite_with_events(
        self, principal: Principal, invite_id: str
    ) -> tuple[OrganizationInvite, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as pre_uow:
            pre = pre_uow.organizations.get_invite(invite_id)
            if pre is None or pre.target_user_id != principal.user_id:
                raise NotFoundError(t("scope.invite_invalid"))
            target_org_id = pre.org_id

        with self._uow() as uow:
            uow.organizations.lock_organization(target_org_id)
            inv = uow.organizations.get_invite(invite_id)
            if (
                inv is None
                or inv.org_id != target_org_id
                or inv.target_user_id != principal.user_id
                or inv.status != "pending"
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            if not uow.organizations.transition_invite_status(
                invite_id,
                org_id=target_org_id,
                to_status="declined",
                decided_by=principal.user_id,
                decided_at=now,
            ):
                raise NotFoundError(t("scope.invite_invalid"))
            inv.status = "declined"
            inv.decided_by = principal.user_id
            inv.decided_at = now
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="invite.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=self._org_admin_user_ids(uow, target_org_id, principal.user_id, inv.invited_by),
                payload={
                    "invite_id": invite_id,
                    "invite_type": "organization",
                    "org_id": target_org_id,
                    "status": "declined",
                },
            )
            uow.commit()
            return inv, [ev]

    def decline_invite(self, principal: Principal, invite_id: str) -> OrganizationInvite:
        inv, _ = self.decline_invite_with_events(principal, invite_id)
        return inv

    def update_member_role(
        self,
        principal: Principal,
        org_id: str,
        target_user_id: str,
        *,
        role: OrgRole,
    ) -> tuple[OrganizationMember, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            target = uow.organizations.get_member(org_id, target_user_id)
            if target is None:
                raise NotFoundError(t("org.member_not_found"))
            if target.role == "OWNER" and role != "OWNER" and uow.organizations.count_owners(org_id) <= 1:
                raise ValidationError(t("org.sole_owner_required"))
            target.role = role
            target.updated_at = now
            uow.organizations.save_member(target)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.member_role_updated",
                target_type="user",
                target_id=target_user_id,
                summary=f"Changed role to {role}",
                meta={"role": role},
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.updated",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=(target_user_id,),
                payload={"org_id": org_id, "member_user_id": target_user_id, "role": role},
            )
            uow.commit()
            return target, [ev]

    def remove_member(
        self,
        principal: Principal,
        org_id: str,
        target_user_id: str,
    ) -> tuple[dict[str, Any], list[DomainEvent], list[str], list[str]]:
        """Offboard a member or self-leave; revokes org scopes, pending invites, and Bot grants atomically.

        Returns `(result_dict, events, revoked_token_ids, affected_scope_ids)`.
        """
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            _, actor_mem = self._require_org_member(uow, org_id, principal.user_id)
            target = uow.organizations.get_member(org_id, target_user_id)
            if target is None:
                raise NotFoundError(t("org.member_not_found"))
            is_self = target_user_id == principal.user_id
            if not is_self:
                if actor_mem.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError(t("org.admin_required"))
                if actor_mem.role == "ADMIN" and target.role != "MEMBER":
                    raise ForbiddenScopeError(t("org.owner_required_admin_role"))
            if target.role == "OWNER" and uow.organizations.count_owners(org_id) <= 1:
                raise ValidationError(t("org.sole_owner_required"))

            affected_scope_ids: list[str] = []
            unassigned_tasks = 0
            org_scopes = sorted(uow.scopes.list_scopes_for_organization(org_id), key=lambda s: s.scope_id)
            locked_member_scopes: list[tuple[Scope, list[ScopeMember], ScopeMember]] = []
            for s in org_scopes:
                uow.scopes.lock_scope(s.scope_id)
                fresh_scope = uow.scopes.get_scope(s.scope_id)
                if fresh_scope is None or fresh_scope.organization_id != org_id:
                    continue
                members_in_scope = uow.scopes.list_members(fresh_scope.scope_id)
                sm = next((m for m in members_in_scope if m.user_id == target_user_id), None)
                if sm is None:
                    continue
                if sm.role == "OWNER":
                    other_active_owners = [
                        m
                        for m in members_in_scope
                        if m.user_id != target_user_id and m.status == MemberStatus.ACTIVE and m.role == "OWNER"
                    ]
                    if not other_active_owners:
                        raise ValidationError(
                            t("org.sole_scope_owner", scope_name=fresh_scope.name),
                            code="ORG_SOLE_SCOPE_OWNER",
                            meta={"scope_id": fresh_scope.scope_id},
                        )
                locked_member_scopes.append((fresh_scope, members_in_scope, sm))

            for scope, members_in_scope, _sm in locked_member_scopes:
                affected_scope_ids.append(scope.scope_id)
                for task in uow.tasks.list_tasks_in_scope(scope.scope_id, include_done=False):
                    if task.state in {TaskState.DONE, TaskState.CANCELLED_NOTICE}:
                        continue
                    if task.assignee_id != target_user_id and task.pending_handoff_to != target_user_id:
                        continue
                    prev_ver = task.version
                    if task.assignee_id == target_user_id:
                        task.assignee_id = "UNASSIGNED"
                        unassigned_tasks += 1
                    if task.pending_handoff_to == target_user_id:
                        task.pending_handoff_to = None
                    task.version = prev_ver + 1
                    task.updated_at = now
                    uow.tasks.update_task(task, prev_ver)
                    sync_time_block(uow, task)
                    if task.assignee_id == "UNASSIGNED":
                        uow.notifications.cancel_pending_for_task(task.task_id, "DUE_SOON", now)
                        uow.notifications.cancel_pending_for_task(task.task_id, "UNLOCKED", now)
                    uow.tasks.append_audit(
                        TaskAuditEntry(
                            audit_id=self._id_gen.new_id("aud"),
                            task_id=task.task_id,
                            actor_id=principal.user_id,
                            action="unassign_org_member_removed",
                            diff={"removed_user_id": target_user_id},
                            created_at=now,
                        )
                    )
                for att in uow.attachments.list_for_scope(scope.scope_id):
                    if att.resource_owner_type == "user" and att.resource_owner_id == target_user_id:
                        uow.attachments.update_owner(
                            att.attachment_id, owner_type="organization", owner_id=org_id
                        )
                        uow.attachments.append_transfer_audit(
                            AttachmentTransferAudit(
                                transfer_audit_id=self._id_gen.new_id("ata"),
                                attachment_id=att.attachment_id,
                                scope_id=scope.scope_id,
                                from_owner_type="user",
                                from_owner_id=target_user_id,
                                to_owner_type="organization",
                                to_owner_id=org_id,
                                actor_user_id=principal.user_id,
                                reason="org_member_removed_auto_transfer",
                                created_at=now,
                            )
                        )
                uow.scopes.delete_member(scope.scope_id, target_user_id)
                uow.webhooks.deactivate_member_subscriptions(scope.scope_id, target_user_id, now)
                if scope.liaison_user_id == target_user_id:
                    rem_owners = [
                        m
                        for m in members_in_scope
                        if m.user_id != target_user_id and m.status == MemberStatus.ACTIVE and m.role == "OWNER"
                    ]
                    rem_active = [
                        m for m in members_in_scope if m.user_id != target_user_id and m.status == MemberStatus.ACTIVE
                    ]
                    if rem_owners:
                        scope.liaison_user_id = rem_owners[0].user_id
                    elif rem_active:
                        scope.liaison_user_id = rem_active[0].user_id
                prev_scope_ver = scope.version
                scope.version = prev_scope_ver + 1
                uow.scopes.save_scope(scope, expected_version=prev_scope_ver)

            for s in org_scopes:
                uow.scopes.revoke_pending_invites_for_scope_user(
                    s.scope_id,
                    target_user_id,
                    revoked_by=principal.user_id,
                    revoked_at=now,
                )
            uow.organizations.revoke_pending_invites_for_user(
                org_id,
                target_user_id,
                decided_by=principal.user_id,
                decided_at=now,
            )
            revoked_token_ids = uow.tokens.revoke_grants_for_org_user(org_id, target_user_id, now)
            uow.organizations.delete_member(org_id, target_user_id)

            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.member_removed" if not is_self else "org.member_left",
                target_type="user",
                target_id=target_user_id,
                summary="Removed member from organization" if not is_self else "Member left organization",
                meta={
                    "removed_scopes": affected_scope_ids,
                    "unassigned_tasks": unassigned_tasks,
                    "revoked_bot_tokens": len(revoked_token_ids),
                },
            )
            members = uow.organizations.list_members(org_id)
            targets = tuple(sorted({target_user_id, *(m.user_id for m in members if m.status == "active")}))
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="organization.member_removed",
                scope_id=None,
                actor_id=principal.user_id,
                target_user_ids=targets,
                payload={
                    "org_id": org_id,
                    "user_id": target_user_id,
                    "scope_ids": affected_scope_ids,
                    "self_leave": is_self,
                },
            )
            uow.commit()
            return (
                {
                    "removed": True,
                    "org_id": org_id,
                    "user_id": target_user_id,
                    "removed_scope_ids": affected_scope_ids,
                    "unassigned_tasks": unassigned_tasks,
                    "revoked_token_ids": revoked_token_ids,
                },
                [ev],
                revoked_token_ids,
                affected_scope_ids,
            )

    def list_org_scopes(self, principal: Principal, org_id: str) -> list[dict[str, Any]]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            _, mem = self._require_org_member(uow, org_id, principal.user_id, allow_archived=True)
            scopes = uow.scopes.list_scopes_for_organization(org_id)
            out: list[dict[str, Any]] = []
            for s in scopes:
                members = uow.scopes.list_members(s.scope_id)
                joined = any(m.user_id == principal.user_id and m.status == MemberStatus.ACTIVE for m in members)
                if mem.role not in {"OWNER", "ADMIN"} and not joined:
                    continue
                out.append(
                    {
                        "scope": s,
                        "joined": joined,
                        "member_count": len(members),
                        "storage_bytes": uow.attachments.total_bytes_for_scope(s.scope_id),
                    }
                )
            return out

    def create_org_scope(
        self,
        principal: Principal,
        org_id: str,
        *,
        name: str,
        scope_id: str | None = None,
        accent_color: str = "#4F46E5",
        default_work_preset: WorkPreset = WorkPreset.STANDARD_9_18,
    ) -> Scope:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        if not name.strip():
            raise ValidationError(t("scope.name_required"))
        sid = (scope_id or self._id_gen.new_id("scope")).strip()
        if is_personal_scope(sid):
            raise ValidationError(t("scope.personal_prefix_denied"))
        now = self._clock.now()
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id)
            if uow.scopes.get_scope(sid) is not None:
                raise ValidationError(t("scope.already_exists", scope_id=sid))
            user = uow.users.get_by_id(principal.user_id)
            start_m, end_m = preset_bounds(default_work_preset, 9 * 60, 18 * 60)
            scope = Scope(
                scope_id=sid,
                name=name.strip()[:40],
                parent_scope_id=None,
                organization_id=org_id,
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
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.scope_created",
                target_type="scope",
                target_id=sid,
                summary=f"Created workspace {scope.name}",
            )
            uow.commit()
            return scope

    def explicit_join_org_scope(
        self,
        principal: Principal,
        org_id: str,
        scope_id: str,
    ) -> tuple[ScopeMember, list[DomainEvent]]:
        """Explicitly join a managed workspace as org OWNER/ADMIN with dual audit logging."""
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            _, org_mem = self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"})
            scope = uow.scopes.get_scope(scope_id)
            if scope is None or scope.organization_id != org_id:
                raise NotFoundError(t("scope.not_found_plain"))
            existing = uow.scopes.get_member(scope_id, principal.user_id)
            if existing is not None and existing.status == MemberStatus.ACTIVE:
                return existing, []
            if self._billing_provider is not None:
                inst = uow.admin.get_settings()
                ent = self._billing_provider.resolve_entitlement("organization", org_id, inst)
                members = uow.scopes.list_members(scope_id)
                if ent.max_team_members is not None and len(members) >= ent.max_team_members:
                    raise PlanLimitExceededError(
                        t("scope.member_limit", current=len(members), limit=ent.max_team_members),
                        meta={
                            "limit_kind": "max_team_members",
                            "owner_type": "organization",
                            "owner_id": org_id,
                            "current": len(members),
                            "limit": ent.max_team_members,
                        },
                    )
            user = uow.users.get_by_id(principal.user_id)
            member = ScopeMember(
                scope_id=scope_id,
                user_id=principal.user_id,
                display_name=user.display_name if user else principal.user_id,
                unique_aliases=[],
                status=MemberStatus.ACTIVE,
                role="ADMIN",
                username=user.username if user else None,
            )
            uow.scopes.save_member(member)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.scope_explicit_join",
                target_type="scope",
                target_id=scope_id,
                summary=f"Explicitly joined workspace {scope.name} as {org_mem.role}",
            )
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="member.added",
                scope_id=scope_id,
                actor_id=principal.user_id,
                target_user_ids=(principal.user_id,),
                payload={"scope_id": scope_id, "user_id": principal.user_id, "explicit_org_admin_join": True},
            )
            uow.commit()
            return member, [ev]

    def request_adopt_scope_with_events(
        self,
        principal: Principal,
        org_id: str,
        scope_id: str,
        *,
        transfer_existing_attachments: bool = False,
        reason: str = "",
    ) -> tuple[OrganizationScopeTransfer, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        if is_personal_scope(scope_id):
            raise ValidationError(t("org.personal_scope_forbidden"))
        now = self._clock.now()
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id)
            uow.scopes.lock_scope(scope_id)
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            if scope.organization_id is not None:
                raise ValidationError(t("org.scope_already_managed"))
            sm = uow.scopes.get_member(scope_id, principal.user_id)
            if sm is None or sm.status != MemberStatus.ACTIVE or sm.role != "OWNER":
                raise ForbiddenScopeError(t("org.scope_owner_required"))
            members = uow.scopes.list_members(scope_id)
            org_members = {m.user_id for m in uow.organizations.list_members(org_id) if m.status == "active"}
            non_org_members = [
                m.user_id for m in members if m.status == MemberStatus.ACTIVE and m.user_id not in org_members
            ]
            snapshot = {
                "scope_name": scope.name,
                "scope_version": scope.version,
                "member_count": len(members),
                "non_org_member_ids": non_org_members,
                "pending_invite_count": len(uow.scopes.list_invites_for_scope(scope_id, status="pending")),
                "bot_grant_count": len(uow.tokens.list_grants_for_scope(scope_id)),
                "external_link_count": len(uow.scopes.list_links(scope_id)),
                "attachment_bytes": uow.attachments.total_bytes_for_scope(scope_id),
                "transfer_existing_attachments": transfer_existing_attachments,
            }
            existing = uow.organizations.find_pending_transfer(scope_id, org_id)
            if existing is not None and existing.kind == "adopt" and existing.expires_at > now:
                return existing, []
            tx = OrganizationScopeTransfer(
                transfer_id=self._id_gen.new_id("otx"),
                scope_id=scope_id,
                org_id=org_id,
                kind="adopt",
                status="pending",
                from_org_id=None,
                to_org_id=org_id,
                transfer_existing_attachments=transfer_existing_attachments,
                attachment_policy="transfer_to_org" if transfer_existing_attachments else "keep_existing",
                requested_by=principal.user_id,
                reason=reason.strip()[:240],
                snapshot=snapshot,
                expires_at=now + timedelta(days=7),
                created_at=now,
                updated_at=now,
            )
            uow.organizations.save_transfer(tx)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.scope_adopt_requested",
                target_type="scope",
                target_id=scope_id,
                summary=f"Requested adoption of workspace {scope.name}",
                meta={"transfer_id": tx.transfer_id, "non_org_members": len(non_org_members)},
            )
            ev = self._emit_org_updated(
                uow,
                org_id=org_id,
                actor_id=principal.user_id,
                payload={"transfer_id": tx.transfer_id, "transfer_status": "pending"},
            )
            uow.commit()
            return tx, [ev]

    def request_adopt_scope(
        self,
        principal: Principal,
        org_id: str,
        scope_id: str,
        *,
        transfer_existing_attachments: bool = False,
        reason: str = "",
    ) -> OrganizationScopeTransfer:
        tx, _ = self.request_adopt_scope_with_events(
            principal,
            org_id,
            scope_id,
            transfer_existing_attachments=transfer_existing_attachments,
            reason=reason,
        )
        return tx

    def request_detach_scope_with_events(
        self,
        principal: Principal,
        org_id: str,
        scope_id: str,
        *,
        reason: str = "",
    ) -> tuple[OrganizationScopeTransfer, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            scope = uow.scopes.get_scope(scope_id)
            if scope is None or scope.organization_id != org_id:
                raise NotFoundError(t("scope.not_found_plain"))
            snapshot = {
                "scope_name": scope.name,
                "scope_version": scope.version,
                "attachment_bytes": uow.attachments.total_bytes_for_scope(scope_id),
                "attachment_policy": "keep_on_org",
            }
            tx = OrganizationScopeTransfer(
                transfer_id=self._id_gen.new_id("otx"),
                scope_id=scope_id,
                org_id=org_id,
                kind="detach",
                status="pending",
                from_org_id=org_id,
                to_org_id=None,
                transfer_existing_attachments=False,
                attachment_policy="keep_on_org",
                requested_by=principal.user_id,
                reason=reason.strip()[:240],
                snapshot=snapshot,
                expires_at=now + timedelta(days=7),
                created_at=now,
                updated_at=now,
            )
            uow.organizations.save_transfer(tx)
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action="org.scope_detach_requested",
                target_type="scope",
                target_id=scope_id,
                summary=f"Requested detach of workspace {scope.name}",
                meta={"transfer_id": tx.transfer_id},
            )
            ev = self._emit_org_updated(
                uow,
                org_id=org_id,
                actor_id=principal.user_id,
                payload={"transfer_id": tx.transfer_id, "transfer_status": "pending"},
            )
            uow.commit()
            return tx, [ev]

    def request_detach_scope(
        self,
        principal: Principal,
        org_id: str,
        scope_id: str,
        *,
        reason: str = "",
    ) -> OrganizationScopeTransfer:
        tx, _ = self.request_detach_scope_with_events(principal, org_id, scope_id, reason=reason)
        return tx

    def list_transfers(self, principal: Principal, org_id: str) -> list[OrganizationScopeTransfer]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            _, mem = self._require_org_member(uow, org_id, principal.user_id, allow_archived=True)
            rows = uow.organizations.list_transfers_for_org(org_id)
            if mem.role in {"OWNER", "ADMIN"}:
                return rows
            return [tx for tx in rows if tx.requested_by == principal.user_id]

    def approve_transfer(
        self,
        principal: Principal,
        org_id: str,
        transfer_id: str,
        *,
        current_password: str,
    ) -> tuple[OrganizationScopeTransfer, list[DomainEvent], list[str]]:
        """Approve and atomically apply adopt/detach with single-shot password confirmation."""
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        revoked_tokens: list[str] = []
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER"})
            self._verify_password_once(uow, principal.user_id, current_password)
            tx = uow.organizations.get_transfer(transfer_id)
            if tx is None or tx.org_id != org_id or tx.status != "pending":
                raise NotFoundError(t("org.transfer_not_found"))
            if tx.expires_at <= now:
                uow.organizations.transition_transfer_status(
                    transfer_id,
                    org_id=org_id,
                    to_status="expired",
                    updated_at=now,
                )
                uow.commit()
                raise ValidationError(t("org.transfer_expired"))

            uow.scopes.lock_scope(tx.scope_id)
            scope = uow.scopes.get_scope(tx.scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found_plain"))
            if is_personal_scope(scope.scope_id):
                raise ValidationError(t("org.personal_scope_forbidden"))

            expected_ver = tx.snapshot.get("scope_version")
            if expected_ver is None or int(expected_ver) != scope.version:
                raise VersionConflictError(t("org.transfer_stale"), code="TRANSFER_STALE")

            if tx.kind == "adopt":
                if scope.organization_id is not None:
                    raise ValidationError(t("org.scope_already_managed"))
                req_mem = uow.scopes.get_member(scope.scope_id, tx.requested_by)
                if req_mem is None or req_mem.status != MemberStatus.ACTIVE or req_mem.role != "OWNER":
                    raise VersionConflictError(t("org.transfer_stale"), code="TRANSFER_STALE")
                members = uow.scopes.list_members(scope.scope_id)
                org_members = {m.user_id for m in uow.organizations.list_members(org_id) if m.status == "active"}
                missing = [
                    m.user_id for m in members if m.status == MemberStatus.ACTIVE and m.user_id not in org_members
                ]
                if missing:
                    raise ValidationError(
                        t("org.adopt_missing_members", count=len(missing)),
                        meta={"non_org_member_ids": missing},
                    )
                if self._billing_provider is not None:
                    inst = uow.admin.get_settings()
                    ent = self._billing_provider.resolve_entitlement("organization", org_id, inst)
                    if ent.max_team_members is not None and len(members) > ent.max_team_members:
                        raise PlanLimitExceededError(
                            t("scope.member_limit", current=len(members), limit=ent.max_team_members),
                            meta={"limit_kind": "max_team_members", "limit": ent.max_team_members},
                        )

                if tx.transfer_existing_attachments:
                    attachments = uow.attachments.list_for_scope(scope.scope_id)
                    incoming_bytes = sum(
                        a.size_bytes
                        for a in attachments
                        if not (a.resource_owner_type == "organization" and a.resource_owner_id == org_id)
                    )
                    if self._billing_provider is not None and incoming_bytes > 0:
                        inst = uow.admin.get_settings()
                        ent = self._billing_provider.resolve_entitlement("organization", org_id, inst)
                        cur_bytes = uow.attachments.total_bytes_for_owner("organization", org_id)
                        if ent.max_storage_bytes is not None and cur_bytes + incoming_bytes > ent.max_storage_bytes:
                            raise PlanLimitExceededError(
                                t("attachment.limit_storage", limit_mb=max(1, round(ent.max_storage_bytes / 1048576))),
                                meta={
                                    "limit_kind": "max_storage_bytes",
                                    "owner_type": "organization",
                                    "owner_id": org_id,
                                },
                            )
                    # Deterministic lock across all distinct old owners and org owner
                    distinct_owners = {(a.resource_owner_type, a.resource_owner_id) for a in attachments}
                    for old_ot, old_oid in sorted(distinct_owners):
                        lock_resource_owner_pair(uow, (old_ot, old_oid), ("organization", org_id))
                    for att in attachments:
                        if att.resource_owner_type == "organization" and att.resource_owner_id == org_id:
                            continue
                        old_ot, old_oid = att.resource_owner_type, att.resource_owner_id
                        uow.attachments.update_owner(att.attachment_id, owner_type="organization", owner_id=org_id)
                        uow.attachments.append_transfer_audit(
                            AttachmentTransferAudit(
                                transfer_audit_id=self._id_gen.new_id("ata"),
                                attachment_id=att.attachment_id,
                                scope_id=scope.scope_id,
                                from_owner_type=old_ot,
                                from_owner_id=old_oid,
                                to_owner_type="organization",
                                to_owner_id=org_id,
                                actor_user_id=principal.user_id,
                                reason=f"org_adopt:{tx.transfer_id}",
                                created_at=now,
                            )
                        )

                uow.scopes.revoke_pending_invites_for_scope(
                    scope.scope_id, revoked_by=principal.user_id, revoked_at=now
                )
                revoked_tokens = uow.tokens.revoke_grants_for_scope(scope.scope_id, now)
                prev_scope_ver = scope.version
                scope.organization_id = org_id
                scope.version = prev_scope_ver + 1
                uow.scopes.save_scope(scope, expected_version=prev_scope_ver)
                action_name = "org.scope_adopted"
            else:
                if scope.organization_id != org_id:
                    raise ValidationError(t("org.scope_not_in_org"))
                uow.scopes.revoke_pending_invites_for_scope(
                    scope.scope_id, revoked_by=principal.user_id, revoked_at=now
                )
                revoked_tokens = uow.tokens.revoke_grants_for_scope(scope.scope_id, now)
                prev_scope_ver = scope.version
                scope.organization_id = None
                scope.version = prev_scope_ver + 1
                uow.scopes.save_scope(scope, expected_version=prev_scope_ver)
                action_name = "org.scope_detached"

            if not uow.organizations.transition_transfer_status(
                transfer_id,
                org_id=org_id,
                to_status="approved",
                approved_by=principal.user_id,
                effective_at=now,
                updated_at=now,
            ):
                raise NotFoundError(t("org.transfer_not_found"))
            uow.organizations.cancel_other_pending_transfers_for_scope(
                scope.scope_id,
                exclude_transfer_id=transfer_id,
                updated_at=now,
            )
            tx.status = "approved"
            tx.approved_by = principal.user_id
            tx.effective_at = now
            tx.updated_at = now
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action=action_name,
                target_type="scope",
                target_id=scope.scope_id,
                summary=f"{tx.kind} workspace {scope.name}",
                meta={
                    "transfer_id": tx.transfer_id,
                    "from_org_id": tx.from_org_id,
                    "to_org_id": tx.to_org_id,
                    "revoked_bot_tokens": len(revoked_tokens),
                },
            )
            members = uow.scopes.list_members(scope.scope_id)
            ev = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="scope.updated",
                scope_id=scope.scope_id,
                actor_id=principal.user_id,
                target_user_ids=tuple(sorted({m.user_id for m in members if m.status == MemberStatus.ACTIVE})),
                payload={
                    "scope_id": scope.scope_id,
                    "organization_id": scope.organization_id,
                    "version": scope.version,
                },
            )
            uow.commit()
            return tx, [ev], revoked_tokens

    def reject_or_cancel_transfer_with_events(
        self,
        principal: Principal,
        org_id: str,
        transfer_id: str,
        *,
        mode: Literal["reject", "cancel"],
    ) -> tuple[OrganizationScopeTransfer, list[DomainEvent]]:
        ensure_human_or_pat(principal, allow_pat=False)
        assert principal.user_id is not None
        now = self._clock.now()
        with self._uow() as uow:
            uow.organizations.lock_organization(org_id)
            _, mem = self._require_org_member(uow, org_id, principal.user_id)
            tx = uow.organizations.get_transfer(transfer_id)
            if tx is None or tx.org_id != org_id or tx.status != "pending":
                raise NotFoundError(t("org.transfer_not_found"))
            if mode == "cancel":
                if tx.requested_by != principal.user_id and mem.role != "OWNER":
                    raise ForbiddenScopeError(t("org.owner_required"))
                next_status: Literal["cancelled", "rejected"] = "cancelled"
            else:
                if mem.role != "OWNER":
                    raise ForbiddenScopeError(t("org.owner_required"))
                next_status = "rejected"
            if not uow.organizations.transition_transfer_status(
                transfer_id,
                org_id=org_id,
                to_status=next_status,
                updated_at=now,
            ):
                raise NotFoundError(t("org.transfer_not_found"))
            tx.status = next_status
            tx.updated_at = now
            self._record_audit(
                uow,
                org_id=org_id,
                actor_user_id=principal.user_id,
                action=f"org.scope_transfer_{tx.status}",
                target_type="scope",
                target_id=tx.scope_id,
                summary=f"{tx.status} transfer {tx.transfer_id}",
            )
            ev = self._emit_org_updated(
                uow,
                org_id=org_id,
                actor_id=principal.user_id,
                extra_targets=(tx.requested_by,),
                payload={"transfer_id": tx.transfer_id, "transfer_status": tx.status},
            )
            uow.commit()
            return tx, [ev]

    def reject_or_cancel_transfer(
        self,
        principal: Principal,
        org_id: str,
        transfer_id: str,
        *,
        mode: Literal["reject", "cancel"],
    ) -> OrganizationScopeTransfer:
        tx, _ = self.reject_or_cancel_transfer_with_events(
            principal, org_id, transfer_id, mode=mode
        )
        return tx

    def get_org_usage(self, principal: Principal, org_id: str) -> dict[str, Any]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        now = self._clock.now()
        usage_date = now.strftime("%Y-%m-%d")
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"}, allow_archived=True)
            inst = uow.admin.get_settings()
            ent = (
                self._billing_provider.resolve_entitlement("organization", org_id, inst)
                if self._billing_provider is not None
                else None
            )
            used_storage = uow.attachments.total_bytes_for_owner("organization", org_id)
            used_ai = uow.admin.get_daily_ai_usage("organization", org_id, usage_date)
            seats = uow.organizations.count_occupied_seats(org_id)
            max_ws_members = uow.scopes.max_member_count_for_organization(org_id)
            scopes_count = len(uow.scopes.list_scopes_for_organization(org_id))
            owner_type: SubjectType = "organization"
            return {
                "owner_type": owner_type,
                "owner_id": org_id,
                "plan_id": ent.plan_id if ent else None,
                "plan_name": ent.plan_name if ent else None,
                "occupied_seats": seats,
                "max_org_seats": ent.max_org_seats if ent else None,
                "workspace_count": scopes_count,
                "max_workspace_members": max_ws_members,
                "max_team_members": ent.max_team_members if ent else None,
                "used_storage_bytes": used_storage,
                "max_storage_bytes": ent.max_storage_bytes if ent else None,
                "max_attachment_bytes": ent.max_attachment_bytes if ent else None,
                "used_ai_today": used_ai,
                "daily_ai_limit": ent.daily_limit if ent else None,
                "remaining_ai_today": (
                    max(0, ent.daily_limit - used_ai) if (ent and ent.daily_limit is not None) else None
                ),
            }

    def list_audit_logs(
        self,
        principal: Principal,
        org_id: str,
        *,
        action: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[OrganizationAuditLog], int]:
        ensure_human_or_pat(principal, allow_pat=True)
        assert principal.user_id is not None
        with self._uow() as uow:
            self._require_org_member(uow, org_id, principal.user_id, roles={"OWNER", "ADMIN"}, allow_archived=True)
            return uow.organizations.list_audit_logs(org_id, action=action, limit=limit, offset=offset)
