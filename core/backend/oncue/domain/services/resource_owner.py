"""Core resource ownership helpers shared by Scope, Attachment, Org, and AI quota services."""

from __future__ import annotations

from oncue.domain.errors import ForbiddenScopeError
from oncue.domain.i18n import t
from oncue.domain.models import Principal, SubjectType
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.privacy import is_personal_scope, personal_scope_owner


def resolve_scope_resource_owner(
    uow: UnitOfWork,
    scope_id: str | None,
    *,
    principal: Principal | None = None,
    fallback_user_id: str | None = None,
) -> tuple[SubjectType, str | None]:
    """Resolve canonical `(resource_owner_type, resource_owner_id)` for a workspace operation.

    Rules:
    - Personal space (`personal/{uid}`): always `("user", uid)`.
    - Organization-managed workspace (`scope.organization_id` set): always `("organization", org_id)`.
    - Independent workspace:
      - Bot with active grant on `scope_id`: uses the grant's confirmed `(resource_owner_type, resource_owner_id)`.
      - Human / PAT: defaults to caller (`principal.user_id` or `fallback_user_id`).
    """
    if scope_id and is_personal_scope(scope_id):
        owner_uid = personal_scope_owner(scope_id)
        return ("user", owner_uid)

    if scope_id:
        scope = uow.scopes.get_scope(scope_id)
        if scope is not None and scope.organization_id:
            return ("organization", scope.organization_id)

    if (
        principal is not None
        and principal.principal_type == "bot"
        and scope_id
        and principal.bot_scope_grants is not None
    ):
        grant = principal.bot_scope_grants.get(scope_id)
        if grant is not None and grant.resource_owner_id:
            return (grant.resource_owner_type, grant.resource_owner_id)
        raise ForbiddenScopeError(
            t("privacy.bot_resource_owner_required"),
            code="RESOURCE_OWNER_REQUIRED",
        )

    uid = (principal.user_id if principal is not None else None) or fallback_user_id
    return ("user", uid)


def lock_resource_owner(uow: UnitOfWork, owner_type: SubjectType, owner_id: str) -> None:
    """Acquire a row lock on the owning user or organization."""
    if owner_type == "organization":
        uow.organizations.lock_organization(owner_id)
    else:
        uow.users.lock_user(owner_id)


def lock_resource_owner_pair(
    uow: UnitOfWork,
    owner_a: tuple[SubjectType, str],
    owner_b: tuple[SubjectType, str],
) -> None:
    """Acquire row locks on two resource owners in deterministic order to avoid deadlocks."""
    if owner_a == owner_b:
        lock_resource_owner(uow, owner_a[0], owner_a[1])
        return
    ordered = sorted([owner_a, owner_b])
    for ot, oid in ordered:
        lock_resource_owner(uow, ot, oid)
