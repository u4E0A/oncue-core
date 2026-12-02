"""Schedule aggregation, Inbox, sanitized Radar, and FTS5 search service."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from oncue.domain.errors import ForbiddenScopeError, NotFoundError
from oncue.domain.models import (
    Principal,
    RadarSnapshot,
    Scope,
    ScopeMember,
    ScopeTier,
    TaskCard,
    TaskState,
    TimeMode,
)
from oncue.domain.ports import Clock, UnitOfWork
from oncue.domain.rules.perspective import resolve_member_candidate
from oncue.domain.rules.privacy import (
    ensure_permission,
    ensure_scope_access,
    is_personal_scope,
    sanitize_time_blocks,
)
from oncue.domain.rules.suggestions import (
    build_deterministic_scope_task_suggestions,
    clamp_suggestion_checklist,
    clamp_suggestion_title,
    format_slot_label,
)
from oncue.domain.rules.time_resolver import resolve_work_window, suggest_free_slots
from oncue.domain.services.common import list_accessible_scope_ids, member_scope_ids_for_shared_links


class ScheduleService:
    def __init__(self, uow_factory: object, clock: Clock) -> None:
        self._uow_factory = uow_factory
        self._clock = clock

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()  # type: ignore[operator, no-any-return]

    def get_my_schedule(
        self,
        principal: Principal,
        *,
        scope_id: str | None = None,
        include_done: bool = False,
        include_flex: bool = True,
    ) -> dict[str, Any]:
        ensure_permission(principal, "schedule:read")
        if not principal.user_id:
            raise ForbiddenScopeError("个人聚合视图需要用户身份。")
        uid = principal.user_id
        with self._uow() as uow:
            assigned = uow.tasks.list_tasks_for_assignee(uid, include_done=include_done)
            # Also include tasks assigned to SHADOW members in scopes where user is creator/owner
            scopes = uow.scopes.list_scopes_for_user(uid)
            shadow_tasks: list[TaskCard] = []
            for s in scopes:
                members = {m.user_id: m for m in uow.scopes.list_members(s.scope_id)}
                for t in uow.tasks.list_tasks_in_scope(s.scope_id, include_done=include_done):
                    m = members.get(t.assignee_id)
                    if m is not None and m.status.value == "SHADOW" and t.creator_id == uid:
                        shadow_tasks.append(t)

            merged: dict[str, TaskCard] = {t.task_id: t for t in assigned}
            for st in shadow_tasks:
                merged.setdefault(st.task_id, st)

            items = list(merged.values())
            if principal.allowed_scope_ids is not None:
                items = [t for t in items if t.scope_id in principal.allowed_scope_ids]
            if scope_id:
                items = [t for t in items if t.scope_id == scope_id]

            active_states = {
                TaskState.READY,
                TaskState.WAITING,
                TaskState.PENDING_CONFIRM,
                TaskState.CONFLICT,
                *([TaskState.DONE] if include_done else []),
            }
            scheduled = [t for t in items if t.time_mode != TimeMode.FLEXIBLE and t.state in active_states]
            flex = (
                [
                    t
                    for t in items
                    if t.time_mode == TimeMode.FLEXIBLE
                    and t.state in {TaskState.READY, TaskState.WAITING, TaskState.PENDING_CONFIRM}
                ]
                if include_flex
                else []
            )
            rebalances = uow.rebalances.list_for_user(uid)
            return {
                "scheduled_tasks": scheduled,
                "flex_tasks": flex,
                "rebalance_requests": rebalances,
            }

    def get_scope_schedule(
        self,
        principal: Principal,
        scope_id: str,
        *,
        assignee_id: str | None = None,
        include_done: bool = False,
    ) -> list[TaskCard]:
        ensure_permission(principal, "schedule:read")
        with self._uow() as uow:
            if uow.scopes.get_scope(scope_id) is None:
                raise NotFoundError("空间不存在。")
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            links = uow.scopes.list_links(scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_scope_access(
                principal, scope_id, is_member=is_member, links=links, member_scope_ids=member_scope_ids, write=False
            )
            tasks = uow.tasks.list_tasks_in_scope(scope_id, include_done=include_done)
            if not is_member and any(lk.tier == ScopeTier.FEDERATED for lk in links):
                tasks = [t for t in tasks if t.contract_bridge_id is not None]
            if assignee_id:
                tasks = [t for t in tasks if t.assignee_id == assignee_id]
            return tasks

    def get_my_inbox(self, principal: Principal) -> dict[str, Any]:
        ensure_permission(principal, "schedule:read")
        if not principal.user_id:
            raise ForbiddenScopeError("待处理视图需要用户身份。")
        uid = principal.user_id
        with self._uow() as uow:
            my_tasks = uow.tasks.list_tasks_for_assignee(uid, include_done=False)
            # Also tasks where user is pending_handoff_to
            scopes = uow.scopes.list_scopes_for_user(uid)
            for s in scopes:
                for t in uow.tasks.list_tasks_in_scope(s.scope_id, include_done=False):
                    if t.pending_handoff_to == uid and t.task_id not in {x.task_id for x in my_tasks}:
                        my_tasks.append(t)

            cancelled_notices = [t for t in my_tasks if t.state == TaskState.CANCELLED_NOTICE]
            conflicts = [t for t in my_tasks if t.state == TaskState.CONFLICT]
            pending_confirm = [
                t
                for t in my_tasks
                if t.state == TaskState.PENDING_CONFIRM
                and ((t.pending_handoff_to == uid) if t.pending_handoff_to else (t.assignee_id == uid))
            ]

            slot_requests: list[TaskCard] = []
            for s in scopes:
                for t in uow.tasks.list_tasks_in_scope(s.scope_id, include_done=False):
                    if t.creator_id == uid and any(ms.requested for ms in t.missing_slots):
                        slot_requests.append(t)

            my_rebalances = uow.rebalances.list_for_user(uid)
            team_a_approvals = uow.rebalances.list_awaiting_team_a_for_creator(uid)
            task_negotiations = uow.negotiations.list_open_inbox_for_user(uid)
            return {
                "cancelled_notices": cancelled_notices,
                "conflicts": conflicts,
                "pending_confirm": pending_confirm,
                "slot_requests": slot_requests,
                "my_rebalances": my_rebalances,
                "team_a_approvals": team_a_approvals,
                "task_negotiations": task_negotiations,
            }

    def get_member_radar(
        self,
        principal: Principal,
        scope_id: str,
        member_uid: str,
        *,
        from_at: datetime | None = None,
        to_at: datetime | None = None,
        duration_minutes: int = 60,
    ) -> RadarSnapshot:
        ensure_permission(principal, "radar:read")
        now = self._clock.now()
        start = from_at or now
        end = to_at or (start + timedelta(days=7))
        if start.tzinfo is None:
            start = start.replace(tzinfo=now.tzinfo)
        if end.tzinfo is None:
            end = end.replace(tzinfo=now.tzinfo)

        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("空间不存在。")
            is_member = principal.user_id is not None and uow.scopes.get_member(scope_id, principal.user_id) is not None
            links = uow.scopes.list_links(scope_id)
            member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
            ensure_scope_access(
                principal, scope_id, is_member=is_member, links=links, member_scope_ids=member_scope_ids, write=False
            )
            if not is_member and any(lk.tier == ScopeTier.FEDERATED for lk in links):
                raise ForbiddenScopeError("FEDERATED 外部空间严禁查询成员排期雷达。")

            target_member = uow.scopes.get_member(scope_id, member_uid)
            if target_member is None:
                if any(lk.tier == ScopeTier.FEDERATED for lk in links):
                    raise ForbiddenScopeError("FEDERATED 外部空间严禁查询外部组织成员排期雷达。")
                # Allow querying liaison of SCOPED peer
                scoped_liaison_ok = any(
                    (
                        lk.tier == ScopeTier.SCOPED
                        and (
                            peer := uow.scopes.get_scope(
                                lk.target_scope_id if lk.source_scope_id == scope_id else lk.source_scope_id
                            )
                        )
                        is not None
                        and peer.liaison_user_id == member_uid
                    )
                    for lk in links
                )
                if not scoped_liaison_ok:
                    raise NotFoundError("目标成员不属于当前空间。")

            raw_blocks = uow.availability.list_blocks_for_user(member_uid, from_at=start, to_at=end)
            sanitized = sanitize_time_blocks(raw_blocks)
            active_count = len(
                [
                    t
                    for t in uow.tasks.list_tasks_for_assignee(member_uid, include_done=False)
                    if not is_personal_scope(t.scope_id) and t.state in {TaskState.READY, TaskState.WAITING}
                ]
            )
            prefs = uow.users.get_preferences(member_uid)
            suggestions = suggest_free_slots(
                search_from=start,
                duration_minutes=duration_minutes,
                blocks=raw_blocks,
                prefs=prefs,
                scope=scope,
            )
            return RadarSnapshot(
                user_id=member_uid,
                active_task_count=active_count,
                blocks=sanitized,
                suggested_slots=suggestions,
            )

    def search(
        self,
        principal: Principal,
        query: str,
        *,
        include_archive: bool = False,
        limit: int = 20,
    ) -> dict[str, Any]:
        ensure_permission(principal, "tasks:read")
        q = query.strip()
        if not q:
            return {"tasks": [], "facts": [], "members": []}

        with self._uow() as uow:
            if principal.user_id:
                user = uow.users.get_by_id(principal.user_id)
                scope_ids = list_accessible_scope_ids(uow, user) if user else []
            else:
                scope_ids = list(principal.allowed_scope_ids or [])

            if principal.allowed_scope_ids is not None:
                scope_ids = [s for s in scope_ids if s in principal.allowed_scope_ids]
            if principal.principal_type == "bot":
                scope_ids = [s for s in scope_ids if not is_personal_scope(s)]

            tasks = uow.tasks.search_tasks(q, scope_ids, include_archive=include_archive, limit=limit)
            facts = [
                f
                for f in uow.facts.list_all_accessible_facts([s for s in scope_ids if not is_personal_scope(s)])
                if q.lower() in f.label.lower() or q.lower() in f.definition.lower() or q.lower() in f.value.lower()
            ][:10]
            seen_members: dict[str, dict[str, Any]] = {}
            q_member = q.lstrip("@").lower()
            for sid in scope_ids:
                if is_personal_scope(sid):
                    continue
                for m in uow.scopes.list_members(sid):
                    if not q_member:
                        continue
                    if (
                        q_member in m.display_name.lower()
                        or (m.username and q_member in m.username.lower())
                        or any(q_member in a.lower() for a in m.unique_aliases)
                    ):
                        seen_members.setdefault(
                            m.user_id,
                            {
                                "user_id": m.user_id,
                                "username": m.username,
                                "display_name": m.display_name,
                                "scope_id": sid,
                            },
                        )
            return {
                "tasks": tasks,
                "facts": facts,
                "members": list(seen_members.values())[:10],
            }

    def _scope_suggestion_context(
        self,
        uow: UnitOfWork,
        principal: Principal,
        scope_id: str,
        *,
        assignee_id: str | None = None,
        write: bool = False,
    ) -> dict[str, Any]:
        scope: Scope | None = uow.scopes.get_scope(scope_id)
        if scope is None:
            raise NotFoundError("空间不存在。")
        members = uow.scopes.list_members(scope_id)
        is_member = principal.user_id is not None and any(m.user_id == principal.user_id for m in members)
        links = uow.scopes.list_links(scope_id)
        member_scope_ids = member_scope_ids_for_shared_links(uow, principal, is_member=is_member, links=links)
        ensure_scope_access(
            principal,
            scope_id,
            is_member=is_member,
            links=links,
            member_scope_ids=member_scope_ids,
            write=write,
        )
        scope_tasks = uow.tasks.list_tasks_in_scope(scope_id, include_done=False)
        members_with_load: list[tuple[ScopeMember, int]] = [
            (
                m,
                sum(
                    1
                    for t in scope_tasks
                    if t.assignee_id == m.user_id and t.state != TaskState.CANCELLED_NOTICE
                ),
            )
            for m in members
        ]
        valid_ids = {m.user_id for m in members}
        target_uid = assignee_id if (assignee_id and assignee_id in valid_ids) else None
        if target_uid is None:
            target_uid = principal.user_id if (principal.user_id and principal.user_id in valid_ids) else None
        if target_uid is None and members:
            target_uid = members[0].user_id
        if target_uid is None:
            target_uid = principal.user_id or "UNASSIGNED"

        now = self._clock.now()
        if target_uid != "UNASSIGNED":
            blocks = uow.availability.list_blocks_for_user(
                target_uid,
                from_at=now,
                to_at=now + timedelta(days=7),
            )
            prefs = uow.users.get_preferences(target_uid)
            free_slots = suggest_free_slots(
                search_from=now,
                duration_minutes=60,
                blocks=blocks,
                prefs=prefs,
                scope=scope,
                max_suggestions=4,
                horizon_days=7,
            )
        else:
            free_slots = ()
        return {
            "scope": scope,
            "members": members,
            "members_with_load": members_with_load,
            "scope_tasks": scope_tasks,
            "target_uid": target_uid,
            "free_slots": free_slots,
            "now": now,
        }

    def get_scope_suggestions(
        self,
        principal: Principal,
        scope_id: str,
        *,
        assignee_id: str | None = None,
    ) -> dict[str, Any]:
        ensure_permission(principal, "tasks:read")
        with self._uow() as uow:
            ctx = self._scope_suggestion_context(
                uow, principal, scope_id, assignee_id=assignee_id, write=False
            )
            now: datetime = ctx["now"]
            free_slots = ctx["free_slots"]
            members_with_load: list[tuple[ScopeMember, int]] = ctx["members_with_load"]
            task_suggestions = build_deterministic_scope_task_suggestions(
                scope=ctx["scope"],
                scope_tasks=ctx["scope_tasks"],
                members_with_load=members_with_load,
                preferred_assignee_id=ctx["target_uid"],
                assignee_free_slots=free_slots,
                current_user_id=principal.user_id or ctx["target_uid"],
                now=now,
            )
            return {
                "assignee_id": ctx["target_uid"],
                "assignee_free_slots": [
                    {
                        "start_at": s.start_at.isoformat(),
                        "end_at": s.end_at.isoformat(),
                        "label": format_slot_label(s.start_at, now),
                    }
                    for s in free_slots
                ],
                "member_loads": [
                    {
                        "user_id": m.user_id,
                        "display_name": m.display_name,
                        "active_count": load,
                        "status": m.status.value,
                    }
                    for m, load in members_with_load
                ],
                "task_suggestions": task_suggestions,
            }

    def build_scope_ai_suggest_context(
        self,
        principal: Principal,
        scope_id: str,
        *,
        assignee_id: str | None = None,
        hint: str = "",
    ) -> dict[str, Any]:
        ensure_permission(principal, "tasks:write")
        with self._uow() as uow:
            ctx = self._scope_suggestion_context(
                uow, principal, scope_id, assignee_id=assignee_id, write=True
            )
            now: datetime = ctx["now"]
            prefs = uow.users.get_preferences(ctx["target_uid"]) if ctx["target_uid"] != "UNASSIGNED" else None
            work_start, work_end, tz_name = resolve_work_window(prefs, ctx["scope"])
            return {
                "scope": ctx["scope"],
                "members": ctx["members"],
                "member_loads": {m.user_id: load for m, load in ctx["members_with_load"]},
                "free_slots": [
                    {
                        "start_at": s.start_at.isoformat(),
                        "end_at": s.end_at.isoformat(),
                        "label": format_slot_label(s.start_at, now),
                    }
                    for s in ctx["free_slots"]
                ],
                "recent_tasks": [
                    {
                        "task_id": t.task_id,
                        "title": t.title,
                        "state": t.state.value,
                        "assignee_id": t.assignee_id,
                        "due_at": t.due_at.isoformat() if t.due_at else None,
                    }
                    for t in ctx["scope_tasks"][:10]
                ],
                "calendar_ref": (
                    f"Current datetime: {now.isoformat()} ({tz_name}); "
                    f"Work hours: {work_start // 60:02d}:{work_start % 60:02d}-"
                    f"{work_end // 60:02d}:{work_end % 60:02d}."
                ),
                "hint": hint.strip()[:200],
            }

    def reconcile_ai_task_suggestions(
        self,
        principal: Principal,
        scope_id: str,
        raw_items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        ensure_permission(principal, "tasks:write")
        with self._uow() as uow:
            scope = uow.scopes.get_scope(scope_id)
            if scope is None:
                raise NotFoundError("空间不存在。")
            members = uow.scopes.list_members(scope_id)
            valid_ids = {m.user_id for m in members}
            member_names = {m.user_id: m.display_name for m in members}
            _, _, tz_name = resolve_work_window(
                uow.users.get_preferences(principal.user_id) if principal.user_id else None,
                scope,
            )
            default_uid = (
                principal.user_id
                if (principal.user_id and principal.user_id in valid_ids)
                else (members[0].user_id if members else (principal.user_id or "UNASSIGNED"))
            )

            out: list[dict[str, Any]] = []
            seen_titles: set[str] = set()
            for idx, raw in enumerate(raw_items[:4]):
                title = clamp_suggestion_title(str(raw.get("title") or ""))
                if title in seen_titles:
                    continue
                seen_titles.add(title)
                cand = raw.get("suggested_assignee_id")
                matched = resolve_member_candidate(str(cand) if cand else None, members)
                assignee_id = (
                    matched
                    if (matched and matched != "AMBIGUOUS" and matched in valid_ids)
                    else default_uid
                )
                raw_due = raw.get("proposed_due_at")
                due_iso: str | None = None
                if isinstance(raw_due, str) and raw_due.strip():
                    try:
                        parsed_dt = datetime.fromisoformat(raw_due.strip())
                        if parsed_dt.tzinfo is None:
                            parsed_dt = parsed_dt.replace(tzinfo=ZoneInfo(tz_name))
                        due_iso = parsed_dt.isoformat()
                    except ValueError:
                        due_iso = None
                mode_raw = str(raw.get("time_mode") or ("EXACT" if due_iso else "FLEXIBLE")).upper()
                if mode_raw not in (TimeMode.EXACT.value, TimeMode.FLEXIBLE.value, TimeMode.TBD.value):
                    mode_raw = TimeMode.EXACT.value if due_iso else TimeMode.FLEXIBLE.value
                if mode_raw == TimeMode.EXACT.value and due_iso is None:
                    mode_raw = TimeMode.FLEXIBLE.value
                dur = max(15, min(480, int(raw.get("duration_minutes") or 60)))
                checklist = clamp_suggestion_checklist(
                    list(raw.get("checklist") or [])
                )
                deliverable = str(raw.get("deliverable") or "").strip()[:80]
                desc = str(raw.get("description") or "AI 结合团队上下文推荐").strip()[:80]
                out.append(
                    {
                        "suggestion_id": f"ai_task_{idx + 1}",
                        "source": "llm",
                        "title": title,
                        "checklist": checklist,
                        "deliverable": deliverable,
                        "assignee_id": assignee_id,
                        "assignee_name": member_names.get(assignee_id, assignee_id),
                        "duration_minutes": dur,
                        "time_mode": mode_raw,
                        "due_at": due_iso,
                        "description": desc,
                    }
                )
            return out
