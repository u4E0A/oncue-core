"""CanonicalFact service: zero-LLM value sync and reverse-indexed semantic change alerts."""

from __future__ import annotations

from typing import Any, Literal

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import CanonicalFact, DomainEvent, Principal, TaskCard
from oncue.domain.ports import Clock, EventPublishFn, IdGenerator, UnitOfWork, UoWFactory
from oncue.domain.rules.privacy import ensure_permission
from oncue.domain.services.common import (
    emit_domain_event,
    get_parent_scope_chain,
    require_scope_access,
)


class FactService:
    def __init__(
        self,
        uow_factory: UoWFactory,
        clock: Clock,
        id_gen: IdGenerator,
        publish_events: EventPublishFn | None = None,
    ) -> None:
        del publish_events
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock
        self._id_gen = id_gen

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def list_facts(self, principal: Principal, scope_id: str) -> list[CanonicalFact]:
        ensure_permission(principal, "facts:read", scope_id=scope_id)
        with self._uow() as uow:
            require_scope_access(uow, principal, scope_id, write=False, require_exists=False)
            parents = get_parent_scope_chain(uow, scope_id)
            if principal.principal_type == "bot" or principal.allowed_scope_ids is not None:
                allowed = principal.allowed_scope_ids or frozenset()
                parents = [p for p in parents if p in allowed and principal.has_perm("facts:read", scope_id=p)]
            return uow.facts.list_facts_in_scope(scope_id, include_parent_scopes=parents)

    @staticmethod
    def _is_task_ref_visible(
        uow: UnitOfWork,
        principal: Principal,
        fact_scope_id: str,
        t_item: TaskCard,
    ) -> bool:
        if not principal.has_perm("facts:read", scope_id=t_item.scope_id):
            return False
        if principal.principal_type == "bot":
            if principal.allowed_scope_ids is None or t_item.scope_id not in principal.allowed_scope_ids:
                return False
            if principal.bot_scope_grants is not None:
                grant = principal.bot_scope_grants.get(t_item.scope_id)
                if grant is None or grant.status != "active":
                    return False
        elif principal.allowed_scope_ids is not None and t_item.scope_id not in principal.allowed_scope_ids:
            return False
        t_member = (
            principal.user_id is not None
            and uow.scopes.get_member(t_item.scope_id, principal.user_id) is not None
        )
        return bool(t_member or t_item.scope_id == fact_scope_id)

    def list_all_my_facts(self, principal: Principal) -> list[dict[str, Any]]:
        ensure_permission(principal, "facts:read")
        if principal.principal_type == "bot" and principal.bot_kind != "personal":
            return []
        if not principal.user_id:
            return []
        personal_sid = f"personal/{principal.user_id}"
        with self._uow() as uow:
            if principal.principal_type == "bot":
                allowed = principal.allowed_scope_ids or frozenset()
                scope_ids = [
                    sid
                    for sid in allowed
                    if (not sid.startswith("personal/") or sid == personal_sid)
                    and principal.has_perm("facts:read", scope_id=sid)
                ]
            else:
                scopes = uow.scopes.list_scopes_for_user(principal.user_id)
                scope_ids = [personal_sid, *(s.scope_id for s in scopes)]
                for s in scopes:
                    scope_ids.extend(get_parent_scope_chain(uow, s.scope_id))
                if principal.allowed_scope_ids is not None:
                    scope_ids = [sid for sid in scope_ids if sid in principal.allowed_scope_ids]
                scope_ids = [sid for sid in scope_ids if principal.has_perm("facts:read", scope_id=sid)]
            facts = uow.facts.list_all_accessible_facts(list(dict.fromkeys(scope_ids)))
            out: list[dict[str, Any]] = []
            for f in facts:
                refs = [
                    t_item
                    for t_item in uow.tasks.list_tasks_referencing_fact(f.fact_id, include_done=True)
                    if self._is_task_ref_visible(uow, principal, f.scope_id, t_item)
                ]
                out.append({"fact": f, "reference_count": len(refs)})
            return out

    def create_fact(
        self,
        principal: Principal,
        scope_id: str,
        *,
        label: str,
        definition: str,
        value: str,
        fact_id: str | None = None,
        extensions: dict[str, dict[str, Any]] | None = None,
    ) -> tuple[CanonicalFact, list[DomainEvent]]:
        ensure_permission(principal, "facts:write")
        if not label.strip() or not definition.strip() or not value.strip():
            raise ValidationError(t("fact.fields_required"))
        fid = fact_id or self._id_gen.new_id("fact")

        with self._uow() as uow:
            ensure_permission(principal, "facts:write", scope_id=scope_id)
            require_scope_access(uow, principal, scope_id, write=True, require_exists=False)
            scope_obj = uow.scopes.get_scope(scope_id)
            if scope_obj is not None and scope_obj.organization_id:
                org_obj = uow.organizations.get(scope_obj.organization_id)
                if org_obj is None or org_obj.status != "active":
                    raise ValidationError(t("org.archived_readonly"))
            if uow.facts.get_fact(fid) is not None:
                raise ValidationError(t("fact.already_exists", fact_id=fid))
            fact = CanonicalFact(
                fact_id=fid,
                scope_id=scope_id,
                label=label.strip()[:40],
                definition=definition.strip()[:240],
                value=value.strip(),
                version=1,
                semantic_version=1,
                extensions=extensions or {},
                updated_at=self._clock.now(),
            )
            uow.facts.save_fact(fact)
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="fact.created",
                scope_id=scope_id,
                actor_id=principal.user_id,
                target_user_ids=(),
                payload={"fact_id": fid, "label": fact.label, "version": fact.version},
            )
            uow.commit()
            return fact, [evt]

    def update_fact(
        self,
        principal: Principal,
        fact_id: str,
        *,
        update_mode: Literal["value_only", "semantic_definition"],
        value: str | None = None,
        definition: str | None = None,
        label: str | None = None,
        expected_version: int | None = None,
    ) -> tuple[CanonicalFact, list[str], list[DomainEvent]]:
        ensure_permission(principal, "facts:write")
        with self._uow() as uow:
            fact = uow.facts.get_fact(fact_id)
            if fact is None:
                raise NotFoundError(t("fact.not_found"))
            ensure_permission(principal, "facts:write", scope_id=fact.scope_id)
            require_scope_access(uow, principal, fact.scope_id, write=True, require_exists=False)
            scope_obj = uow.scopes.get_scope(fact.scope_id)
            if scope_obj is not None and scope_obj.organization_id:
                org_obj = uow.organizations.get(scope_obj.organization_id)
                if org_obj is None or org_obj.status != "active":
                    raise ValidationError(t("org.archived_readonly"))

            prev_version = fact.version
            if label is not None and label.strip():
                fact.label = label.strip()[:40]

            refs = uow.tasks.list_tasks_referencing_fact(fact_id, include_done=False)
            affected_ids = [t_item.task_id for t_item in refs]
            affected_assignees = tuple({t_item.assignee_id for t_item in refs if t_item.assignee_id != "UNASSIGNED"})

            if update_mode == "value_only":
                if value is None or not value.strip():
                    raise ValidationError(t("fact.value_required"))
                fact.value = value.strip()
                fact.version += 1
                fact.updated_at = self._clock.now()
                uow.facts.save_fact(fact, expected_version=expected_version or prev_version)
                evt = emit_domain_event(
                    uow,
                    self._id_gen,
                    self._clock,
                    event_type="fact.value_updated",
                    scope_id=fact.scope_id,
                    actor_id=principal.user_id,
                    target_user_ids=affected_assignees,
                    payload={
                        "fact_id": fact.fact_id,
                        "version": fact.version,
                        "affected_task_ids": affected_ids,
                    },
                )
            else:
                if definition is None or not definition.strip():
                    raise ValidationError(t("fact.definition_required"))
                fact.definition = definition.strip()[:240]
                if value is not None and value.strip():
                    fact.value = value.strip()
                fact.version += 1
                fact.semantic_version += 1
                fact.updated_at = self._clock.now()
                uow.facts.save_fact(fact, expected_version=expected_version or prev_version)
                evt = emit_domain_event(
                    uow,
                    self._id_gen,
                    self._clock,
                    event_type="fact.definition_changed",
                    scope_id=fact.scope_id,
                    actor_id=principal.user_id,
                    target_user_ids=affected_assignees,
                    payload={
                        "fact_id": fact.fact_id,
                        "version": fact.version,
                        "semantic_version": fact.semantic_version,
                        "affected_task_ids": affected_ids,
                    },
                )
            uow.commit()
            return fact, affected_ids, [evt]

    def list_references(self, principal: Principal, fact_id: str) -> list[TaskCard]:
        ensure_permission(principal, "facts:read")
        with self._uow() as uow:
            fact = uow.facts.get_fact(fact_id)
            if fact is None:
                raise NotFoundError(t("fact.not_found"))
            ensure_permission(principal, "facts:read", scope_id=fact.scope_id)
            require_scope_access(uow, principal, fact.scope_id, write=False, require_exists=False)
            tasks = uow.tasks.list_tasks_referencing_fact(fact_id, include_done=True)
            visible = [
                t_item
                for t_item in tasks
                if self._is_task_ref_visible(uow, principal, fact.scope_id, t_item)
            ]
            return visible

    def ack_semantic_change(
        self, principal: Principal, task_id: str, fact_id: str
    ) -> tuple[TaskCard, list[DomainEvent]]:
        ensure_permission(principal, "tasks:act")
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            fact = uow.facts.get_fact(fact_id)
            if task is None or fact is None:
                raise NotFoundError(t("fact.task_or_fact_missing"))
            ensure_permission(principal, "tasks:act", scope_id=task.scope_id)
            require_scope_access(uow, principal, task.scope_id, write=True, require_exists=False)
            prev_ver = task.version
            task.fact_ack_versions[fact_id] = fact.semantic_version
            task.version += 1
            task.updated_at = self._clock.now()
            uow.tasks.update_task(task, expected_version=prev_ver)
            evt = emit_domain_event(
                uow,
                self._id_gen,
                self._clock,
                event_type="fact.semantic_ack",
                scope_id=task.scope_id,
                actor_id=principal.user_id,
                target_user_ids=(task.assignee_id,),
                payload={"task_id": task_id, "fact_id": fact_id, "semantic_version": fact.semantic_version},
            )
            uow.commit()
            return task, [evt]
