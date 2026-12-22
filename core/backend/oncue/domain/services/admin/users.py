"""Admin user lifecycle management and local CLI rescue operations."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.i18n import t, t_plural
from oncue.domain.models import InstanceSettings, PlanTier, RegistrationMode, User, UserNotification
from oncue.domain.ports import Clock, IdGenerator, PasswordHasher, UnitOfWork, UoWFactory
from oncue.domain.services.admin.audit import append_audit_log
from oncue.domain.services.common import MIN_PASSWORD_LENGTH, normalize_handle, resolve_user_locale


def ensure_not_last_active_admin(uow: UnitOfWork, target: User, message: str) -> None:
    if target.is_instance_admin and not target.is_disabled and uow.admin.count_active_admins() <= 1:
        raise ValidationError(message)


def revoke_all_user_and_admin_sessions(uow: UnitOfWork, user_id: str) -> int:
    revoked = uow.users.delete_all_sessions(user_id)
    revoked += uow.admin.delete_admin_sessions_for_user(user_id)
    return revoked


def resolve_cli_user(uow: UnitOfWork, ident: str) -> User:
    clean = normalize_handle(ident)
    user = uow.users.get_by_username(clean) or uow.users.get_by_email(clean) or uow.users.get_by_id(ident.strip())
    if user is None:
        raise NotFoundError(t("admin.user_not_found_ident", ident=ident))
    return user


def _apply_disabled_flag(uow: UnitOfWork, target: User, *, disabled: bool, actor: User | None) -> bool:
    if disabled == target.is_disabled:
        return False
    if actor is not None and target.user_id == actor.user_id and disabled:
        raise ValidationError(t("admin.cannot_disable_self"))
    if disabled:
        ensure_not_last_active_admin(uow, target, t("admin.cannot_disable_last_admin"))
    target.is_disabled = disabled
    if disabled:
        revoke_all_user_and_admin_sessions(uow, target.user_id)
    return True


def _apply_admin_flag(uow: UnitOfWork, target: User, *, is_admin: bool, actor: User | None) -> bool:
    if is_admin == target.is_instance_admin:
        return False
    if actor is not None and target.user_id == actor.user_id and not is_admin:
        raise ValidationError(t("admin.cannot_revoke_self_admin"))
    if not is_admin:
        ensure_not_last_active_admin(uow, target, t("admin.keep_last_admin"))
    target.is_instance_admin = is_admin
    if not is_admin:
        uow.admin.delete_admin_sessions_for_user(target.user_id)
    return True


def _apply_reset_password(
    uow: UnitOfWork,
    hasher: PasswordHasher,
    target: User,
    new_password: str,
) -> int:
    target.password_hash = hasher.hash_password(new_password)
    uow.users.save(target)
    return revoke_all_user_and_admin_sessions(uow, target.user_id)


def _create_admin_role_notification(
    uow: UnitOfWork,
    id_gen: IdGenerator,
    actor: User,
    target: User,
    now: datetime,
) -> None:
    loc = resolve_user_locale(uow, target.user_id)
    uow.notifications.create_user_notification(
        UserNotification(
            notif_id=id_gen.new_id("unot"),
            user_id=target.user_id,
            category="security",
            kind="ADMIN_ROLE_CHANGED",
            title=t("notif.admin_role.title", locale=loc),
            body=t(
                "notif.admin_role.granted" if target.is_instance_admin else "notif.admin_role.revoked",
                locale=loc,
                actor=actor.username,
            ),
            detail={"actor": f"@{actor.username}", "is_instance_admin": target.is_instance_admin},
            created_at=now,
        )
    )


class AdminUsersMixin:
    """User administration and local CLI rescue methods mixed into AdminService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator
    _hasher: PasswordHasher

    def list_users(
        self,
        *,
        query: str = "",
        status_filter: Literal["all", "active", "disabled", "unverified", "admin"] = "all",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[User], int]:
        with self._uow_factory() as uow:
            return uow.admin.list_users_admin(query=query, status_filter=status_filter, limit=limit, offset=offset)

    def update_user_admin_flags(
        self,
        actor: User,
        target_user_id: str,
        *,
        is_disabled: bool | None = None,
        is_instance_admin: bool | None = None,
        email_verified: bool | None = None,
        plan_tier: PlanTier | None = None,
    ) -> tuple[User, bool]:
        now = self._clock.now()
        with self._uow_factory() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError(t("admin.user_not_found_ident", ident=target_user_id))

            audit_loc = uow.admin.get_settings().default_locale
            actions: list[str] = []
            action_codes: list[str] = []
            admin_role_changed = False
            if is_disabled is not None and _apply_disabled_flag(uow, target, disabled=is_disabled, actor=actor):
                code = "disable" if is_disabled else "enable"
                action_codes.append(code)
                actions.append(t(f"admin.user_action.{code}", locale=audit_loc))

            if is_instance_admin is not None and _apply_admin_flag(
                uow, target, is_admin=is_instance_admin, actor=actor
            ):
                code = "grant_admin" if is_instance_admin else "revoke_admin"
                action_codes.append(code)
                actions.append(t(f"admin.user_action.{code}", locale=audit_loc))
                admin_role_changed = True

            if email_verified is not None:
                if email_verified:
                    if not target.email:
                        raise ValidationError(t("admin.cannot_verify_no_email"))
                    target.email_verified_at = now
                    uow.admin.invalidate_pending_email_tokens(target.user_id, now)
                    action_codes.append("verify_email")
                    actions.append(t("admin.user_action.verify_email", locale=audit_loc))
                else:
                    target.email_verified_at = None
                    action_codes.append("unverify_email")
                    actions.append(t("admin.user_action.unverify_email", locale=audit_loc))

            if plan_tier is not None:
                if plan_tier not in {"free", "pro", "unlimited"}:
                    raise ValidationError(t("admin.invalid_plan_tier"))
                if plan_tier != target.plan_tier:
                    target.plan_tier = plan_tier
                    action_codes.append(f"plan:{plan_tier}")
                    actions.append(
                        t(
                            "admin.user_action.plan_changed",
                            locale=audit_loc,
                            tier=t(f"admin.tier.{plan_tier}", locale=audit_loc),
                        )
                    )

            uow.users.save(target)
            if admin_role_changed:
                _create_admin_role_notification(uow, self._id_gen, actor, target, now)
            if actions:
                joiner = "、" if audit_loc == "zh-CN" else ", "
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="user.updated",
                    target_type="user",
                    target_id=target.user_id,
                    summary=t(
                        "admin.audit.user_updated",
                        locale=audit_loc,
                        username=target.username,
                        actions=joiner.join(actions),
                    ),
                    meta={"actions": actions, "action_codes": action_codes, "target_username": target.username},
                    now=now,
                )
            uow.commit()
            return target, admin_role_changed

    def force_reset_password(self, actor: User, target_user_id: str, new_password: str) -> int:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(t("auth.new_password_min_length", min_len=MIN_PASSWORD_LENGTH))
        now = self._clock.now()
        with self._uow_factory() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError(t("admin.user_not_found_ident", ident=target_user_id))
            audit_loc = uow.admin.get_settings().default_locale
            revoked = _apply_reset_password(uow, self._hasher, target, new_password)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="user.password_reset",
                target_type="user",
                target_id=target.user_id,
                summary=t_plural(
                    "admin.audit.password_reset",
                    revoked,
                    locale=audit_loc,
                    username=target.username,
                ),
                meta={"target_username": target.username, "revoked_sessions": revoked},
                now=now,
            )
            rec_loc = resolve_user_locale(uow, target.user_id, fallback_locale=audit_loc)
            uow.notifications.create_user_notification(
                UserNotification(
                    notif_id=self._id_gen.new_id("unot"),
                    user_id=target.user_id,
                    category="security",
                    kind="PASSWORD_RESET",
                    title=t("notif.password_reset.title", locale=rec_loc),
                    body=t("notif.password_reset.body", locale=rec_loc),
                    detail={"actor": f"@{actor.username}"},
                    created_at=now,
                )
            )
            uow.commit()
            return revoked

    def revoke_user_sessions(self, actor: User, target_user_id: str) -> int:
        with self._uow_factory() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError(t("admin.user_not_found_ident", ident=target_user_id))
            audit_loc = uow.admin.get_settings().default_locale
            revoked = revoke_all_user_and_admin_sessions(uow, target.user_id)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id=actor.user_id,
                actor_label=f"@{actor.username}",
                action="user.sessions_revoked",
                target_type="user",
                target_id=target.user_id,
                summary=t_plural(
                    "admin.audit.sessions_revoked",
                    revoked,
                    locale=audit_loc,
                    username=target.username,
                ),
                meta={"target_username": target.username, "revoked_sessions": revoked},
            )
            uow.commit()
            return revoked

    def cli_set_admin(self, ident: str, *, is_admin: bool) -> User:
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
            audit_loc = uow.admin.get_settings().default_locale
            _apply_admin_flag(uow, target, is_admin=is_admin, actor=None)
            uow.users.save(target)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.admin_role",
                target_type="user",
                target_id=target.user_id,
                summary=t(
                    "admin.audit.cli_admin_grant" if is_admin else "admin.audit.cli_admin_revoke",
                    locale=audit_loc,
                    username=target.username,
                ),
                meta={"target_username": target.username, "is_instance_admin": is_admin},
            )
            uow.commit()
            return target

    def cli_set_disabled(self, ident: str, *, disabled: bool) -> User:
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
            audit_loc = uow.admin.get_settings().default_locale
            _apply_disabled_flag(uow, target, disabled=disabled, actor=None)
            uow.users.save(target)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.user_disabled",
                target_type="user",
                target_id=target.user_id,
                summary=t(
                    "admin.audit.cli_disable" if disabled else "admin.audit.cli_enable",
                    locale=audit_loc,
                    username=target.username,
                ),
                meta={"target_username": target.username, "is_disabled": disabled},
            )
            uow.commit()
            return target

    def cli_reset_password(self, ident: str, *, new_password: str) -> User:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(t("auth.new_password_min_length", min_len=MIN_PASSWORD_LENGTH))
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
            audit_loc = uow.admin.get_settings().default_locale
            _apply_reset_password(uow, self._hasher, target, new_password)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.password_reset",
                target_type="user",
                target_id=target.user_id,
                summary=t("admin.audit.cli_password_reset", locale=audit_loc, username=target.username),
                meta={"target_username": target.username},
            )
            uow.commit()
            return target

    def cli_set_registration_mode(self, mode: RegistrationMode) -> InstanceSettings:
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
            audit_loc = settings.default_locale
            settings.registration_mode = mode
            settings.updated_at = self._clock.now()
            uow.admin.save_settings(settings)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.registration_mode",
                target_type="instance_settings",
                target_id="singleton",
                summary=t("admin.audit.cli_reg_mode", locale=audit_loc, mode=mode),
                meta={"registration_mode": mode},
            )
            uow.commit()
            return settings

    def cli_set_email_verification(self, *, required: bool) -> InstanceSettings:
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
            audit_loc = settings.default_locale
            settings.email_verification_required = required
            settings.updated_at = self._clock.now()
            uow.admin.save_settings(settings)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.email_verification",
                target_type="instance_settings",
                target_id="singleton",
                summary=t(
                    "admin.audit.cli_email_verify_on" if required else "admin.audit.cli_email_verify_off",
                    locale=audit_loc,
                ),
                meta={"email_verification_required": required},
            )
            uow.commit()
            return settings

    def cli_verify_email(self, ident: str) -> User:
        now = self._clock.now()
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
            audit_loc = uow.admin.get_settings().default_locale
            if not target.email:
                raise ValidationError(t("admin.cli_user_no_email", username=target.username))
            target.email_verified_at = now
            uow.users.save(target)
            uow.admin.invalidate_pending_email_tokens(target.user_id, now)
            append_audit_log(
                uow,
                self._id_gen,
                self._clock,
                actor_user_id="cli",
                actor_label="CLI (oncue admin)",
                action="cli.verify_email",
                target_type="user",
                target_id=target.user_id,
                summary=t("admin.audit.cli_email_verified", locale=audit_loc, username=target.username),
                meta={"target_username": target.username},
                now=now,
            )
            uow.commit()
            return target
