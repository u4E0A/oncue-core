"""CanonicalFact service: zero-LLM value sync and reverse-indexed semantic change alerts."""

from __future__ import annotations

from typing import Any, Literal

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.models import CanonicalFact, DomainEvent, Principal, TaskCard
from oncue.domain.ports import Clock, EventPublishFn, IdGenerator, UnitOfWork
from oncue.domain.rules.privacy import ensure_permission, ensure_scope_access
from oncue.domain.services.common import emit_domain_event, get_parent_scope_chain, member_scope_ids_for_shared_links


class FactService:
    def __init__(
        self,
        uow_factory: object,
        clock: Clock,
        id_gen: IdGenerator,
        publish_events: EventPublishFn | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._clock = clock
        self._id_gen = id_gen
        self._publish = publish_events

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def list_facts(self, principal: Principal, scope_id: str) -> list[CanonicalFact]:
        ensure_permission(principal, "facts:read")
        with self._uow() as uow:
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            links = uow.scopes.list_links(scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_scope_access(
                principal, scope_id, is_member=is_member, links=links, member_scope_ids=member_scope_ids, write=False
            )
            parents = get_parent_scope_chain(uow, scope_id)
            return uow.facts.list_facts_in_scope(scope_id, include_parent_scopes=parents)

    def list_all_my_facts(self, principal: Principal) -> list[dict[str, Any]]:
        ensure_permission(principal, "facts:read")
        if not principal.user_id:
            return []
        with self._uow() as uow:
            scopes = uow.scopes.list_scopes_for_user(principal.user_id)
            scope_ids = [s.scope_id for s in scopes if not s.scope_id.startswith("personal/")]
            for s in scopes:
                scope_ids.extend(get_parent_scope_chain(uow, s.scope_id))
            facts = uow.facts.list_all_accessible_facts(list(dict.fromkeys(scope_ids)))
            out: list[dict[str, Any]] = []
            for f in facts:
                refs = uow.tasks.list_tasks_referencing_fact(f.fact_id, include_done=False)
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
            raise ValidationError("公共事实的 label、definition 与 value 均不能为空。")
        fid = fact_id or self._id_gen.new_id("fact")

        with self._uow() as uow:
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            ensure_scope_access(principal, scope_id, is_member=is_member, write=True)
            if uow.facts.get_fact(fid) is not None:
                raise ValidationError(f"公共事实 '{fid}' 已存在。")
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
                raise NotFoundError("公共事实不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(fact.scope_id, principal.user_id) is not None
            )
            ensure_scope_access(principal, fact.scope_id, is_member=is_member, write=True)

            prev_version = fact.version
            if label is not None and label.strip():
                fact.label = label.strip()[:40]

            refs = uow.tasks.list_tasks_referencing_fact(fact_id, include_done=False)
            affected_ids = [t.task_id for t in refs]
            affected_assignees = tuple({t.assignee_id for t in refs if t.assignee_id != "UNASSIGNED"})

            if update_mode == "value_only":
                if value is None or not value.strip():
                    raise ValidationError("value_only 模式必须提供新的 value。")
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
                    raise ValidationError("semantic_definition 模式必须提供新的 definition。")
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
                raise NotFoundError("公共事实不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(fact.scope_id, principal.user_id) is not None
            )
            links = uow.scopes.list_links(fact.scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_scope_access(
                principal,
                fact.scope_id,
                is_member=is_member,
                links=links,
                member_scope_ids=member_scope_ids,
                write=False,
            )
            tasks = uow.tasks.list_tasks_referencing_fact(fact_id, include_done=True)
            visible: list[TaskCard] = []
            for t in tasks:
                t_member = (
                    principal.user_id is not None and uow.scopes.get_member(t.scope_id, principal.user_id) is not None
                )
                if t_member or t.scope_id == fact.scope_id:
                    visible.append(t)
            return visible

    def ack_semantic_change(
        self, principal: Principal, task_id: str, fact_id: str
    ) -> tuple[TaskCard, list[DomainEvent]]:
        ensure_permission(principal, "tasks:act")
        with self._uow() as uow:
            task = uow.tasks.get_task(task_id)
            fact = uow.facts.get_fact(fact_id)
            if task is None or fact is None:
                raise NotFoundError("任务或公共事实不存在。")
            is_member = (
                principal.user_id is not None and uow.scopes.get_member(task.scope_id, principal.user_id) is not None
            )
            ensure_scope_access(principal, task.scope_id, is_member=is_member, write=True)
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
