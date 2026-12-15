"""Pure-Python context-aware smart suggestion builders (zero external deps)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from oncue.domain.models import (
    MAX_CHECKLIST_ITEM_VISUAL_UNITS,
    MAX_CHECKLIST_ITEMS,
    MAX_TITLE_VISUAL_UNITS,
    FreeSlotSuggestion,
    MemberStatus,
    Scope,
    ScopeMember,
    TaskCard,
    TaskState,
)
from oncue.domain.rules.privacy import is_personal_scope
from oncue.domain.rules.text_width import truncate_visual_width

DEFAULT_DECLINE_REASONS: tuple[str, ...] = (
    "本周已有其他重要安排，暂无法接手",
    "需先确认前置依赖与输入条件后再开始",
    "当前工作量较饱和，建议延期或转派",
    "该事项更适合由对应模块同事负责",
)


def format_slot_label(slot_dt: datetime, now: datetime) -> str:
    local_slot = slot_dt.astimezone(now.tzinfo) if now.tzinfo else slot_dt
    local_now = now
    delta_days = (local_slot.date() - local_now.date()).days
    hm = local_slot.strftime("%H:%M")
    if delta_days == 0:
        return f"今天 {hm}"
    if delta_days == 1:
        return f"明天 {hm}"
    if delta_days == 2:
        return f"后天 {hm}"
    return f"{local_slot.strftime('%m/%d')} {hm}"


def clamp_suggestion_title(raw: str) -> str:
    return truncate_visual_width(raw.strip(), MAX_TITLE_VISUAL_UNITS) or "待整理协作事项"


def clamp_suggestion_checklist(items: list[str] | tuple[str, ...]) -> list[str]:
    out: list[str] = []
    for item in items:
        clean = truncate_visual_width(item.strip(), MAX_CHECKLIST_ITEM_VISUAL_UNITS)
        if clean:
            out.append(clean)
        if len(out) >= MAX_CHECKLIST_ITEMS:
            break
    return out


def build_deterministic_negotiation_suggestions(
    *,
    task: TaskCard,
    free_slots: tuple[FreeSlotSuggestion, ...],
    members_with_load: list[tuple[ScopeMember, int]],
    actor_user_id: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """Build instant, conflict-checked negotiation proposals from live calendar & roster."""
    suggestions: list[dict[str, Any]] = []

    # 1. Free-slot schedule counter-proposals (avoid echoing exact same due_at)
    slot_added = 0
    for idx, slot in enumerate(free_slots):
        if task.due_at is not None and abs((slot.start_at - task.due_at).total_seconds()) < 60:
            continue
        label_dt = format_slot_label(slot.start_at, now)
        suggestions.append(
            {
                "suggestion_id": f"det_slot_{idx + 1}",
                "source": "deterministic",
                "label": f"顺延至 {label_dt}（空闲）",
                "description": f"根据个人真实空闲窗匹配，{task.duration_minutes} 分钟无冲突",
                "stance": "COUNTER_TERMS",
                "raw_message": (
                    f"当前原定时间存在安排冲突，建议调整至 {label_dt}（{task.duration_minutes} 分钟），"
                    "该时段我的日程完全空闲。"
                ),
                "summary_for_recipient": f"建议改期至 {label_dt}（{task.duration_minutes} 分钟，当前无冲突）",
                "proposed_changes": {
                    "due_at": slot.start_at.isoformat(),
                    "duration_minutes": task.duration_minutes,
                    "time_mode": "EXACT",
                },
            }
        )
        slot_added += 1
        if slot_added >= 2:
            break

    # 2. Scope / deliverable phased delivery or duration adjustment
    if task.checklist or task.duration_minutes >= 60:
        first_focus = task.checklist[0] if task.checklist else task.title
        phased_deliv = truncate_visual_width(f"先交付核心部分：{first_focus}", 60)
        reduced_dur = max(30, min(task.duration_minutes - 30, 60)) if task.duration_minutes >= 90 else None
        ch: dict[str, Any] = {"deliverable": phased_deliv}
        if reduced_dur is not None:
            ch["duration_minutes"] = reduced_dur
        suggestions.append(
            {
                "suggestion_id": "det_scope_split",
                "source": "deterministic",
                "label": "分阶段先交核心版",
                "description": "保留关键目标先行交付，减轻当期并发压力",
                "stance": "PROPOSE_CHANGES",
                "raw_message": f"目前并发任务较多，建议分两步推进：{phased_deliv}，剩余扩展项随后补充。",
                "summary_for_recipient": f"建议先围绕「{first_focus}」交付核心版本",
                "proposed_changes": ch,
            }
        )
    else:
        bumped = min(480, task.duration_minutes + 30)
        suggestions.append(
            {
                "suggestion_id": "det_extend_duration",
                "source": "deterministic",
                "label": f"工时扩充至 {bumped} 分钟",
                "description": "预留更充裕缓冲，确保一次通过",
                "stance": "COUNTER_TERMS",
                "raw_message": f"该事项细项较多，建议将预估耗时调整为 {bumped} 分钟。",
                "summary_for_recipient": f"建议将预估工时调整为 {bumped} 分钟",
                "proposed_changes": {"duration_minutes": bumped},
            }
        )

    # 3. Lowest-load collaborator reassignment option
    candidates = [
        (m, load)
        for m, load in members_with_load
        if m.user_id != actor_user_id and m.status == MemberStatus.ACTIVE
    ]
    if candidates:
        candidates.sort(key=lambda pair: (pair[0].user_id == task.creator_id, pair[1], pair[0].display_name))
        best_member, best_load = candidates[0]
        suggestions.append(
            {
                "suggestion_id": f"det_reassign_{best_member.user_id}",
                "source": "deterministic",
                "label": f"建议改派 {best_member.display_name}（{best_load} 项待办）",
                "description": f"{best_member.display_name} 当前负载较轻，可更快接手推进",
                "stance": "REQUEST_REASSIGN",
                "raw_message": (
                    f"我当前排期已满，团队中 {best_member.display_name} 目前仅 {best_load} 项待办，"
                    "建议改派其优先跟进。"
                ),
                "summary_for_recipient": f"建议改派给 {best_member.display_name}（当前 {best_load} 项进行中）",
                "proposed_changes": {"suggested_assignee_id": best_member.user_id},
            }
        )

    return suggestions


def build_deterministic_scope_task_suggestions(
    *,
    scope: Scope,
    scope_tasks: list[TaskCard],
    members_with_load: list[tuple[ScopeMember, int]],
    preferred_assignee_id: str | None,
    assignee_free_slots: tuple[FreeSlotSuggestion, ...],
    current_user_id: str,
    now: datetime,
) -> list[dict[str, Any]]:
    """Build instant, context-aware task creation/assignment presets for a workspace."""
    is_personal = is_personal_scope(scope.scope_id)
    valid_ids = {m.user_id for m, _ in members_with_load}
    default_assignee = preferred_assignee_id if preferred_assignee_id in valid_ids else None
    if default_assignee is None and members_with_load:
        sorted_members = sorted(
            members_with_load,
            key=lambda pair: (pair[1], pair[0].user_id == current_user_id, pair[0].display_name),
        )
        default_assignee = sorted_members[0][0].user_id
    if default_assignee is None:
        default_assignee = current_user_id

    member_names = {m.user_id: m.display_name for m, _ in members_with_load}
    default_slot = assignee_free_slots[0] if assignee_free_slots else None
    default_due = default_slot.start_at.isoformat() if default_slot is not None else None
    default_time_mode = "EXACT" if default_due else "FLEXIBLE"
    slot_hint = f" · 建议 {format_slot_label(default_slot.start_at, now)} 空闲" if default_slot else ""

    suggestions: list[dict[str, Any]] = []
    seen_titles: set[str] = set()

    def _push_item(
        *,
        suggestion_id: str,
        title: str,
        checklist: list[str],
        deliverable: str,
        description: str,
        assignee_id: str,
        duration_minutes: int = 60,
        time_mode: str = default_time_mode,
        due_at: str | None = default_due,
    ) -> None:
        clean_title = clamp_suggestion_title(title)
        if clean_title in seen_titles:
            return
        seen_titles.add(clean_title)
        suggestions.append(
            {
                "suggestion_id": suggestion_id,
                "source": "deterministic",
                "title": clean_title,
                "checklist": clamp_suggestion_checklist(checklist),
                "deliverable": deliverable[:80],
                "assignee_id": assignee_id,
                "assignee_name": member_names.get(assignee_id, assignee_id),
                "duration_minutes": duration_minutes,
                "time_mode": time_mode,
                "due_at": due_at,
                "description": description,
            }
        )

    # 1. Context-derived follow-ups from active & conflicting scope tasks
    live_tasks = [t for t in scope_tasks if t.state not in (TaskState.DONE, TaskState.CANCELLED_NOTICE)]
    for idx, t in enumerate(live_tasks[:2]):
        if t.state == TaskState.CONFLICT or t.assignee_id == "UNASSIGNED":
            _push_item(
                suggestion_id=f"det_ctx_conflict_{idx}",
                title=f"对齐：{t.title}",
                checklist=["核对阻塞或冲突时段", "确定替代负责人与最新时间"],
                deliverable="明确后的排期结论",
                description=f"围绕待协调事项「{t.title}」生成跟进任务{slot_hint}",
                assignee_id=default_assignee,
                duration_minutes=30,
            )
        else:
            reviewer = current_user_id if t.assignee_id != current_user_id else default_assignee
            _push_item(
                suggestion_id=f"det_ctx_follow_{idx}",
                title=f"验收：{t.title}",
                checklist=["对照交付物逐项复核", "确认关联数据与文档已归档"],
                deliverable=f"「{t.title}」验收结论",
                description=f"接续「{t.title}」推荐的验收与收口任务{slot_hint}",
                assignee_id=reviewer,
                duration_minutes=30,
            )

    # 2. Clean workspace starter / cadence presets up to 4 items total
    cadence_presets = (
        [
            (
                "det_personal_focus",
                "整理今日核心待办",
                ["梳理高优先级事项", "预留两小时专注时段"],
                "今日工作安排",
                "规划个人当日重点时间段",
                45,
            ),
            (
                "det_personal_review",
                "复盘本周任务进度",
                ["盘点已完成任务", "调整未完成弹性任务"],
                "本周进度复盘",
                "定期清理本周弹性任务并调整安排",
                30,
            ),
        ]
        if is_personal
        else [
            (
                "det_team_sync",
                "组织本周需求进度对齐",
                ["汇总各模块进度状态", "识别跨成员阻塞与风险点"],
                "团队同步结论与后续事项",
                f"团队常规对齐建议{slot_hint}",
                45,
            ),
            (
                "det_team_integration",
                "梳理接口与联调风险",
                ["核对关键接口交付内容", "对齐联调与回归窗口"],
                "联调准入检查表",
                f"提前确认依赖并降低改期风险{slot_hint}",
                60,
            ),
            (
                "det_team_docs",
                "整理项目规范与资料",
                ["梳理关键参数与口径说明", "同步更新到项目资料库"],
                "更新后的项目资料",
                f"保持团队任务引用口径一致{slot_hint}",
                45,
            ),
        ]
    )

    for pid, p_title, p_list, p_deliv, p_desc, p_dur in cadence_presets:
        if len(suggestions) >= 4:
            break
        _push_item(
            suggestion_id=pid,
            title=p_title,
            checklist=p_list,
            deliverable=p_deliv,
            description=p_desc,
            assignee_id=default_assignee,
            duration_minutes=p_dur,
        )

    return suggestions[:4]
