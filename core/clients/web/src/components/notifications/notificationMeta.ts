import type { Scope, UserNotificationItem } from "../../lib/types";

export type FilterTab = "all" | "unread" | "schedule" | "platform";

export const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: "all", label: "全部" },
  { id: "unread", label: "未读" },
  { id: "schedule", label: "日程任务" },
  { id: "platform", label: "系统通知" },
];

export const KIND_LABELS: Record<string, string> = {
  due_soon_worker: "定时提醒",
  due_soon: "即将开始",
  task_due_soon: "即将开始",
  "task.created": "任务新建",
  "task.assigned": "任务指派",
  "task.accepted": "任务确认",
  "task.declined": "任务拒绝",
  "task.completed": "任务完成",
  "task.cancelled": "任务取消",
  "task.unlocked": "任务解锁",
  "task.slot_requested": "待补充信息",
  "task.negotiation_submitted": "协商调整",
  "task.negotiation_resolved": "协商处理",
  "fact.definition_changed": "资料说明变更",
  "rebalance.requested": "排期协调",
  "rebalance.resolved": "协调完成",
  platform_notice: "系统通知",
  task_negotiation: "协商更新",
  task_assigned: "任务指派",
  task_cancelled: "任务取消",
  rebalance: "排期协调",
  fact_updated: "项目资料更新",
  slot_request: "待补充信息",
  announcement: "全站公告",
};

const SOURCE_LABELS: Record<string, string> = {
  due_soon: "定时提醒",
  due_soon_worker: "定时提醒",
  scheduler: "排期调度",
  admin: "管理员",
  system: "系统",
};

const TRIGGER_KIND_LABELS: Record<string, string> = {
  due_soon: "临近截止提醒",
  before_start: "临近开始提醒",
};

export const DETAIL_KEY_LABELS: Record<string, string> = {
  sender: "发布人",
  actor: "操作人",
  source: "触发来源",
  trigger_kind: "提醒类型",
  scope_id: "工作区",
  due_at: "开始时间",
  label: "项目资料",
  task_title: "关联任务",
  reason: "原因说明",
};

export function formatNotifTime(iso: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getNotificationActionMeta(
  item: UserNotificationItem
): { kind: "task" | "inbox" | "facts" | "account"; label: string } | null {
  const act = item.action_type;
  if ((act === "task" || act === "open_task") && item.action_target_id) {
    return { kind: "task", label: "查看任务" };
  }
  if (act === "inbox" || act === "open_inbox") {
    return { kind: "inbox", label: "前往待处理" };
  }
  if (act === "facts" || act === "open_facts") {
    return { kind: "facts", label: "查看项目资料" };
  }
  if (act === "settings_account" || act === "open_settings_account") {
    return { kind: "account", label: "查看账号安全" };
  }
  return null;
}

export function formatNotificationDetailValue(
  key: string,
  value: unknown,
  scopesById: Record<string, Scope>
): string {
  const raw = String(value);
  if (key === "source") return SOURCE_LABELS[raw] || raw;
  if (key === "trigger_kind") return TRIGGER_KIND_LABELS[raw] || raw;
  if (key === "due_at") return formatNotifTime(raw);
  if (key === "scope_id") {
    if (raw.startsWith("personal/")) return "个人空间";
    return scopesById[raw]?.name || "工作区";
  }
  return raw;
}
