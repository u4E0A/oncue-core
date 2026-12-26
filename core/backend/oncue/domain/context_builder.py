"""Deterministic ContextBuilder: enforces 3-tier scope isolation, Bot grant intersection, and <=2K token budget."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from oncue.domain.models import (
    CanonicalFact,
    Principal,
    ScopeMember,
    ScopeTier,
    TaskCard,
    TaskState,
)
from oncue.domain.ports import UnitOfWork
from oncue.domain.rules.privacy import ensure_scope_access, is_personal_scope


@dataclass(frozen=True, slots=True)
class BuiltContext:
    scope_id: str
    tier_summary: str
    allowed_member_ids: tuple[str, ...]
    members: tuple[dict[str, Any], ...]
    facts: tuple[dict[str, Any], ...]
    hot_tasks: tuple[dict[str, Any], ...]
    estimated_tokens: int


def _estimate_tokens(text: str) -> int:
    # Conservative mixed CJK/ASCII estimator (~1.8 chars per token)
    return max(1, int(len(text) / 1.8))


class ContextBuilder:
    """Pure deterministic builder strictly bounding LLM input size and isolation scope."""

    MAX_BUDGET_TOKENS = 2000

    def build_for_scope(
        self,
        uow: UnitOfWork,
        principal: Principal,
        scope_id: str,
    ) -> BuiltContext:
        is_bot = principal.principal_type == "bot"
        granted_scopes: frozenset[str] | None = principal.allowed_scope_ids

        if is_personal_scope(scope_id):
            ensure_scope_access(principal, scope_id, is_member=True, write=False)
            hot = [t for t in uow.tasks.list_tasks_in_scope(scope_id, include_done=False) if t.state != TaskState.DONE]
            member_id = principal.user_id or "UNASSIGNED"
            members = ({"user_id": member_id, "display_name": "本人", "aliases": ["我"]},)
            return self._pack(
                scope_id=scope_id,
                tier_summary="PERSONAL",
                allowed_member_ids=(member_id,),
                members=members,
                facts=[],
                hot_tasks=hot,
            )

        scope = uow.scopes.get_scope(scope_id)
        if scope is None:
            ensure_scope_access(principal, scope_id, is_member=False, write=False)
        is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
        links = uow.scopes.list_links(scope_id)
        member_scope_ids = (
            {s.scope_id for s in uow.scopes.list_scopes_for_user(principal.user_id)}
            if (not is_member and not is_bot and links and principal.user_id)
            else None
        )
        ensure_scope_access(
            principal, scope_id, is_member=is_member, links=links, member_scope_ids=member_scope_ids, write=False
        )

        members_list: list[ScopeMember] = list(uow.scopes.list_members(scope_id))
        fact_scope_ids: list[str] = [scope_id]
        hot_tasks: list[TaskCard] = list(uow.tasks.list_tasks_in_scope(scope_id, include_done=False))

        # Traverse parent chain for SCOPED public facts inheritance.
        # For Bots and scope-pinned tokens, ONLY include parents explicitly granted to this principal.
        parent_scopes: list[str] = []
        cursor_parent = scope.parent_scope_id if scope else None
        visited_parents: set[str] = set()
        while cursor_parent and cursor_parent not in visited_parents:
            visited_parents.add(cursor_parent)
            if granted_scopes is None or cursor_parent in granted_scopes:
                parent_scopes.append(cursor_parent)
            p_scope = uow.scopes.get_scope(cursor_parent)
            cursor_parent = p_scope.parent_scope_id if p_scope else None

        shared_peer_ids = [
            (link.target_scope_id if link.source_scope_id == scope_id else link.source_scope_id)
            for link in links
            if link.tier == ScopeTier.SHARED
        ]
        # Never expand SHARED peers beyond a Bot's or pinned token's explicit scope grant intersection.
        if is_bot or granted_scopes is not None:
            shared_peer_ids = [
                pid for pid in shared_peer_ids if granted_scopes is not None and pid in granted_scopes
            ]

        scoped_peer_ids = [
            (link.target_scope_id if link.source_scope_id == scope_id else link.source_scope_id)
            for link in links
            if link.tier == ScopeTier.SCOPED
        ]
        has_federated = any(link.tier == ScopeTier.FEDERATED for link in links)

        for peer_id in shared_peer_ids:
            members_list.extend(uow.scopes.list_members(peer_id))
            fact_scope_ids.append(peer_id)
            hot_tasks.extend(uow.tasks.list_tasks_in_scope(peer_id, include_done=False))

        # SCOPED peers: only expose sibling liaison user (never sibling members or internal tasks)
        extra_liaisons: list[dict[str, Any]] = []
        for peer_id in scoped_peer_ids:
            peer = uow.scopes.get_scope(peer_id)
            if peer and peer.liaison_user_id:
                m = uow.scopes.get_member(peer_id, peer.liaison_user_id)
                extra_liaisons.append(
                    {
                        "user_id": peer.liaison_user_id,
                        "display_name": m.display_name if m else peer.liaison_user_id,
                        "aliases": [f"{peer.name}接口人"],
                        "is_external_liaison": True,
                    }
                )

        # FEDERATED: strictly forbid loading external organization personnel or facts
        seen_members: dict[str, dict[str, Any]] = {}
        for m in members_list:
            aliases = [a for a in m.unique_aliases if a.strip() and a.strip() != "我"]
            seen_members[m.user_id] = {
                "user_id": m.user_id,
                "username": m.username,
                "display_name": m.display_name,
                "aliases": aliases,
                "status": m.status.value,
            }
        for l_entry in extra_liaisons:
            seen_members.setdefault(l_entry["user_id"], l_entry)

        facts: list[CanonicalFact] = []
        seen_fact_ids: set[str] = set()
        for fsid in fact_scope_ids:
            for fact in uow.facts.list_facts_in_scope(fsid, include_parent_scopes=parent_scopes):
                if fact.fact_id not in seen_fact_ids:
                    seen_fact_ids.add(fact.fact_id)
                    facts.append(fact)

        tier_desc = "FEDERATED_ISOLATED" if has_federated else ("SCOPED" if scoped_peer_ids else "SHARED")
        return self._pack(
            scope_id=scope_id,
            tier_summary=tier_desc,
            allowed_member_ids=tuple(seen_members.keys()),
            members=tuple(seen_members.values()),
            facts=facts,
            hot_tasks=[t for t in hot_tasks if t.state != TaskState.DONE],
        )

    def _pack(
        self,
        *,
        scope_id: str,
        tier_summary: str,
        allowed_member_ids: tuple[str, ...],
        members: tuple[dict[str, Any], ...],
        facts: list[CanonicalFact],
        hot_tasks: list[TaskCard],
    ) -> BuiltContext:
        fact_dicts = tuple(
            {
                "fact_id": f.fact_id,
                "label": f.label,
                "definition": f.definition,
                "value": f.value,
            }
            for f in facts[:20]
        )

        used_tokens = _estimate_tokens(str(members) + str(fact_dicts))
        packed_tasks: list[dict[str, Any]] = []
        sorted_tasks = sorted(
            hot_tasks,
            key=lambda t: (
                0 if t.due_at is not None else 1,
                t.due_at.isoformat() if t.due_at else "",
                t.task_id,
            ),
        )
        for t in sorted_tasks:
            item = {
                "task_id": t.task_id,
                "title": t.title,
                "state": t.state.value,
                "assignee_id": t.assignee_id,
                "due_at": t.due_at.isoformat() if t.due_at else None,
                "depends_on": t.depends_on,
            }
            cost = _estimate_tokens(str(item))
            if used_tokens + cost > self.MAX_BUDGET_TOKENS:
                break
            packed_tasks.append(item)
            used_tokens += cost

        return BuiltContext(
            scope_id=scope_id,
            tier_summary=tier_summary,
            allowed_member_ids=allowed_member_ids,
            members=members,
            facts=fact_dicts,
            hot_tasks=tuple(packed_tasks),
            estimated_tokens=used_tokens,
        )
