"""Admin user lifecycle management and local CLI rescue operations."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.models import InstanceSettings, PlanTier, RegistrationMode, User, UserNotification
from oncue.domain.ports import Clock, IdGenerator, PasswordHasher, UnitOfWork, UoWFactory
from oncue.domain.services.admin.audit import append_audit_log
from oncue.domain.services.common import MIN_PASSWORD_LENGTH, normalize_handle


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
        raise NotFoundError(f"未找到账号 '{ident}'。")
    return user


def _apply_disabled_flag(uow: UnitOfWork, target: User, *, disabled: bool, actor: User | None) -> bool:
    if disabled == target.is_disabled:
        return False
    if actor is not None and target.user_id == actor.user_id and disabled:
        raise ValidationError("不能禁用当前登录的管理员账号。")
    if disabled:
        ensure_not_last_active_admin(uow, target, "不能禁用系统中最后一位可用管理员。")
    target.is_disabled = disabled
    if disabled:
        revoke_all_user_and_admin_sessions(uow, target.user_id)
    return True


def _apply_admin_flag(uow: UnitOfWork, target: User, *, is_admin: bool, actor: User | None) -> bool:
    if is_admin == target.is_instance_admin:
        return False
    if actor is not None and target.user_id == actor.user_id and not is_admin:
        raise ValidationError("不能撤销自己的管理员权限。")
    if not is_admin:
        ensure_not_last_active_admin(uow, target, "至少需保留一位有效系统管理员。")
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
    uow.notifications.create_user_notification(
        UserNotification(
            notif_id=id_gen.new_id("unot"),
            user_id=target.user_id,
            category="security",
            kind="ADMIN_ROLE_CHANGED",
            title="管理员权限变更",
            body=(
                f"管理员 @{actor.username} 已授予你系统管理员权限。"
                if target.is_instance_admin
                else f"管理员 @{actor.username} 已撤销你的系统管理员权限。"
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
                raise NotFoundError("目标用户不存在。")

            actions: list[str] = []
            admin_role_changed = False
            if is_disabled is not None and _apply_disabled_flag(uow, target, disabled=is_disabled, actor=actor):
                actions.append("禁用账号" if is_disabled else "恢复账号")

            if is_instance_admin is not None and _apply_admin_flag(
                uow, target, is_admin=is_instance_admin, actor=actor
            ):
                actions.append("授予管理员" if is_instance_admin else "撤销管理员")
                admin_role_changed = True

            if email_verified is not None:
                if email_verified:
                    if not target.email:
                        raise ValidationError("该账号尚未填写邮箱，无法标记为已验证。")
                    target.email_verified_at = now
                    uow.admin.invalidate_pending_email_tokens(target.user_id, now)
                    actions.append("人工验证邮箱")
                else:
                    target.email_verified_at = None
                    actions.append("重置邮箱为未验证")

            if plan_tier is not None:
                if plan_tier not in {"free", "pro", "unlimited"}:
                    raise ValidationError("无效的 AI 套餐等级。")
                if plan_tier != target.plan_tier:
                    tier_labels = {"free": "免费版", "pro": "专业版", "unlimited": "团队版"}
                    target.plan_tier = plan_tier
                    actions.append(f"AI 套餐调整为{tier_labels[plan_tier]}")

            uow.users.save(target)
            if admin_role_changed:
                _create_admin_role_notification(uow, self._id_gen, actor, target, now)
            if actions:
                append_audit_log(
                    uow,
                    self._id_gen,
                    self._clock,
                    actor_user_id=actor.user_id,
                    actor_label=f"@{actor.username}",
                    action="user.updated",
                    target_type="user",
                    target_id=target.user_id,
                    summary=f"对 @{target.username} 执行：{'、'.join(actions)}",
                    meta={"actions": actions},
                    now=now,
                )
            uow.commit()
            return target, admin_role_changed

    def force_reset_password(self, actor: User, target_user_id: str, new_password: str) -> int:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        now = self._clock.now()
        with self._uow_factory() as uow:
            target = uow.users.get_by_id(target_user_id)
            if target is None:
                raise NotFoundError("目标用户不存在。")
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
                summary=f"重置 @{target.username} 密码并吊销 {revoked} 个活跃会话",
                now=now,
            )
            uow.notifications.create_user_notification(
                UserNotification(
                    notif_id=self._id_gen.new_id("unot"),
                    user_id=target.user_id,
                    category="security",
                    kind="PASSWORD_RESET",
                    title="账号密码已被管理员重置",
                    body="管理员已重置你的登录密码并下线了所有旧会话，请使用新密码重新登录。",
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
                raise NotFoundError("目标用户不存在。")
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
                summary=f"强制下线 @{target.username}（吊销 {revoked} 个会话）",
            )
            uow.commit()
            return revoked

    def cli_set_admin(self, ident: str, *, is_admin: bool) -> User:
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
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
                summary=f"CLI {'授予' if is_admin else '撤销'} @{target.username} 管理员权限",
            )
            uow.commit()
            return target

    def cli_set_disabled(self, ident: str, *, disabled: bool) -> User:
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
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
                summary=f"CLI {'禁用' if disabled else '恢复'}账号 @{target.username}",
            )
            uow.commit()
            return target

    def cli_reset_password(self, ident: str, *, new_password: str) -> User:
        if len(new_password) < MIN_PASSWORD_LENGTH:
            raise ValidationError(f"新密码至少需要 {MIN_PASSWORD_LENGTH} 个字符。")
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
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
                summary=f"CLI 重置 @{target.username} 密码并清理全部会话",
            )
            uow.commit()
            return target

    def cli_set_registration_mode(self, mode: RegistrationMode) -> InstanceSettings:
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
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
                summary=f"CLI 切换注册策略为 {mode}",
            )
            uow.commit()
            return settings

    def cli_set_email_verification(self, *, required: bool) -> InstanceSettings:
        with self._uow_factory() as uow:
            settings = uow.admin.get_settings()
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
                summary=f"CLI {'开启' if required else '关闭'}邮箱验证强制开关",
            )
            uow.commit()
            return settings

    def cli_verify_email(self, ident: str) -> User:
        now = self._clock.now()
        with self._uow_factory() as uow:
            target = resolve_cli_user(uow, ident)
            if not target.email:
                raise ValidationError(f"账号 @{target.username} 尚未设置邮箱。")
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
                summary=f"CLI 人工标记 @{target.username} 邮箱为已验证",
                now=now,
            )
            uow.commit()
            return target
