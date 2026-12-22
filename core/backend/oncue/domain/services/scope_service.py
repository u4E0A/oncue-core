"""Scope management, member roster, SHADOW -> ACTIVE atomic claim, and 3-tier ScopeLink service."""

from __future__ import annotations

from datetime import timedelta

from oncue.domain.commercial import BillingProvider
from oncue.domain.errors import (
    ForbiddenScopeError,
    NotFoundError,
    PlanLimitExceededError,
    ValidationError,
)
from oncue.domain.models import (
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

    def _enforce_member_limit(self, uow: UnitOfWork, scope_id: str) -> None:
        if self._billing_provider is None or is_personal_scope(scope_id):
            return
        uow.scopes.lock_scope(scope_id)
        members = uow.scopes.list_members(scope_id)
        owner_id = resolve_scope_quota_owner_id(uow, scope_id)
        owner = uow.users.get_by_id(owner_id) if owner_id else None
        if owner is None or owner.is_instance_admin:
            return
        inst = uow.admin.get_settings()
        ent = self._billing_provider.resolve_entitlement(owner, inst)
        if ent.max_team_members is not None and len(members) >= ent.max_team_members:
            raise PlanLimitExceededError(
                f"当前工作区成员已达套餐上限（{len(members)}/{ent.max_team_members} 人），"
                "请升级套餐后继续添加成员。",
                meta={
                    "limit_kind": "max_team_members",
                    "current": len(members),
                    "limit": ent.max_team_members,
                    "plan_tier": ent.plan_tier,
                    "plan_name": ent.plan_name,
                },
            )

    def list_visible_scopes(self, principal: Principal) -> list[VisibleScopeEntry]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
            results: list[VisibleScopeEntry] = []
            if principal.user_id and principal.principal_type in {"user", "pat"}:
                p_scope = uow.scopes.get_scope(f"personal/{principal.user_id}")
                if p_scope and (principal.allowed_scope_ids is None or p_scope.scope_id in principal.allowed_scope_ids):
                    results.append({"scope": p_scope, "effective_tier": "PERSONAL"})

            if principal.user_id:
                scopes = uow.scopes.list_scopes_for_user(principal.user_id)
            else:
                scopes = [
                    s
                    for s in uow.scopes.list_all_scopes()
                    if principal.allowed_scope_ids is not None
                    and s.scope_id in principal.allowed_scope_ids
                    and not is_personal_scope(s.scope_id)
                ]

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
        """Load a single scope if visible to principal (without scanning links of all scopes)."""
        ensure_permission(principal, "schedule:read")
        if principal.allowed_scope_ids is not None and scope_id not in principal.allowed_scope_ids:
            raise NotFoundError("工作区不存在或无权访问。")
        if is_personal_scope(scope_id):
            if not principal.user_id or principal.principal_type not in {"user", "pat"}:
                raise NotFoundError("工作区不存在或无权访问。")
            if scope_id != f"personal/{principal.user_id}":
                raise NotFoundError("工作区不存在或无权访问。")
            with self._uow() as uow:
                p_scope = uow.scopes.get_scope(scope_id)
            if p_scope is None:
                raise NotFoundError("工作区不存在或无权访问。")
            return {"scope": p_scope, "effective_tier": "PERSONAL"}

        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("工作区不存在或无权访问。")
            if principal.user_id:
                if uow.scopes.get_member(scope_id, principal.user_id) is None:
                    raise NotFoundError("工作区不存在或无权访问。")
            elif principal.allowed_scope_ids is None:
                raise NotFoundError("工作区不存在或无权访问。")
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
        if not principal.user_id:
            raise ValidationError("需要登录账号后才能创建工作区。")
        if not name.strip():
            raise ValidationError("工作区名称不能为空。")
        sid = (scope_id or self._id_gen.new_id("scope")).strip()
        if is_personal_scope(sid):
            raise ValidationError("不能手动创建 personal/ 前缀的个人工作区。")

        with self._uow() as uow:
            if uow.scopes.get_scope(sid) is not None:
                raise ValidationError(f"工作区 '{sid}' 已存在。")
            if parent_scope_id and uow.scopes.get_scope(parent_scope_id) is None:
                raise NotFoundError(f"父工作区 '{parent_scope_id}' 不存在。")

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
                )
            )
            uow.commit()
            return scope

    def list_members(self, principal: Principal, scope_id: str) -> list[ScopeMember]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
            _, is_member, links = require_scope_access(
                uow,
                principal,
                scope_id,
                write=False,
                not_found_message=f"工作区 '{scope_id}' 不存在。",
            )
            # FEDERATED strictly hides external member roster
            if not is_member and any(lk.tier == ScopeTier.FEDERATED for lk in links):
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
        ensure_permission(principal, "scopes:admin")
        clean_name = display_name.strip()
        if not clean_name:
            raise ValidationError("成员名称不能为空。")

        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                not_found_message=f"工作区 '{scope_id}' 不存在。",
            )
            self._enforce_member_limit(uow, scope_id)

            existing = uow.scopes.list_members(scope_id)
            aliases = [a.strip() for a in (unique_aliases or []) if a.strip()]
            taken = {m.display_name.lower() for m in existing}
            for m in existing:
                taken.update(a.lower() for a in m.unique_aliases)
            if clean_name.lower() in taken or any(a.lower() in taken for a in aliases):
                raise ValidationError("当前工作区内成员名称或别名不能重复。")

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
    ) -> tuple[ScopeMember, int, list[DomainEvent]]:
        """Pull an existing registered account directly into a workspace (with optional SHADOW takeover)."""
        ensure_permission(principal, "scopes:admin")
        if is_personal_scope(scope_id):
            raise ValidationError("不能向个人私事添加外部成员。")
        clean_username = normalize_handle(target_username)
        clean_uid = (target_user_id or "").strip()
        if not clean_username and not clean_uid:
            raise ValidationError("请指定目标成员的账号 ID（@handle）。")

        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                not_found_message=f"工作区 '{scope_id}' 不存在。",
            )

            target = (
                uow.users.get_by_username(clean_username)
                if clean_username
                else uow.users.get_by_id(clean_uid)
            )
            if target is None or target.is_disabled:
                raise NotFoundError("目标注册账号不存在或已被禁用。")

            existing_self = uow.scopes.get_member(scope_id, target.user_id)
            if existing_self is not None and existing_self.status == MemberStatus.ACTIVE:
                raise ValidationError(f"「{target.display_name}」已在该工作区中。")

            if not claim_shadow_user_id:
                self._enforce_member_limit(uow, scope_id)

            reclaimed_count = 0
            merged_aliases: list[str] = []
            for raw_alias in unique_aliases or []:
                cleaned_a = raw_alias.strip()
                if cleaned_a and cleaned_a not in merged_aliases:
                    merged_aliases.append(cleaned_a)

            if claim_shadow_user_id:
                shadow_m = uow.scopes.get_member(scope_id, claim_shadow_user_id)
                if shadow_m is None or shadow_m.status != MemberStatus.SHADOW:
                    raise ValidationError("所选成员不是当前工作区的待认领成员。")
                for sa in shadow_m.unique_aliases:
                    if sa.strip() and sa.strip() not in merged_aliases:
                        merged_aliases.append(sa.strip())
                reclaimed_count = self._reclaim_shadow_references(
                    uow, scope_id, shadow_m.user_id, target.user_id
                )

            existing_others = [m for m in uow.scopes.list_members(scope_id) if m.user_id != target.user_id]
            taken_aliases = {a.lower() for m in existing_others for a in m.unique_aliases}
            if any(a.lower() in taken_aliases for a in merged_aliases):
                raise ValidationError("别名与工作区内已有成员冲突。")

            member = ScopeMember(
                scope_id=scope_id,
                user_id=target.user_id,
                display_name=target.display_name,
                unique_aliases=merged_aliases,
                status=MemberStatus.ACTIVE,
                role="MEMBER",
                username=target.username,
            )
            uow.scopes.save_member(member)

            event = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="member.shadow_promoted" if claim_shadow_user_id else "member.added",
                scope_id=scope_id,
                actor_id=principal.user_id or target.user_id,
                target_user_ids=(target.user_id,),
                payload={
                    "scope_id": scope_id,
                    "user_id": target.user_id,
                    "shadow_user_id": claim_shadow_user_id,
                    "reclaimed_tasks": reclaimed_count,
                },
            )
            uow.commit()
            return member, reclaimed_count, [event]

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

    def create_invite(
        self,
        principal: Principal,
        scope_id: str,
        *,
        shadow_user_id: str | None = None,
        expires_days: int = 7,
    ) -> tuple[ScopeInvite, str]:
        ensure_permission(principal, "scopes:admin")
        if not principal.user_id:
            raise ValidationError("需要用户身份创建邀请。")

        with self._uow() as uow:
            uow.scopes.lock_scope(scope_id)
            require_scope_access(
                uow,
                principal,
                scope_id,
                write=True,
                not_found_message=f"工作区 '{scope_id}' 不存在。",
            )

            if shadow_user_id is not None:
                m = uow.scopes.get_member(scope_id, shadow_user_id)
                if m is None or m.status != MemberStatus.SHADOW:
                    raise ValidationError("所选成员不是当前工作区的待认领成员。")

            now = self._clock.now()
            raw_code = generate_raw_token("oc_inv_")
            inv = ScopeInvite(
                invite_code_hash=hash_token_sha256(raw_code),
                scope_id=scope_id,
                created_by=principal.user_id,
                shadow_user_id=shadow_user_id,
                expires_at=now + timedelta(days=expires_days),
            )
            uow.scopes.save_invite(inv)
            uow.commit()
            return inv, raw_code

    def preview_invite(self, raw_code: str) -> dict[str, object]:
        """Public read-only validation of an invite link before consuming it."""
        code_hash = hash_token_sha256(raw_code.strip())
        now = self._clock.now()
        with self._uow() as uow:
            inv = uow.scopes.get_invite(code_hash)
            if inv is None or inv.accepted_at is not None or inv.expires_at <= now:
                raise NotFoundError("邀请链接无效或已过期。")
            scope = uow.scopes.get_scope(inv.scope_id)
            if scope is None:
                raise NotFoundError("邀请对应的工作区已不存在。")
            inviter = uow.users.get_by_id(inv.created_by)
            shadow_m = (
                uow.scopes.get_member(inv.scope_id, inv.shadow_user_id)
                if inv.shadow_user_id
                else None
            )
            shadow_tasks = (
                [
                    t
                    for t in uow.tasks.list_tasks_in_scope(inv.scope_id, include_done=False)
                    if shadow_m is not None
                    and shadow_m.status == MemberStatus.SHADOW
                    and t.assignee_id == shadow_m.user_id
                ]
                if shadow_m is not None
                else []
            )
            return {
                "scope_id": scope.scope_id,
                "scope_name": scope.name,
                "inviter_name": inviter.display_name if inviter else "团队成员",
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
                "expires_at": inv.expires_at.isoformat(),
            }

    def accept_invite(self, principal: Principal, raw_code: str) -> tuple[dict[str, object], list[DomainEvent]]:
        if not principal.user_id:
            raise ValidationError("需要已登录用户接受邀请。")
        code_hash = hash_token_sha256(raw_code.strip())
        now = self._clock.now()
        with self._uow() as pre_uow:
            pre_inv = pre_uow.scopes.get_invite(code_hash)
            if pre_inv is None or pre_inv.accepted_at is not None or pre_inv.expires_at <= now:
                raise NotFoundError("邀请链接无效或已过期。")
            target_scope_id = pre_inv.scope_id

        with self._uow() as uow:
            uow.scopes.lock_scope(target_scope_id)
            inv = uow.scopes.get_invite(code_hash)
            if inv is None or inv.accepted_at is not None or inv.expires_at <= now:
                raise NotFoundError("邀请链接无效或已过期。")

            user = uow.users.get_by_id(principal.user_id)
            if user is None:
                raise NotFoundError("用户不存在。")

            shadow_m = (
                uow.scopes.get_member(inv.scope_id, inv.shadow_user_id)
                if inv.shadow_user_id
                else None
            )
            claiming_active_shadow = shadow_m is not None and shadow_m.status == MemberStatus.SHADOW
            already_member = uow.scopes.get_member(inv.scope_id, user.user_id) is not None
            if not claiming_active_shadow and not already_member:
                self._enforce_member_limit(uow, inv.scope_id)

            reclaimed_count = 0
            if claiming_active_shadow and shadow_m is not None:
                reclaimed_count = self._reclaim_shadow_references(
                    uow, inv.scope_id, shadow_m.user_id, user.user_id
                )
                uow.scopes.save_member(
                    ScopeMember(
                        scope_id=inv.scope_id,
                        user_id=user.user_id,
                        display_name=shadow_m.display_name,
                        unique_aliases=shadow_m.unique_aliases,
                        status=MemberStatus.ACTIVE,
                        role=shadow_m.role,
                        username=user.username,
                    )
                )
            if uow.scopes.get_member(inv.scope_id, user.user_id) is None:
                uow.scopes.save_member(
                    ScopeMember(
                        scope_id=inv.scope_id,
                        user_id=user.user_id,
                        display_name=user.display_name,
                        unique_aliases=[],
                        status=MemberStatus.ACTIVE,
                        role="MEMBER",
                    )
                )

            inv.accepted_by_user_id = user.user_id
            inv.accepted_at = now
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
            uow.commit()
            return {
                "scope_id": inv.scope_id,
                "user_id": user.user_id,
                "reclaimed_tasks": reclaimed_count,
            }, [event]

    def set_scope_link(
        self,
        principal: Principal,
        *,
        source_scope_id: str,
        target_scope_id: str,
        tier: ScopeTier,
    ) -> ScopeLink:
        ensure_permission(principal, "scopes:admin")
        if source_scope_id == target_scope_id:
            raise ValidationError("不能与自身建立跨工作区关联。")
        with self._uow() as uow:
            if uow.scopes.get_scope(source_scope_id) is None or uow.scopes.get_scope(target_scope_id) is None:
                raise NotFoundError("源工作区或目标工作区不存在。")
            require_scope_access(uow, principal, source_scope_id, write=True, require_exists=False)
            link = ScopeLink(
                source_scope_id=source_scope_id,
                target_scope_id=target_scope_id,
                tier=tier,
            )
            uow.scopes.save_link(link)
            uow.commit()
            return link

    def list_links(self, principal: Principal, scope_id: str) -> list[ScopeLink]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=False)
            return uow.scopes.list_links(scope_id)

    def get_scope(self, scope_id: str) -> Scope | None:
        with self._uow() as uow:
            return uow.scopes.get_scope(scope_id)

    def list_active_member_ids(self, principal: Principal, scope_id: str) -> set[str]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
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
        ensure_permission(principal, "scopes:admin")
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("工作区不存在。")
            actor_member = (
                uow.scopes.get_member(scope_id, principal.user_id) if principal.user_id is not None else None
            )
            ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)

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
                    raise ValidationError("个人私事不支持设置团队成员权限策略。")
                if not can_manage_scope_governance(actor_member):
                    raise ForbiddenScopeError("只有工作区所有者或管理员可以调整团队权限策略。")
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
                scope.liaison_user_id = liaison_user_id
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

    def update_scope(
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
    ) -> Scope:
        scope, _ = self.update_scope_with_events(
            principal,
            scope_id,
            name=name,
            liaison_user_id=liaison_user_id,
            accent_color=accent_color,
            default_work_preset=default_work_preset,
            governance_mode=governance_mode,
            allow_subordinate_direct_decline=allow_subordinate_direct_decline,
            allow_member_assign_others=allow_member_assign_others,
            allow_subordinate_cancel_superior_task=allow_subordinate_cancel_superior_task,
        )
        return scope

    def update_member_role(
        self,
        principal: Principal,
        scope_id: str,
        target_user_id: str,
        new_role: ScopeRole,
    ) -> tuple[ScopeMember, list[DomainEvent]]:
        ensure_permission(principal, "scopes:admin")
        if is_personal_scope(scope_id):
            raise ValidationError("个人私事不支持调整成员角色。")
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("工作区不存在。")
            actor_member = (
                uow.scopes.get_member(scope_id, principal.user_id) if principal.user_id is not None else None
            )
            ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)
            members = uow.scopes.list_members(scope_id)
            target_member = next((m for m in members if m.user_id == target_user_id), None)
            if target_member is None:
                raise NotFoundError("成员不在当前工作区中。")

            owner_count = sum(1 for m in members if m.role == "OWNER")
            allowed, error_kind, reason = evaluate_member_role_change(
                actor_member=actor_member,
                target_member=target_member,
                new_role=new_role,
                owner_count=owner_count,
            )
            if not allowed:
                if error_kind == "sole_owner":
                    raise ValidationError(reason or "无法修改角色。")
                raise ForbiddenScopeError(reason or "无权修改该成员角色。")

            if target_member.role == new_role:
                return target_member, []

            target_member.role = new_role
            uow.scopes.save_member(target_member)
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
        ensure_permission(principal, "tasks:write")
        if not principal.user_id:
            raise ValidationError("需要用户身份才能执行成员管理。")
        if is_personal_scope(scope_id):
            raise ForbiddenScopeError("个人空间不支持移除或退出成员。")

        now = self._clock.now()
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("工作区不存在。")
            members = uow.scopes.list_members(scope_id)
            actor_member = next((m for m in members if m.user_id == principal.user_id), None)
            ensure_scope_access(principal, scope_id, is_member=actor_member is not None, write=True)

            target_member = next((m for m in members if m.user_id == member_user_id), None)
            if target_member is None:
                raise NotFoundError("成员不在当前工作区中。")

            is_self = member_user_id == principal.user_id
            owner_count = sum(1 for m in members if m.role == "OWNER")
            if not is_self:
                if actor_member is None or actor_member.role not in {"OWNER", "ADMIN"}:
                    raise ForbiddenScopeError("仅所有者或负责人可移除其他成员。")
                if actor_member.role == "ADMIN" and target_member.role != "MEMBER":
                    raise ForbiddenScopeError("负责人仅可移除普通成员。")
            if target_member.role == "OWNER" and owner_count <= 1:
                raise ValidationError("工作区至少需要保留一位所有者，请先移交所有权后再退出。")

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
                },
            )
            uow.commit()
            return (
                {
                    "removed": True,
                    "scope_id": scope_id,
                    "user_id": member_user_id,
                    "unassigned_tasks": unassigned_count,
                },
                [ev],
            )
