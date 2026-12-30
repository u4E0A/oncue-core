"""Schedule aggregation, Inbox, sanitized Radar, and FTS5 search service."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from oncue.domain.errors import ForbiddenScopeError, NotFoundError
from oncue.domain.i18n import t as tr
from oncue.domain.models import (
    MAX_TASK_DURATION_MINUTES,
    Principal,
    RadarSnapshot,
    ScopeMember,
    ScopeTier,
    TaskCard,
    TaskState,
    TimeMode,
)
from oncue.domain.ports import Clock, UnitOfWork, UoWFactory
from oncue.domain.rules.perspective import resolve_member_candidate
from oncue.domain.rules.privacy import (
    ensure_permission,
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
from oncue.domain.services.common import (
    list_accessible_scope_ids,
    normalize_utc_or_aware,
    require_scope_access,
)
from oncue.domain.services.types import (
    InboxSnapshotDict,
    ScheduleOverviewDict,
    SearchMemberHit,
    SearchResultDict,
)


class ScheduleService:
    def __init__(self, uow_factory: UoWFactory, clock: Clock) -> None:
        self._uow_factory: UoWFactory = uow_factory
        self._clock = clock

    def _uow(self) -> UnitOfWork:
        return self._uow_factory()

    def get_my_schedule(
        self,
        principal: Principal,
        *,
        scope_id: str | None = None,
        include_done: bool = False,
        include_flex: bool = True,
    ) -> ScheduleOverviewDict:
        ensure_permission(principal, "schedule:read")
        if principal.principal_type == "bot" and principal.bot_kind != "personal":
            raise ForbiddenScopeError(tr("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED")
        if not principal.user_id:
            raise ForbiddenScopeError(tr("sched.personal_user_required"))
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
            if principal.principal_type == "bot":
                items = [t for t in items if principal.has_perm("schedule:read", scope_id=t.scope_id)]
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
                [t for t in items if t.time_mode == TimeMode.FLEXIBLE and t.state in active_states]
                if include_flex
                else []
            )
            rebalances = uow.rebalances.list_for_user(uid)
            if principal.principal_type == "bot":
                rebalances = []
            elif principal.allowed_scope_ids is not None:
                rb_tasks = uow.tasks.get_tasks_by_ids([rb.team_a_task_id for rb in rebalances])
                rebalances = [
                    rb
                    for rb in rebalances
                    if rb.team_b_scope_id in principal.allowed_scope_ids
                    and rb_tasks.get(rb.team_a_task_id) is not None
                    and rb_tasks[rb.team_a_task_id].scope_id in principal.allowed_scope_ids
                ]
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
        ensure_permission(principal, "schedule:read", scope_id=scope_id)
        with self._uow() as uow:
            _, is_member, links, _ = require_scope_access(uow, principal, scope_id, write=False)
            tasks = uow.tasks.list_tasks_in_scope(scope_id, include_done=include_done)
            if not is_member and any(lk.tier == ScopeTier.FEDERATED for lk in links):
                tasks = [t for t in tasks if t.contract_bridge_id is not None]
            if assignee_id:
                tasks = [t for t in tasks if t.assignee_id == assignee_id]
            return tasks

    def get_my_inbox(self, principal: Principal) -> InboxSnapshotDict:
        ensure_permission(principal, "schedule:read")
        if principal.principal_type == "bot" and principal.bot_kind != "personal":
            raise ForbiddenScopeError(tr("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED")
        if not principal.user_id:
            raise ForbiddenScopeError(tr("sched.inbox_user_required"))
        uid = principal.user_id
        if principal.principal_type == "bot" and principal.bot_scope_grants is not None:
            uid_scope_filter: frozenset[str] | None = frozenset(
                sid
                for sid, g in principal.bot_scope_grants.items()
                if g.status == "active"
                and (principal.allowed_scope_ids is None or sid in principal.allowed_scope_ids)
                and principal.has_perm("schedule:read", scope_id=sid)
            )
        elif principal.allowed_scope_ids is not None:
            uid_scope_filter = principal.allowed_scope_ids
        else:
            uid_scope_filter = None

        with self._uow() as uow:
            my_tasks = uow.tasks.list_tasks_for_assignee(uid, include_done=False)
            seen_task_ids = {t.task_id for t in my_tasks}
            slot_requests: list[TaskCard] = []
            seen_slot_ids: set[str] = set()
            scopes = uow.scopes.list_scopes_for_user(uid)
            for s in scopes:
                if uid_scope_filter is not None and s.scope_id not in uid_scope_filter:
                    continue
                for t in uow.tasks.list_tasks_in_scope(s.scope_id, include_done=False):
                    if t.pending_handoff_to == uid and t.task_id not in seen_task_ids:
                        seen_task_ids.add(t.task_id)
                        my_tasks.append(t)
                    if (
                        t.creator_id == uid
                        and t.task_id not in seen_slot_ids
                        and any(ms.requested for ms in t.missing_slots)
                    ):
                        seen_slot_ids.add(t.task_id)
                        slot_requests.append(t)

            if uid_scope_filter is not None:
                my_tasks = [t for t in my_tasks if t.scope_id in uid_scope_filter]

            cancelled_notices = [t for t in my_tasks if t.state == TaskState.CANCELLED_NOTICE]
            conflicts = [t for t in my_tasks if t.state == TaskState.CONFLICT]
            pending_confirm = [
                t
                for t in my_tasks
                if t.state == TaskState.PENDING_CONFIRM
                and ((t.pending_handoff_to == uid) if t.pending_handoff_to else (t.assignee_id == uid))
            ]

            my_rebalances = uow.rebalances.list_for_user(uid)
            team_a_approvals = uow.rebalances.list_awaiting_team_a_for_creator(uid)
            task_negotiations = uow.negotiations.list_open_inbox_for_user(uid)
            if principal.principal_type == "bot":
                my_rebalances = []
                team_a_approvals = []
            elif uid_scope_filter is not None:
                team_a_tasks = uow.tasks.get_tasks_by_ids(
                    [rb.team_a_task_id for rb in [*my_rebalances, *team_a_approvals]]
                )
                my_rebalances = [
                    rb
                    for rb in my_rebalances
                    if rb.team_b_scope_id in uid_scope_filter
                    and team_a_tasks.get(rb.team_a_task_id) is not None
                    and team_a_tasks[rb.team_a_task_id].scope_id in uid_scope_filter
                ]
                team_a_approvals = [
                    rb
                    for rb in team_a_approvals
                    if rb.team_b_scope_id in uid_scope_filter
                    and team_a_tasks.get(rb.team_a_task_id) is not None
                    and team_a_tasks[rb.team_a_task_id].scope_id in uid_scope_filter
                ]
            if uid_scope_filter is not None:
                task_negotiations = [n for n in task_negotiations if n.scope_id in uid_scope_filter]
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
        ensure_permission(principal, "radar:read", scope_id=scope_id)
        now = self._clock.now()
        start = normalize_utc_or_aware(from_at or now, now)
        end = normalize_utc_or_aware(to_at or (start + timedelta(days=7)), now)

        with self._uow() as uow:
            scope, is_member, links, _ = require_scope_access(uow, principal, scope_id, write=False)
            assert scope is not None  # require_exists=True raises NotFoundError if missing
            if not is_member and any(lk.tier == ScopeTier.FEDERATED for lk in links):
                raise ForbiddenScopeError(tr("sched.peer_denied"))

            target_member = uow.scopes.get_member(scope_id, member_uid)
            if target_member is None:
                if any(lk.tier == ScopeTier.FEDERATED for lk in links):
                    raise ForbiddenScopeError(tr("sched.external_denied"))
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
                    raise NotFoundError(tr("sched.member_not_in_scope"))

            raw_blocks = uow.availability.list_blocks_for_user(member_uid, from_at=start, to_at=end)
            sanitized = sanitize_time_blocks(raw_blocks)
            slot_end = max(end, start + timedelta(days=8))
            slot_blocks = (
                raw_blocks
                if slot_end <= end
                else uow.availability.list_blocks_for_user(
                    member_uid, from_at=start - timedelta(days=1), to_at=slot_end
                )
            )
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
                blocks=slot_blocks,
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
    ) -> SearchResultDict:
        ensure_permission(principal, "tasks:read")
        if principal.principal_type == "bot" and principal.bot_kind != "personal":
            raise ForbiddenScopeError(tr("privacy.bot_personal_endpoint_denied"), code="BOT_PERSONAL_ENDPOINT_DENIED")
        q = query.strip()
        if not q:
            return {"tasks": [], "facts": [], "members": []}

        with self._uow() as uow:
            if principal.principal_type == "bot":
                scope_ids = list(principal.allowed_scope_ids or ())
            elif principal.user_id:
                user = uow.users.get_by_id(principal.user_id)
                scope_ids = list_accessible_scope_ids(uow, user) if user else []
            else:
                scope_ids = list(principal.allowed_scope_ids or [])

            if principal.allowed_scope_ids is not None:
                scope_ids = [s for s in scope_ids if s in principal.allowed_scope_ids]
            if principal.principal_type == "bot" and principal.bot_kind != "personal":
                scope_ids = [s for s in scope_ids if not is_personal_scope(s)]

            task_scope_ids = [s for s in scope_ids if principal.has_perm("tasks:read", scope_id=s)]
            fact_scope_ids = [s for s in scope_ids if principal.has_perm("facts:read", scope_id=s)]
            tasks = uow.tasks.search_tasks(q, task_scope_ids, include_archive=include_archive, limit=limit)
            facts = [
                f
                for f in uow.facts.list_all_accessible_facts(fact_scope_ids)
                if q.lower() in f.label.lower() or q.lower() in f.definition.lower() or q.lower() in f.value.lower()
            ][:10]
            seen_members: dict[str, SearchMemberHit] = {}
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
        scope, _, _, _ = require_scope_access(uow, principal, scope_id, write=write)
        members = uow.scopes.list_members(scope_id)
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
                from_at=now - timedelta(days=1),
                to_at=now + timedelta(days=8),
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
            prefs = None
            free_slots = ()
        return {
            "scope": scope,
            "members": members,
            "members_with_load": members_with_load,
            "scope_tasks": scope_tasks,
            "target_uid": target_uid,
            "prefs": prefs,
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
        ensure_permission(principal, "tasks:read", scope_id=scope_id)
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
        ensure_permission(principal, "tasks:write", scope_id=scope_id)
        with self._uow() as uow:
            ctx = self._scope_suggestion_context(
                uow, principal, scope_id, assignee_id=assignee_id, write=True
            )
            now: datetime = ctx["now"]
            work_start, work_end, tz_name = resolve_work_window(ctx["prefs"], ctx["scope"])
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
        ensure_permission(principal, "tasks:write", scope_id=scope_id)
        with self._uow() as uow:
            scope, _, _, _ = require_scope_access(uow, principal, scope_id, write=True)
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
                        parsed_dt = normalize_utc_or_aware(parsed_dt, self._clock.now().astimezone(ZoneInfo(tz_name)))
                        due_iso = parsed_dt.isoformat()
                    except ValueError:
                        due_iso = None
                mode_raw = str(raw.get("time_mode") or ("EXACT" if due_iso else "FLEXIBLE")).upper()
                if mode_raw not in (TimeMode.EXACT.value, TimeMode.FLEXIBLE.value, TimeMode.TBD.value):
                    mode_raw = TimeMode.EXACT.value if due_iso else TimeMode.FLEXIBLE.value
                if mode_raw == TimeMode.EXACT.value and due_iso is None:
                    mode_raw = TimeMode.FLEXIBLE.value
                dur = max(1, min(MAX_TASK_DURATION_MINUTES, int(raw.get("duration_minutes") or 60)))
                checklist = clamp_suggestion_checklist(
                    list(raw.get("checklist") or [])
                )
                deliverable = str(raw.get("deliverable") or "").strip()[:80]
                desc = str(raw.get("description") or tr("sched.ai_desc_fallback")).strip()[:80]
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
