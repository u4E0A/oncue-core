"""Credential validation, registration, login, session issuance, and profile flows."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from oncue.domain.errors import ForbiddenScopeError, NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.i18n import SUPPORTED_LOCALES, get_request_locale, normalize_locale, t
from oncue.domain.models import (
    ApiToken,
    BotScopeGrant,
    InstanceSettings,
    MemberStatus,
    Principal,
    Scope,
    ScopeMember,
    SearchVisibility,
    User,
    UserPreferences,
)
from oncue.domain.ports import (
    Clock,
    EmailSender,
    IdGenerator,
    PasswordHasher,
    UnitOfWork,
    UoWFactory,
)
from oncue.domain.rules.privacy import ensure_not_non_personal_bot, ensure_permission, is_personal_scope
from oncue.domain.services.auth.email_flows import (
    prepare_verification_record,
    send_post_register_verification,
)
from oncue.domain.services.common import (
    EMAIL_RE,
    MIN_PASSWORD_LENGTH,
    generate_raw_token,
    hash_token_sha256,
    normalize_handle,
    require_scope_access,
    validate_timezone,
)

ALL_USER_PERMISSIONS: frozenset[str] = frozenset(
    {
        "schedule:read",
        "tasks:read",
        "tasks:write",
        "tasks:act",
        "facts:read",
        "facts:write",
        "radar:read",
        "ingest:run",
        "rebalance:act",
        "scopes:admin",
        "webhooks:manage",
        "bridges:manage",
    }
)

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{2,32}$")


@dataclass(slots=True)
class RegisterOutcome:
    user: User
    session_token: str | None
    verification_required: bool
    verification_delivery: Literal["none", "smtp", "manual_required"] = "none"
    message: str | None = None


def _check_sse_scope_read_in_uow(uow: UnitOfWork, principal: Principal, scope_id: str) -> None:
    """Fast-path read access verification for SSE delivery, querying links only for non-member reads."""
    if principal.principal_type == "bridge":
        raise ForbiddenScopeError(t("privacy.bridge_endpoint_denied"))
    if is_personal_scope(scope_id):
        if principal.principal_type == "bot":
            if principal.bot_kind != "personal" or principal.user_id != scope_id.split("/", 1)[1]:
                raise ForbiddenScopeError(t("privacy.bot_personal_denied"), code="BOT_PERSONAL_DENIED")
            return
        if principal.user_id != scope_id.split("/", 1)[1]:
            raise ForbiddenScopeError(t("privacy.personal_owner_only"))
        return
    if principal.principal_type == "bot":
        if principal.allowed_scope_ids is None or scope_id not in principal.allowed_scope_ids:
            raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
        scope = uow.scopes.get_scope(scope_id)
        if scope is None:
            raise NotFoundError(t("scope.not_found_plain"))
        if principal.bot_kind == "personal":
            mem = uow.scopes.get_member(scope_id, principal.user_id) if principal.user_id else None
            if mem is None or mem.status != MemberStatus.ACTIVE:
                raise ForbiddenScopeError(t("privacy.scope_denied"), meta={"scope_id": scope_id})
        elif principal.bot_kind == "organization" and scope.organization_id != principal.organization_id:
            raise ForbiddenScopeError(t("privacy.scope_denied"), meta={"scope_id": scope_id})
        return
    if principal.allowed_scope_ids is not None and scope_id not in principal.allowed_scope_ids:
        raise ForbiddenScopeError(t("privacy.token_scope_denied"), meta={"scope_id": scope_id})
    scope = uow.scopes.get_scope(scope_id)
    if scope is None:
        raise NotFoundError(t("scope.not_found_plain"))
    if principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None:
        return
    # Non-member path: check SHARED peer links only when necessary.
    require_scope_access(uow, principal, scope_id, write=False, require_exists=False)


def _refresh_bot_single_scope_in_uow(
    uow: UnitOfWork,
    tok: ApiToken,
    principal: Principal,
    target_scope: str,
    now: datetime,
) -> Principal | None:
    """Fast single-grant Bot check when `grant_version` is unchanged; returns None to trigger full reload."""
    if tok.grant_version != principal.grant_version:
        return None
    if tok.bot_kind not in {"personal", "workspace", "organization"}:
        raise UnauthorizedError(t("auth.token_invalid"), code="BOT_REAUTH_REQUIRED")
    if tok.bot_kind == "organization":
        if not tok.organization_id:
            raise UnauthorizedError(t("auth.token_invalid"), code="BOT_REAUTH_REQUIRED")
        org = uow.organizations.get(tok.organization_id)
        if org is None or org.status != "active":
            raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
    grant = uow.tokens.get_grant_by_token_scope(tok.token_id, target_scope)
    if grant is None or grant.status != "active" or grant.revoked_at is not None:
        raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
    if grant.expires_at is not None and grant.expires_at <= now:
        raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
    if tok.allowed_scope_ids is not None and grant.scope_id not in tok.allowed_scope_ids:
        raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
    if target_scope.startswith("personal/"):
        if tok.bot_kind != "personal" or target_scope != f"personal/{tok.user_id}":
            raise ForbiddenScopeError(t("privacy.bot_personal_denied"), code="BOT_PERSONAL_DENIED")
    else:
        scope = uow.scopes.get_scope(target_scope)
        if scope is None:
            raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
        if tok.bot_kind == "organization" and scope.organization_id != tok.organization_id:
            raise ForbiddenScopeError(t("privacy.token_scope_denied"), code="BOT_SCOPE_DENIED")
        if tok.bot_kind == "personal":
            mem = uow.scopes.get_member(target_scope, tok.user_id) if tok.user_id else None
            if mem is None or mem.status != MemberStatus.ACTIVE:
                raise ForbiddenScopeError(t("privacy.scope_denied"), meta={"scope_id": target_scope})
    refreshed = Principal(
        principal_type="bot",
        user_id=tok.user_id if tok.bot_kind == "personal" else (tok.responsible_user_id or tok.user_id),
        token_id=tok.token_id,
        permissions=tok.permissions,
        allowed_scope_ids=frozenset({target_scope}),
        is_instance_admin=False,
        bot_kind=tok.bot_kind,
        organization_id=tok.organization_id,
        allow_direct_write=bool(tok.allow_direct_write and tok.bot_kind == "personal"),
        grant_version=tok.grant_version,
        bot_scope_grants={target_scope: grant},
    )
    ensure_permission(refreshed, "schedule:read", scope_id=target_scope)
    return refreshed


def resolve_active_bot_principal_in_uow(
    uow: UnitOfWork,
    tok: ApiToken,
    now: datetime,
) -> Principal:
    """Validate an active Bot token and resolve its current scope grants without side effects."""
    if tok.revoked_at is not None or tok.token_type != "bot":
        raise UnauthorizedError(t("auth.token_invalid"))
    if tok.expires_at is not None and tok.expires_at <= now:
        raise UnauthorizedError(t("auth.token_expired"))
    if tok.user_id:
        owner = uow.users.get_by_id(tok.user_id)
        if owner is None or owner.is_disabled:
            raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
    if tok.bot_kind not in {"personal", "workspace", "organization"}:
        raise UnauthorizedError(t("auth.token_invalid"), code="BOT_REAUTH_REQUIRED")
    org_active = True
    if tok.bot_kind == "organization":
        if not tok.organization_id:
            raise UnauthorizedError(t("auth.token_invalid"), code="BOT_REAUTH_REQUIRED")
        org = uow.organizations.get(tok.organization_id)
        org_active = org is not None and org.status == "active"

    raw_grants = uow.tokens.list_grants_for_token(tok.token_id)
    effective_grants: dict[str, BotScopeGrant] = {}
    for g in raw_grants:
        if g.status != "active" or g.revoked_at is not None:
            continue
        if g.expires_at is not None and g.expires_at <= now:
            continue
        if tok.allowed_scope_ids is not None and g.scope_id not in tok.allowed_scope_ids:
            continue
        if g.scope_id.startswith("personal/"):
            if tok.bot_kind != "personal" or g.scope_id != f"personal/{tok.user_id}":
                continue
        else:
            scope = uow.scopes.get_scope(g.scope_id)
            if scope is None:
                continue
            if tok.bot_kind == "organization":
                if not org_active or scope.organization_id != tok.organization_id:
                    continue
            elif tok.bot_kind == "personal":
                if not tok.user_id:
                    continue
                mem = uow.scopes.get_member(g.scope_id, tok.user_id)
                if mem is None or mem.status != MemberStatus.ACTIVE:
                    continue
        effective_grants[g.scope_id] = g

    return Principal(
        principal_type="bot",
        user_id=tok.user_id if tok.bot_kind == "personal" else (tok.responsible_user_id or tok.user_id),
        token_id=tok.token_id,
        permissions=tok.permissions,
        allowed_scope_ids=frozenset(effective_grants.keys()),
        is_instance_admin=False,
        bot_kind=tok.bot_kind,
        organization_id=tok.organization_id,
        allow_direct_write=bool(tok.allow_direct_write and tok.bot_kind == "personal"),
        grant_version=tok.grant_version,
        bot_scope_grants=effective_grants,
    )


def issue_user_session(uow: UnitOfWork, id_gen: IdGenerator, user_id: str, now: datetime) -> str:
    raw_session = generate_raw_token("oc_ses_")
    uow.users.create_session(
        session_id=id_gen.new_id("ses"),
        user_id=user_id,
        token_hash=hash_token_sha256(raw_session),
        created_at=now,
        expires_at=now + timedelta(days=30),
    )
    return raw_session


def revoke_user_sessions_in_uow(
    uow: UnitOfWork,
    user_id: str,
    *,
    keep_session_id: str | None,
) -> int:
    if keep_session_id:
        return uow.users.delete_other_sessions(user_id, keep_session_id)
    return uow.users.delete_all_sessions(user_id)


def _derive_handle(username: str | None, email_clean: str | None) -> str:
    raw_handle = normalize_handle(username)
    if not raw_handle:
        if email_clean is None:
            raise ValidationError(t("auth.handle_required"))
        local_part = re.sub(r"[^a-zA-Z0-9_.-]+", "_", email_clean.split("@", 1)[0]).strip("._-")
        return (local_part if len(local_part) >= 2 else "member")[:24]
    if not USERNAME_RE.fullmatch(raw_handle):
        raise ValidationError(t("auth.username_invalid"))
    return raw_handle


def _resolve_unique_username(
    uow: UnitOfWork,
    *,
    username_supplied: bool,
    raw_handle: str,
    email_clean: str | None,
) -> str:
    if not username_supplied:
        candidate = raw_handle
        suffix = 1
        while uow.users.get_by_username(candidate) is not None:
            suffix += 1
            candidate = f"{raw_handle[:26]}_{suffix}"
        username_clean = candidate
    else:
        username_clean = raw_handle
        if uow.users.get_by_username(username_clean) is not None:
            raise ValidationError(t("auth.username_taken", username=username_clean))
    if email_clean is not None and uow.users.get_by_email(email_clean) is not None:
        raise ValidationError(t("auth.email_taken"))
    return username_clean


def _provision_initial_scopes(
    uow: UnitOfWork,
    *,
    user: User,
    display_name: str,
    username: str,
    now: datetime,
    create_default_workspace: bool,
    locale: str,
) -> None:
    personal = Scope(
        scope_id=user.personal_scope_id,
        name=t("scope.personal_name", locale=locale),
        parent_scope_id=None,
        liaison_user_id=user.user_id,
        accent_color="#7C3AED",
        created_at=now,
    )
    uow.scopes.save_scope(personal)
    uow.scopes.save_member(
        ScopeMember(
            scope_id=personal.scope_id,
            user_id=user.user_id,
            display_name=display_name,
            unique_aliases=["我"],
            status=MemberStatus.ACTIVE,
            role="OWNER",
            username=username,
        )
    )
    if create_default_workspace:
        default_exists = uow.scopes.get_scope("default") is not None
        ws_id = f"ws_{user.user_id}" if default_exists else "default"
        ws_name = t("scope.my_workspace" if default_exists else "scope.default_workspace", locale=locale)
        ws = Scope(
            scope_id=ws_id,
            name=ws_name,
            parent_scope_id=None,
            liaison_user_id=user.user_id,
            accent_color="#4F46E5",
            created_at=now,
        )
        uow.scopes.save_scope(ws)
        uow.scopes.save_member(
            ScopeMember(
                scope_id=ws.scope_id,
                user_id=user.user_id,
                display_name=display_name,
                unique_aliases=[],
                status=MemberStatus.ACTIVE,
                role="OWNER",
                username=username,
            )
        )


class AuthCredentialsMixin:
    """Registration, login, session auth, profile, and password change methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _hasher: PasswordHasher
    _mailer: EmailSender | None

    def register_user(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str | None = None,
        locale: str | None = None,
        create_default_workspace: bool = True,
    ) -> tuple[User, str]:
        outcome = self.register_user_with_policy(
            username=username,
            display_name=display_name,
            password=password,
            confirm_password=confirm_password,
            email=email,
            timezone=timezone,
            locale=locale,
            create_default_workspace=create_default_workspace,
        )
        if outcome.session_token is None:
            raise ForbiddenScopeError(
                outcome.message or t("auth.email_verification_login_required"),
                code="EMAIL_NOT_VERIFIED",
            )
        return outcome.user, outcome.session_token

    def register_user_with_policy(
        self,
        *,
        username: str | None = None,
        display_name: str,
        password: str,
        confirm_password: str | None = None,
        email: str | None = None,
        timezone: str | None = None,
        locale: str | None = None,
        create_default_workspace: bool = True,
        has_valid_invite: bool = False,
        invite_code_hash: str | None = None,
        base_url_fallback: str = "",
    ) -> RegisterOutcome:
        email_clean = email.strip().lower() if email and email.strip() else None
        if email_clean is not None and not EMAIL_RE.fullmatch(email_clean):
            raise ValidationError(t("auth.email_invalid"))

        raw_handle = _derive_handle(username, email_clean)
        if len(password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(t("auth.password_min_length", min_len=MIN_PASSWORD_LENGTH))
        if confirm_password is not None and confirm_password != password:
            raise ValidationError(t("auth.passwords_mismatch"))
        explicit_tz = timezone.strip() if timezone and timezone.strip() else None
        if explicit_tz is not None:
            validate_timezone(explicit_tz)
        explicit_locale: str | None = None
        if locale is not None and locale.strip():
            explicit_locale = normalize_locale(locale)
            if explicit_locale is None:
                raise ValidationError(
                    t(
                        "error.invalid_locale",
                        locale=locale.strip(),
                        supported=", ".join(SUPPORTED_LOCALES),
                    )
                )

        settings_snapshot: InstanceSettings
        pending_verif_token: str | None = None
        verification_required = False
        raw_session: str | None = None

        with self._uow_factory() as uow:
            settings_snapshot = uow.admin.get_settings()
            resolved_tz = explicit_tz or settings_snapshot.default_timezone or "Asia/Shanghai"
            validate_timezone(resolved_tz)
            is_first_user = uow.users.count_users() == 0
            now = self._clock.now()

            locked_invite = None
            if invite_code_hash:
                pre_inv = uow.scopes.get_invite(invite_code_hash)
                if pre_inv is None or pre_inv.invite_kind != "link":
                    raise NotFoundError(t("scope.invite_invalid"))
                uow.scopes.lock_scope(pre_inv.scope_id)
                inv = uow.scopes.get_invite(invite_code_hash)
                if (
                    inv is None
                    or inv.invite_kind != "link"
                    or inv.status != "pending"
                    or inv.expires_at <= now
                    or inv.bound_user_id is not None
                ):
                    raise ForbiddenScopeError(t("scope.invite_invalid"), code="INVITE_INVALID")
                locked_invite = inv
                has_valid_invite = True

            if not is_first_user:
                if settings_snapshot.registration_mode == "closed":
                    raise ForbiddenScopeError(
                        t("auth.registration_closed"),
                        code="REGISTRATION_CLOSED",
                    )
                if settings_snapshot.registration_mode == "invite_only" and not has_valid_invite:
                    raise ForbiddenScopeError(t("auth.invite_required"), code="INVITE_REQUIRED")
                if settings_snapshot.email_verification_required and email_clean is None:
                    raise ValidationError(t("auth.email_required_for_signup"))

            username_clean = _resolve_unique_username(
                uow,
                username_supplied=bool((username or "").strip()),
                raw_handle=raw_handle,
                email_clean=email_clean,
            )

            resolved_display = (display_name.strip() or username_clean)[:30]
            email_verified_at = now if (is_first_user and email_clean is not None) else None
            user = User(
                user_id=self._id_gen.new_id("u"),
                username=username_clean,
                email=email_clean,
                display_name=resolved_display,
                password_hash=self._hasher.hash_password(password),
                created_at=now,
                is_instance_admin=is_first_user,
                is_disabled=False,
                email_verified_at=email_verified_at,
            )
            uow.users.save(user)
            if locked_invite is not None:
                # Bind this invite atomically to the newly registered user without auto-joining.
                locked_invite.bound_user_id = user.user_id
                uow.scopes.save_invite(locked_invite)
            resolved_locale = explicit_locale or get_request_locale()
            uow.users.save_preferences(
                UserPreferences(user_id=user.user_id, timezone=resolved_tz, locale=resolved_locale)
            )
            _provision_initial_scopes(
                uow,
                user=user,
                display_name=resolved_display,
                username=username_clean,
                now=now,
                create_default_workspace=create_default_workspace,
                locale=resolved_locale,
            )

            if settings_snapshot.email_verification_required and not is_first_user:
                verification_required = True
                pending_verif_token = prepare_verification_record(uow, self._id_gen, user, now)
            else:
                raw_session = issue_user_session(uow, self._id_gen, user.user_id, now)
            uow.commit()

        delivery, message = (
            send_post_register_verification(
                settings_snapshot,
                self._mailer,
                user,
                pending_verif_token,
                base_url_fallback,
            )
            if verification_required and pending_verif_token and user.email
            else ("none", None)
        )
        return RegisterOutcome(
            user=user,
            session_token=raw_session,
            verification_required=verification_required,
            verification_delivery=delivery,
            message=message,
        )

    def login(self, *, username_or_email: str, password: str) -> tuple[User, str]:
        ident = normalize_handle(username_or_email)
        with self._uow_factory() as uow:
            user = uow.users.get_by_username(ident) or uow.users.get_by_email(ident)
            if user is None or not user.password_hash or not self._hasher.verify_password(password, user.password_hash):
                raise UnauthorizedError(t("auth.invalid_credentials"))
            if user.is_disabled:
                raise ForbiddenScopeError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")

            settings = uow.admin.get_settings()
            if (
                settings.email_verification_required
                and not user.is_instance_admin
                and user.email_verified_at is None
            ):
                smtp_ok = bool(self._mailer is not None and self._mailer.is_configured(settings))
                raise ForbiddenScopeError(
                    t("auth.email_verification_required"),
                    code="EMAIL_NOT_VERIFIED",
                    meta={"email": user.email or "", "smtp_configured": smtp_ok},
                )

            raw_session = issue_user_session(uow, self._id_gen, user.user_id, self._clock.now())
            uow.commit()
            return user, raw_session

    def logout(self, raw_session: str) -> None:
        with self._uow_factory() as uow:
            uow.users.delete_session(hash_token_sha256(raw_session))
            uow.commit()

    def get_current_session_id(self, raw_token: str | None) -> str | None:
        if not raw_token or raw_token.startswith(("oc_pat_", "oc_bot_")):
            return None
        now = self._clock.now()
        with self._uow_factory() as uow:
            info = uow.users.get_session_info(hash_token_sha256(raw_token), now)
            return info[0] if info is not None else None

    def authenticate_bearer_or_session(self, raw_token: str | None) -> Principal:
        if not raw_token:
            raise UnauthorizedError(t("auth.auth_required"))

        token_hash = hash_token_sha256(raw_token)
        now = self._clock.now()
        if raw_token.startswith(("oc_pat_", "oc_bot_")):
            with self._uow_factory() as uow:
                tok = uow.tokens.get_by_hash(token_hash)
                if tok is None or tok.revoked_at is not None:
                    raise UnauthorizedError(t("auth.token_invalid"))
                if tok.expires_at is not None and tok.expires_at <= now:
                    raise UnauthorizedError(t("auth.token_expired"))
                if tok.token_type == "bot" and raw_token.startswith("oc_pat_"):
                    raise UnauthorizedError(t("auth.token_invalid"))
                if tok.token_type == "pat" and raw_token.startswith("oc_bot_"):
                    raise UnauthorizedError(t("auth.token_invalid"))
                if tok.user_id:
                    owner = uow.users.get_by_id(tok.user_id)
                    if owner is None or owner.is_disabled:
                        raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")

                if tok.token_type == "bot":
                    bot_principal = resolve_active_bot_principal_in_uow(uow, tok, now)
                    uow.tokens.touch_last_used(tok.token_id, now)
                    uow.commit()
                    return bot_principal

                uow.tokens.touch_last_used(tok.token_id, now)
                uow.commit()
                return Principal(
                    principal_type="pat",
                    user_id=tok.user_id,
                    token_id=tok.token_id,
                    permissions=tok.permissions,
                    allowed_scope_ids=tok.allowed_scope_ids,
                    is_instance_admin=False,
                )

        if raw_token.startswith("oc_br_"):
            raise UnauthorizedError(t("auth.token_invalid"))

        with self._uow_factory() as uow:
            info = uow.users.get_session_info(token_hash, now)
            if info is not None:
                user = uow.users.get_by_id(info[1])
                if user is None or user.is_disabled:
                    raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
                return Principal(
                    principal_type="user",
                    user_id=info[1],
                    token_id=None,
                    permissions=ALL_USER_PERMISSIONS,
                    allowed_scope_ids=None,
                    is_instance_admin=user.is_instance_admin,
                    session_id=info[0],
                )
        raise UnauthorizedError(t("auth.session_expired"))

    def reverify_sse_access(
        self,
        principal: Principal,
        *,
        scope_id: str | None = None,
    ) -> Principal:
        """Read-only re-verification of session/token validity and current scope access for SSE."""
        now = self._clock.now()
        with self._uow_factory() as uow:
            if principal.principal_type == "user":
                if not principal.user_id or not principal.session_id:
                    raise UnauthorizedError(t("auth.session_expired"))
                sess = uow.users.get_session_by_id(principal.session_id, now)
                if sess is None or sess.user_id != principal.user_id:
                    raise UnauthorizedError(t("auth.session_expired"))
                user = uow.users.get_by_id(principal.user_id)
                if user is None or user.is_disabled:
                    raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
                refreshed = Principal(
                    principal_type="user",
                    user_id=user.user_id,
                    token_id=None,
                    permissions=ALL_USER_PERMISSIONS,
                    allowed_scope_ids=None,
                    is_instance_admin=user.is_instance_admin,
                    session_id=sess.session_id,
                )
            elif principal.principal_type in {"pat", "bot"}:
                if not principal.token_id:
                    raise UnauthorizedError(t("auth.token_invalid"))
                tok = uow.tokens.get_by_id(principal.token_id)
                if tok is None or tok.revoked_at is not None:
                    raise UnauthorizedError(t("auth.token_invalid"))
                if tok.expires_at is not None and tok.expires_at <= now:
                    raise UnauthorizedError(t("auth.token_expired"))
                if tok.user_id:
                    owner = uow.users.get_by_id(tok.user_id)
                    if owner is None or owner.is_disabled:
                        raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
                if tok.token_type == "bot":
                    refreshed = resolve_active_bot_principal_in_uow(uow, tok, now)
                else:
                    refreshed = Principal(
                        principal_type="pat",
                        user_id=tok.user_id,
                        token_id=tok.token_id,
                        permissions=tok.permissions,
                        allowed_scope_ids=tok.allowed_scope_ids,
                        is_instance_admin=False,
                    )
            else:
                raise UnauthorizedError(t("auth.token_invalid"))

            if scope_id is not None:
                ensure_permission(refreshed, "schedule:read", scope_id=scope_id)
                require_scope_access(
                    uow,
                    refreshed,
                    scope_id,
                    write=False,
                    require_exists=not is_personal_scope(scope_id),
                )
            else:
                ensure_not_non_personal_bot(refreshed)
                ensure_permission(refreshed, "schedule:read")
            return refreshed

    def check_sse_delivery(
        self,
        principal: Principal,
        *,
        stream_scope_id: str | None = None,
        event_scope_id: str | None = None,
        is_self_removal: bool = False,
    ) -> tuple[Principal, bool]:
        """Single-UoW fail-closed authorization check immediately prior to delivering an SSE frame."""
        now = self._clock.now()
        target_scope = stream_scope_id or (None if is_self_removal else event_scope_id)
        with self._uow_factory() as uow:
            if principal.principal_type == "user":
                if not principal.user_id or not principal.session_id:
                    raise UnauthorizedError(t("auth.session_expired"))
                sess = uow.users.get_session_by_id(principal.session_id, now)
                if sess is None or sess.user_id != principal.user_id:
                    raise UnauthorizedError(t("auth.session_expired"))
                user = uow.users.get_by_id(principal.user_id)
                if user is None or user.is_disabled:
                    raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
                refreshed = Principal(
                    principal_type="user",
                    user_id=user.user_id,
                    token_id=None,
                    permissions=ALL_USER_PERMISSIONS,
                    allowed_scope_ids=None,
                    is_instance_admin=user.is_instance_admin,
                    session_id=sess.session_id,
                )
            elif principal.principal_type in {"pat", "bot"}:
                if not principal.token_id:
                    raise UnauthorizedError(t("auth.token_invalid"))
                tok = uow.tokens.get_by_id(principal.token_id)
                if tok is None or tok.revoked_at is not None:
                    raise UnauthorizedError(t("auth.token_invalid"))
                if tok.expires_at is not None and tok.expires_at <= now:
                    raise UnauthorizedError(t("auth.token_expired"))
                if tok.user_id:
                    owner = uow.users.get_by_id(tok.user_id)
                    if owner is None or owner.is_disabled:
                        raise UnauthorizedError(t("auth.account_disabled"), code="ACCOUNT_DISABLED")
                if tok.token_type == "bot":
                    fast: Principal | None = None
                    if target_scope is not None:
                        try:
                            fast = _refresh_bot_single_scope_in_uow(uow, tok, principal, target_scope, now)
                        except ForbiddenScopeError:
                            if stream_scope_id is not None:
                                raise
                            # Personal stream (/me/events): drop only this scope's event.
                            return principal, False
                    refreshed = fast if fast is not None else resolve_active_bot_principal_in_uow(uow, tok, now)
                else:
                    refreshed = Principal(
                        principal_type="pat",
                        user_id=tok.user_id,
                        token_id=tok.token_id,
                        permissions=tok.permissions,
                        allowed_scope_ids=tok.allowed_scope_ids,
                        is_instance_admin=False,
                    )
            else:
                raise UnauthorizedError(t("auth.token_invalid"))

            if stream_scope_id is not None:
                ensure_permission(refreshed, "schedule:read", scope_id=stream_scope_id)
                _check_sse_scope_read_in_uow(uow, refreshed, stream_scope_id)
                return refreshed, True

            ensure_not_non_personal_bot(refreshed)
            ensure_permission(refreshed, "schedule:read")
            if event_scope_id is None or is_self_removal:
                return refreshed, True
            try:
                ensure_permission(refreshed, "schedule:read", scope_id=event_scope_id)
                _check_sse_scope_read_in_uow(uow, refreshed, event_scope_id)
            except (ForbiddenScopeError, NotFoundError):
                return refreshed, False
            return refreshed, True

    def get_user_and_prefs(self, user_id: str) -> tuple[User, UserPreferences]:
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            return user, prefs

    def search_directory(
        self,
        query: str,
        *,
        caller_user_id: str | None = None,
        scope_id: str | None = None,
        limit: int = 10,
    ) -> tuple[list[User], bool]:
        """Search directory respecting `search_visibility` (org roster bypasses external hiding).

        Returns `(users, is_org_roster_context)`.
        """
        cleaned = query.strip().lstrip("@").strip().lower()
        if not cleaned:
            return [], False
        with self._uow_factory() as uow:
            # Organization roster context: org OWNER/ADMIN or scope OWNER/ADMIN managing an org scope
            if scope_id and caller_user_id:
                scope = uow.scopes.get_scope(scope_id)
                if scope is not None and scope.organization_id:
                    org_mem = uow.organizations.get_member(scope.organization_id, caller_user_id)
                    scope_mem = uow.scopes.get_member(scope_id, caller_user_id)
                    can_roster = (
                        (org_mem is not None and org_mem.status == "active" and org_mem.role in {"OWNER", "ADMIN"})
                        or (scope_mem is not None and scope_mem.role in {"OWNER", "ADMIN"})
                    )
                    if can_roster:
                        roster_members = uow.organizations.list_members(scope.organization_id)
                        active_ids = [m.user_id for m in roster_members if m.status == "active"]
                        users_map = uow.users.get_by_ids(active_ids)
                        hits = [
                            u
                            for u in users_map.values()
                            if not u.is_disabled
                            and (cleaned in u.display_name.lower() or cleaned in u.username.lower())
                        ]
                        hits.sort(key=lambda u: (0 if u.username.lower() == cleaned else 1, u.username.lower()))
                        return hits[:limit], True

            shared_peers: set[str] = (
                uow.scopes.shared_peer_user_ids(caller_user_id) if caller_user_id else set()
            )
            candidates = uow.users.search_users(cleaned, limit=max(limit * 4, 40))
            visible: list[User] = []
            for u in candidates:
                if u.user_id == caller_user_id:
                    visible.append(u)
                else:
                    prefs = uow.users.get_preferences(u.user_id)
                    vis: SearchVisibility = prefs.search_visibility if prefs is not None else "exact_username"
                    if vis == "hidden":
                        continue
                    if vis == "exact_username":
                        if u.username.lower() != cleaned:
                            continue
                    elif vis == "shared_scope_only":
                        if u.user_id not in shared_peers:
                            continue
                        if u.username.lower() != cleaned and cleaned not in u.display_name.lower():
                            continue
                    elif vis == "public" and (
                        u.username.lower() != cleaned and cleaned not in u.display_name.lower()
                    ):
                        continue
                visible.append(u)
                if len(visible) >= limit:
                    break
            return visible, False

    def update_profile(
        self,
        user_id: str,
        *,
        username: str | None = None,
        display_name: str | None = None,
        email: str | None = None,
        clear_email: bool = False,
    ) -> tuple[User, UserPreferences]:
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None:
                raise NotFoundError(t("auth.user_not_found"))

            if username is not None:
                cleaned_un = normalize_handle(username)
                if not USERNAME_RE.fullmatch(cleaned_un):
                    raise ValidationError(t("auth.username_invalid"))
                other_un = uow.users.get_by_username(cleaned_un)
                if other_un is not None and other_un.user_id != user.user_id:
                    raise ValidationError(t("auth.username_taken_other", username=cleaned_un))
                user.username = cleaned_un

            if display_name is not None:
                cleaned_dn = display_name.strip()
                if not cleaned_dn:
                    raise ValidationError(t("auth.display_name_empty"))
                user.display_name = cleaned_dn[:30]
                uow.scopes.update_active_member_display_name(user.user_id, user.display_name)

            if clear_email:
                user.email = None
                user.email_verified_at = None
            elif email is not None:
                cleaned_em = email.strip().lower()
                if cleaned_em:
                    if not EMAIL_RE.fullmatch(cleaned_em):
                        raise ValidationError(t("auth.email_invalid"))
                    other = uow.users.get_by_email(cleaned_em)
                    if other is not None and other.user_id != user.user_id:
                        raise ValidationError(t("auth.email_taken_other"))
                    if cleaned_em != (user.email or ""):
                        user.email = cleaned_em
                        user.email_verified_at = None
                else:
                    user.email = None
                    user.email_verified_at = None

            uow.users.save(user)
            prefs = uow.users.get_preferences(user_id) or UserPreferences(user_id=user_id)
            uow.commit()
            return user, prefs

    def change_password(
        self,
        user_id: str,
        *,
        current_password: str,
        new_password: str,
        keep_session_id: str | None = None,
        revoke_other_sessions: bool = True,
    ) -> int:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(t("auth.new_password_min_length", min_len=MIN_PASSWORD_LENGTH))
        with self._uow_factory() as uow:
            user = uow.users.get_by_id(user_id)
            if user is None or not user.password_hash:
                raise NotFoundError(t("auth.user_not_found"))
            if not current_password:
                raise UnauthorizedError(t("auth.current_password_wrong"), code="PASSWORD_CONFIRM_REQUIRED")
            if not self._hasher.verify_password(current_password, user.password_hash):
                raise UnauthorizedError(t("auth.current_password_wrong"), code="INVALID_PASSWORD")
            user.password_hash = self._hasher.hash_password(new_password)
            uow.users.save(user)

            revoked = (
                revoke_user_sessions_in_uow(uow, user_id, keep_session_id=keep_session_id)
                if revoke_other_sessions
                else 0
            )
            uow.commit()
            return revoked
