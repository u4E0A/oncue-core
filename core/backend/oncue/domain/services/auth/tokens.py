"""Session enumeration/revocation, PAT/Bot tokens, explicit scope grants, and Bot audit."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import (
    ApiToken,
    BotAuditLog,
    BotGrantStatus,
    BotKind,
    BotScopeGrant,
    DomainEvent,
    MemberStatus,
    Principal,
    SubjectType,
)
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.privacy import is_personal_scope
from oncue.domain.services.auth.credentials import ALL_USER_PERMISSIONS, revoke_user_sessions_in_uow
from oncue.domain.services.common import emit_domain_event, generate_raw_token, hash_token_sha256
from oncue.domain.services.types import SessionSummaryDict


class AuthTokensMixin:
    """Session, API token, and Bot grant management methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator

    def list_sessions(
        self,
        user_id: str,
        *,
        current_session_id: str | None = None,
    ) -> list[SessionSummaryDict]:
        now = self._clock.now()
        with self._uow_factory() as uow:
            rows = uow.users.list_sessions(user_id, now)
            return [
                {
                    "session_id": s.session_id,
                    "created_at": s.created_at.isoformat(),
                    "expires_at": s.expires_at.isoformat(),
                    "is_current": current_session_id is not None and s.session_id == current_session_id,
                }
                for s in rows
            ]

    def revoke_session(self, user_id: str, session_id: str) -> None:
        with self._uow_factory() as uow:
            ok = uow.users.delete_session_by_id(session_id, user_id)
            if not ok:
                raise NotFoundError(t("auth.session_not_found"))
            uow.commit()

    def logout_all(self, user_id: str, *, keep_session_id: str | None = None) -> int:
        with self._uow_factory() as uow:
            count = revoke_user_sessions_in_uow(uow, user_id, keep_session_id=keep_session_id)
            uow.commit()
            return count

    @staticmethod
    def _can_manage_org_bots(uow: UnitOfWork, org_id: str, user_id: str) -> bool:
        org = uow.organizations.get(org_id)
        if org is None or org.status != "active":
            return False
        mem = uow.organizations.get_member(org_id, user_id)
        return mem is not None and mem.status == "active" and mem.role in {"OWNER", "ADMIN"}

    @staticmethod
    def _can_manage_scope_bots(uow: UnitOfWork, scope_id: str, user_id: str) -> bool:
        if is_personal_scope(scope_id):
            return scope_id == f"personal/{user_id}"
        mem = uow.scopes.get_member(scope_id, user_id)
        return mem is not None and mem.status == MemberStatus.ACTIVE and mem.role in {"OWNER", "ADMIN"}

    @staticmethod
    def _collect_bot_grant_event_targets(
        uow: UnitOfWork,
        tok: ApiToken,
        scope_id: str,
        actor_user_id: str,
    ) -> tuple[str, ...]:
        targets: set[str] = {uid for uid in (tok.user_id, actor_user_id) if uid}
        if not is_personal_scope(scope_id):
            for mem in uow.scopes.list_members(scope_id):
                if mem.status == MemberStatus.ACTIVE and mem.role in {"OWNER", "ADMIN"}:
                    targets.add(mem.user_id)
        if tok.organization_id:
            for om in uow.organizations.list_members(tok.organization_id):
                if om.status == "active" and om.role in {"OWNER", "ADMIN"}:
                    targets.add(om.user_id)
        return tuple(sorted(targets))

    def _emit_bot_grant_event(
        self,
        uow: UnitOfWork,
        *,
        tok: ApiToken,
        grant: BotScopeGrant,
        actor_user_id: str,
        action: str,
    ) -> DomainEvent:
        return emit_domain_event(
            uow,
            self._id_gen,
            self._clock,
            event_type="bot.grant_updated",
            scope_id=None,
            actor_id=actor_user_id,
            target_user_ids=self._collect_bot_grant_event_targets(
                uow, tok, grant.scope_id, actor_user_id
            ),
            payload={
                "token_id": tok.token_id,
                "grant_id": grant.grant_id,
                "scope_id": grant.scope_id,
                "status": grant.status,
                "bot_kind": tok.bot_kind,
                "org_id": tok.organization_id,
                "action": action,
            },
        )

    def create_api_token_with_events(
        self,
        principal: Principal,
        *,
        token_type: Literal["pat", "bot"],
        name: str,
        permissions: set[str],
        allowed_scope_ids: set[str] | None = None,
        expires_days: int | None = None,
        bot_kind: BotKind | None = None,
        organization_id: str | None = None,
        allow_direct_write: bool = False,
    ) -> tuple[ApiToken, str, list[BotScopeGrant], list[DomainEvent]]:
        if principal.principal_type != "user" or principal.user_id is None:
            raise UnauthorizedError(t("auth.token_create_real_user"))

        invalid_perms = permissions - ALL_USER_PERMISSIONS
        if invalid_perms:
            raise ValidationError(t("auth.token_invalid_perms", perms=sorted(invalid_perms)))

        now = self._clock.now()
        exp_at = now + timedelta(days=expires_days) if expires_days else None

        effective_bot_kind: BotKind | None = None
        clean_org_id: str | None = None
        if token_type == "pat" and allowed_scope_ids is not None and len(allowed_scope_ids) == 0:
            raise ValidationError(t("auth.bot_token_scope_required"))

        if token_type == "bot":
            effective_bot_kind = bot_kind or "workspace"
            if effective_bot_kind not in {"personal", "workspace", "organization"}:
                raise ValidationError(t("auth.bot_invalid_kind"))
            if effective_bot_kind == "organization":
                clean_org_id = (organization_id or "").strip() or None
                if not clean_org_id:
                    raise ValidationError(t("auth.bot_org_required"))
            elif organization_id:
                raise ValidationError(t("auth.bot_org_unexpected"))

            if effective_bot_kind in {"workspace", "organization"} and allowed_scope_ids:
                for sid in allowed_scope_ids:
                    if is_personal_scope(sid):
                        raise ValidationError(t("auth.bot_token_no_personal"))
            if effective_bot_kind == "workspace" and not allowed_scope_ids:
                raise ValidationError(t("auth.bot_token_scope_required"))
            if allow_direct_write and effective_bot_kind != "personal":
                raise ValidationError(t("auth.bot_direct_write_personal_only"))

        raw_token = generate_raw_token("oc_pat_" if token_type == "pat" else "oc_bot_")
        tok = ApiToken(
            token_id=self._id_gen.new_id("tok"),
            token_type=token_type,
            user_id=principal.user_id,
            name=name.strip() or f"{token_type}-token",
            token_prefix=raw_token[:12],
            token_hash=hash_token_sha256(raw_token),
            permissions=frozenset(permissions),
            allowed_scope_ids=frozenset(allowed_scope_ids) if allowed_scope_ids else None,
            created_at=now,
            expires_at=exp_at,
            bot_kind=effective_bot_kind,
            organization_id=clean_org_id,
            responsible_user_id=principal.user_id,
            allow_direct_write=bool(allow_direct_write and effective_bot_kind == "personal"),
            grant_version=1,
        )

        created_grants: list[BotScopeGrant] = []
        with self._uow_factory() as uow:
            if (
                effective_bot_kind == "organization"
                and clean_org_id
                and not self._can_manage_org_bots(uow, clean_org_id, principal.user_id)
            ):
                raise ForbiddenScopeError(t("org.admin_required"))

            if token_type == "pat" and allowed_scope_ids is not None:
                for sid in sorted(allowed_scope_ids):
                    if sid == f"personal/{principal.user_id}":
                        continue
                    if is_personal_scope(sid):
                        raise ForbiddenScopeError(t("privacy.personal_owner_only"))
                    mem = uow.scopes.get_member(sid, principal.user_id)
                    if mem is None or mem.status != MemberStatus.ACTIVE:
                        raise ForbiddenScopeError(t("privacy.scope_denied"), meta={"scope_id": sid})

            # Validate initial requested scopes and derive default-deny / explicit grants
            uow.tokens.create(tok)

            if token_type == "bot" and effective_bot_kind is not None:
                req_scopes = sorted(allowed_scope_ids or ())
                # Personal Bot defaults to explicit grant on owner's personal space when no scopes specified.
                if effective_bot_kind == "personal" and not req_scopes:
                    req_scopes = [f"personal/{principal.user_id}"]
                    tok.allowed_scope_ids = frozenset(req_scopes)

                for sid in req_scopes:
                    scope = uow.scopes.get_scope(sid)
                    if scope is None:
                        raise NotFoundError(t("scope.not_found", scope_id=sid))
                    if is_personal_scope(sid):
                        if effective_bot_kind != "personal" or sid != f"personal/{principal.user_id}":
                            raise ValidationError(t("auth.bot_token_no_personal"))
                        g_status: BotGrantStatus = "active"
                        owner_type: SubjectType = "user"
                        owner_id = principal.user_id
                        approved_by: str | None = principal.user_id
                    elif effective_bot_kind == "organization":
                        if scope.organization_id != clean_org_id:
                            raise ForbiddenScopeError(t("auth.bot_scope_org_mismatch"))
                        # Org Bot grants need workspace admin approval unless caller manages that scope.
                        can_approve = self._can_manage_scope_bots(uow, sid, principal.user_id)
                        g_status = "active" if can_approve else "pending"
                        owner_type = "organization"
                        owner_id = str(clean_org_id)
                        approved_by = principal.user_id if can_approve else None
                    elif effective_bot_kind == "workspace":
                        if not self._can_manage_scope_bots(uow, sid, principal.user_id):
                            raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))
                        g_status = "active"
                        if scope.organization_id:
                            owner_type = "organization"
                            owner_id = scope.organization_id
                        else:
                            owner_type = "user"
                            owner_id = principal.user_id
                        approved_by = principal.user_id
                    else:
                        # Personal Bot accessing a team scope requires workspace approval & org policy compliance.
                        mem = uow.scopes.get_member(sid, principal.user_id)
                        if mem is None or mem.status != MemberStatus.ACTIVE:
                            raise ForbiddenScopeError(t("privacy.scope_denied"))
                        can_approve = mem.role in {"OWNER", "ADMIN"}
                        g_status = "active" if can_approve else "pending"
                        if scope.organization_id:
                            owner_type = "organization"
                            owner_id = scope.organization_id
                        else:
                            owner_type = "user"
                            owner_id = principal.user_id
                        approved_by = principal.user_id if can_approve else None

                    grant = BotScopeGrant(
                        grant_id=self._id_gen.new_id("bgt"),
                        token_id=tok.token_id,
                        scope_id=sid,
                        status=g_status,
                        permissions=frozenset(permissions),
                        resource_owner_type=owner_type,
                        resource_owner_id=owner_id,
                        granted_by=principal.user_id,
                        approved_by=approved_by,
                        expires_at=exp_at,
                        grant_version=1,
                        created_at=now,
                        updated_at=now,
                    )
                    uow.tokens.save_grant(grant)
                    created_grants.append(grant)

                uow.tokens.append_bot_audit(
                    BotAuditLog(
                        log_id=self._id_gen.new_id("baud"),
                        token_id=tok.token_id,
                        bot_kind=effective_bot_kind,
                        org_id=clean_org_id,
                        scope_id=req_scopes[0] if len(req_scopes) == 1 else None,
                        actor_user_id=principal.user_id,
                        action="bot.created",
                        target_id=tok.token_id,
                        grant_version=1,
                        decision="allowed",
                        summary=f"Created {effective_bot_kind} bot token",
                        meta={"scope_count": len(created_grants)},
                        created_at=now,
                    )
                )
                events: list[DomainEvent] = [
                    self._emit_bot_grant_event(
                        uow,
                        tok=tok,
                        grant=g,
                        actor_user_id=principal.user_id,
                        action="created",
                    )
                    for g in created_grants
                ]
            else:
                events = []

            uow.commit()
        return tok, raw_token, created_grants, events

    def create_api_token(
        self,
        principal: Principal,
        *,
        token_type: Literal["pat", "bot"],
        name: str,
        permissions: set[str],
        allowed_scope_ids: set[str] | None = None,
        expires_days: int | None = None,
        bot_kind: BotKind | None = None,
        organization_id: str | None = None,
        allow_direct_write: bool = False,
    ) -> tuple[ApiToken, str, list[BotScopeGrant]]:
        tok, raw_token, grants, _ = self.create_api_token_with_events(
            principal,
            token_type=token_type,
            name=name,
            permissions=permissions,
            allowed_scope_ids=allowed_scope_ids,
            expires_days=expires_days,
            bot_kind=bot_kind,
            organization_id=organization_id,
            allow_direct_write=allow_direct_write,
        )
        return tok, raw_token, grants

    def list_scope_bot_grants(
        self,
        principal: Principal,
        scope_id: str,
    ) -> list[tuple[BotScopeGrant, ApiToken]]:
        if principal.principal_type != "user" or not principal.user_id:
            raise ForbiddenScopeError(t("auth.tokens_create_user_only"))
        with self._uow_factory() as uow:
            if uow.scopes.get_scope(scope_id) is None:
                raise NotFoundError(t("scope.not_found", scope_id=scope_id))
            if not self._can_manage_scope_bots(uow, scope_id, principal.user_id):
                raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))
            grants = uow.tokens.list_grants_for_scope(scope_id)
            out: list[tuple[BotScopeGrant, ApiToken]] = []
            for g in grants:
                tok = uow.tokens.get_by_id(g.token_id)
                if tok is not None and tok.token_type == "bot":
                    out.append((g, tok))
            return out

    def can_view_token_audits(self, user_id: str, token_id: str) -> bool:
        with self._uow_factory() as uow:
            tok = uow.tokens.get_by_id(token_id)
            if tok is None:
                return False
            if tok.user_id == user_id:
                return True
            return bool(tok.organization_id and self._can_manage_org_bots(uow, tok.organization_id, user_id))

    def list_tokens_with_grants(
        self,
        user_id: str,
        *,
        organization_id: str | None = None,
    ) -> list[tuple[ApiToken, list[BotScopeGrant]]]:
        with self._uow_factory() as uow:
            if organization_id:
                if not self._can_manage_org_bots(uow, organization_id, user_id):
                    raise ForbiddenScopeError(t("org.admin_required"))
                toks = uow.tokens.list_for_organization(organization_id)
            else:
                toks = uow.tokens.list_for_user(user_id)
            return [(tok, uow.tokens.list_grants_for_token(tok.token_id)) for tok in toks]

    def list_tokens(self, user_id: str) -> list[ApiToken]:
        with self._uow_factory() as uow:
            return uow.tokens.list_for_user(user_id)

    def revoke_token_with_events(self, token_id: str, actor_user_id: str) -> tuple[ApiToken, list[DomainEvent]]:
        now = self._clock.now()
        events: list[DomainEvent] = []
        with self._uow_factory() as uow:
            tok = uow.tokens.get_by_id(token_id)
            if tok is None or tok.revoked_at is not None:
                raise NotFoundError(t("auth.token_not_found"))
            authorized = tok.user_id == actor_user_id
            if not authorized and tok.organization_id:
                authorized = self._can_manage_org_bots(uow, tok.organization_id, actor_user_id)
            if not authorized:
                raise ForbiddenScopeError(t("auth.token_not_found"))
            uow.tokens.revoke_by_id(token_id, now)
            if tok.token_type == "bot" and tok.bot_kind:
                grants = uow.tokens.list_grants_for_token(tok.token_id)
                uow.tokens.append_bot_audit(
                    BotAuditLog(
                        log_id=self._id_gen.new_id("baud"),
                        token_id=tok.token_id,
                        bot_kind=tok.bot_kind,
                        org_id=tok.organization_id,
                        scope_id=None,
                        actor_user_id=actor_user_id,
                        action="bot.revoked",
                        target_id=tok.token_id,
                        grant_version=tok.grant_version + 1,
                        decision="allowed",
                        summary="Revoked bot token",
                        created_at=now,
                    )
                )
                for g in grants:
                    events.append(
                        self._emit_bot_grant_event(
                            uow,
                            tok=tok,
                            grant=g,
                            actor_user_id=actor_user_id,
                            action="token_revoked",
                        )
                    )
            uow.commit()
            tok.revoked_at = now
            return tok, events

    def revoke_token(self, token_id: str, actor_user_id: str) -> ApiToken:
        tok, _ = self.revoke_token_with_events(token_id, actor_user_id)
        return tok

    def upsert_bot_grant_with_events(
        self,
        principal: Principal,
        token_id: str,
        *,
        scope_id: str,
        permissions: set[str],
        expires_days: int | None = None,
    ) -> tuple[BotScopeGrant, list[DomainEvent]]:
        if principal.principal_type != "user" or not principal.user_id:
            raise ForbiddenScopeError(t("auth.tokens_create_user_only"))
        invalid_perms = permissions - ALL_USER_PERMISSIONS
        if invalid_perms:
            raise ValidationError(t("auth.token_invalid_perms", perms=sorted(invalid_perms)))
        now = self._clock.now()
        exp_at = now + timedelta(days=expires_days) if expires_days else None
        with self._uow_factory() as uow:
            tok = uow.tokens.get_by_id(token_id)
            if tok is None or tok.token_type != "bot" or tok.revoked_at is not None or not tok.bot_kind:
                raise NotFoundError(t("auth.token_not_found"))
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError(t("scope.not_found", scope_id=scope_id))
            if scope.organization_id:
                org = uow.organizations.get(scope.organization_id)
                if org is None or org.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            if is_personal_scope(scope_id):
                if (
                    tok.bot_kind != "personal"
                    or scope_id != f"personal/{tok.user_id}"
                    or principal.user_id != tok.user_id
                ):
                    raise ValidationError(t("auth.bot_token_no_personal"))
                status: BotGrantStatus = "active"
                owner_type: SubjectType = "user"
                owner_id = tok.user_id
                approved_by: str | None = principal.user_id
            elif tok.bot_kind == "organization":
                if not tok.organization_id or scope.organization_id != tok.organization_id:
                    raise ForbiddenScopeError(t("auth.bot_scope_org_mismatch"))
                org = uow.organizations.get(tok.organization_id)
                if org is None or org.status != "active":
                    raise ForbiddenScopeError(t("org.archived_readonly"))
                is_org_admin = self._can_manage_org_bots(uow, tok.organization_id, principal.user_id)
                is_scope_admin = self._can_manage_scope_bots(uow, scope_id, principal.user_id)
                if not is_org_admin and not is_scope_admin:
                    raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))
                status = "active" if is_scope_admin else "pending"
                owner_type = "organization"
                owner_id = tok.organization_id
                approved_by = principal.user_id if is_scope_admin else None
            elif tok.bot_kind == "personal":
                if principal.user_id != tok.user_id:
                    raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))
                mem = uow.scopes.get_member(scope_id, tok.user_id)
                if mem is None or mem.status != MemberStatus.ACTIVE:
                    raise ForbiddenScopeError(t("privacy.scope_denied"))
                is_scope_admin = mem.role in {"OWNER", "ADMIN"}
                status = "active" if is_scope_admin else "pending"
                if scope.organization_id:
                    owner_type = "organization"
                    owner_id = scope.organization_id
                else:
                    owner_type = "user"
                    owner_id = tok.user_id
                approved_by = principal.user_id if is_scope_admin else None
            else:
                if not self._can_manage_scope_bots(uow, scope_id, principal.user_id):
                    raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))
                status = "active"
                if scope.organization_id:
                    owner_type = "organization"
                    owner_id = scope.organization_id
                else:
                    owner_type = "user"
                    owner_id = tok.user_id or principal.user_id
                approved_by = principal.user_id

            existing = uow.tokens.get_grant_by_token_scope(token_id, scope_id)
            next_ver = (existing.grant_version + 1) if existing else 1
            grant = BotScopeGrant(
                grant_id=existing.grant_id if existing else self._id_gen.new_id("bgt"),
                token_id=token_id,
                scope_id=scope_id,
                status=status,
                permissions=frozenset(permissions) & tok.permissions,
                resource_owner_type=owner_type,
                resource_owner_id=owner_id,
                granted_by=principal.user_id,
                approved_by=approved_by,
                expires_at=exp_at,
                grant_version=next_ver,
                created_at=existing.created_at if existing else now,
                updated_at=now,
                revoked_at=None,
            )
            uow.tokens.save_grant(grant)
            if tok.allowed_scope_ids is not None and scope_id not in tok.allowed_scope_ids:
                uow.tokens.update_allowed_scopes(token_id, tok.allowed_scope_ids | {scope_id})
            uow.tokens.bump_grant_version(token_id)
            uow.tokens.append_bot_audit(
                BotAuditLog(
                    log_id=self._id_gen.new_id("baud"),
                    token_id=token_id,
                    bot_kind=tok.bot_kind,
                    org_id=tok.organization_id or scope.organization_id,
                    scope_id=scope_id,
                    actor_user_id=principal.user_id,
                    action="bot.grant_saved",
                    target_id=grant.grant_id,
                    grant_version=next_ver,
                    decision="allowed",
                    summary=f"Set grant status={status}",
                    created_at=now,
                )
            )
            ev = self._emit_bot_grant_event(
                uow, tok=tok, grant=grant, actor_user_id=principal.user_id, action="upserted"
            )
            uow.commit()
            return grant, [ev]

    def upsert_bot_grant(
        self,
        principal: Principal,
        token_id: str,
        *,
        scope_id: str,
        permissions: set[str],
        expires_days: int | None = None,
    ) -> BotScopeGrant:
        grant, _ = self.upsert_bot_grant_with_events(
            principal,
            token_id,
            scope_id=scope_id,
            permissions=permissions,
            expires_days=expires_days,
        )
        return grant

    def update_bot_grant_with_events(
        self,
        principal: Principal,
        token_id: str,
        grant_id: str,
        *,
        status: BotGrantStatus | None = None,
        permissions: set[str] | None = None,
    ) -> tuple[BotScopeGrant, list[DomainEvent]]:
        if principal.principal_type != "user" or not principal.user_id:
            raise ForbiddenScopeError(t("auth.tokens_create_user_only"))
        now = self._clock.now()
        with self._uow_factory() as uow:
            tok = uow.tokens.get_by_id(token_id)
            grant = uow.tokens.get_grant(grant_id)
            if (
                tok is None
                or tok.token_type != "bot"
                or tok.revoked_at is not None
                or grant is None
                or grant.token_id != token_id
                or not tok.bot_kind
            ):
                raise NotFoundError(t("auth.bot_grant_not_found"))
            scope = uow.scopes.get_scope(grant.scope_id)
            is_owner = tok.user_id == principal.user_id
            is_scope_admin = self._can_manage_scope_bots(uow, grant.scope_id, principal.user_id)
            is_org_admin = bool(
                tok.organization_id and self._can_manage_org_bots(uow, tok.organization_id, principal.user_id)
            )
            if not (is_owner or is_scope_admin or is_org_admin):
                raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))

            next_status: BotGrantStatus = status or grant.status
            if grant.status == "revoked" and next_status != "revoked":
                raise ValidationError(t("auth.bot_grant_not_found"))

            next_perms = grant.permissions
            if permissions is not None:
                invalid_perms = permissions - ALL_USER_PERMISSIONS
                if invalid_perms:
                    raise ValidationError(t("auth.token_invalid_perms", perms=sorted(invalid_perms)))
                next_perms = frozenset(permissions) & tok.permissions

            expanding_perms = permissions is not None and not (next_perms <= grant.permissions)
            if (status == "active" or (next_status == "active" and expanding_perms)) and not is_scope_admin:
                raise ForbiddenScopeError(t("auth.bot_scope_admin_required"))

            if next_status == "active":
                if scope is None:
                    raise NotFoundError(t("scope.not_found", scope_id=grant.scope_id))
                if tok.bot_kind == "organization":
                    if not tok.organization_id or scope.organization_id != tok.organization_id:
                        raise ForbiddenScopeError(t("auth.bot_scope_org_mismatch"))
                    org = uow.organizations.get(tok.organization_id)
                    if org is None or org.status != "active":
                        raise ForbiddenScopeError(t("org.archived_readonly"))
                elif tok.bot_kind == "personal" and not is_personal_scope(grant.scope_id) and tok.user_id:
                    mem = uow.scopes.get_member(grant.scope_id, tok.user_id)
                    if mem is None or mem.status != MemberStatus.ACTIVE:
                        raise ForbiddenScopeError(t("privacy.scope_denied"))

            updated = BotScopeGrant(
                grant_id=grant.grant_id,
                token_id=grant.token_id,
                scope_id=grant.scope_id,
                status=next_status,
                permissions=next_perms,
                resource_owner_type=grant.resource_owner_type,
                resource_owner_id=grant.resource_owner_id,
                granted_by=grant.granted_by,
                approved_by=principal.user_id if next_status == "active" else grant.approved_by,
                expires_at=grant.expires_at,
                grant_version=grant.grant_version + 1,
                created_at=grant.created_at,
                updated_at=now,
                revoked_at=now if next_status == "revoked" else None,
            )
            uow.tokens.save_grant(updated)
            uow.tokens.bump_grant_version(token_id)
            uow.tokens.append_bot_audit(
                BotAuditLog(
                    log_id=self._id_gen.new_id("baud"),
                    token_id=token_id,
                    bot_kind=tok.bot_kind,
                    org_id=tok.organization_id or (scope.organization_id if scope else None),
                    scope_id=grant.scope_id,
                    actor_user_id=principal.user_id,
                    action=f"bot.grant_{next_status}",
                    target_id=grant.grant_id,
                    grant_version=updated.grant_version,
                    decision="allowed",
                    summary=f"Updated grant to {next_status}",
                    created_at=now,
                )
            )
            ev = self._emit_bot_grant_event(
                uow, tok=tok, grant=updated, actor_user_id=principal.user_id, action=next_status
            )
            uow.commit()
            return updated, [ev]

    def update_bot_grant(
        self,
        principal: Principal,
        token_id: str,
        grant_id: str,
        *,
        status: BotGrantStatus | None = None,
        permissions: set[str] | None = None,
    ) -> BotScopeGrant:
        grant, _ = self.update_bot_grant_with_events(
            principal, token_id, grant_id, status=status, permissions=permissions
        )
        return grant

    def list_bot_audits(
        self,
        *,
        token_id: str | None = None,
        org_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 50,
    ) -> list[BotAuditLog]:
        with self._uow_factory() as uow:
            return uow.tokens.list_bot_audits(
                token_id=token_id,
                org_id=org_id,
                scope_id=scope_id,
                limit=limit,
            )

    def record_bot_audit(
        self,
        principal: Principal,
        *,
        action: str,
        decision: Literal["allowed", "denied"],
        scope_id: str | None = None,
        target_id: str | None = None,
        summary: str = "",
    ) -> None:
        if principal.principal_type != "bot" or not principal.token_id or not principal.bot_kind:
            return
        with self._uow_factory() as uow:
            uow.tokens.append_bot_audit(
                BotAuditLog(
                    log_id=self._id_gen.new_id("baud"),
                    token_id=principal.token_id,
                    bot_kind=principal.bot_kind,
                    org_id=principal.organization_id,
                    scope_id=scope_id,
                    actor_user_id=principal.user_id,
                    action=action,
                    target_id=target_id,
                    grant_version=principal.grant_version,
                    decision=decision,
                    summary=summary[:240],
                    created_at=self._clock.now(),
                )
            )
            uow.commit()
