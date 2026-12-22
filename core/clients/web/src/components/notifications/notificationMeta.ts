import { formatIntlDate, t } from "../../i18n";
import type { Scope, UserNotificationItem } from "../../lib/types";

export type FilterTab = "all" | "unread" | "schedule" | "platform";

export function getFilterTabs(): Array<{ id: FilterTab; label: string }> {
  return [
    { id: "all", label: t("notifications.tab.all") },
    { id: "unread", label: t("notifications.tab.unread") },
    { id: "schedule", label: t("notifications.tab.schedule") },
    { id: "platform", label: t("notifications.tab.platform") },
  ];
}

const KIND_KEY_MAP: Record<string, string> = {
  due_soon_worker: "notifications.kind.due_soon_worker",
  due_soon: "notifications.kind.due_soon",
  task_due_soon: "notifications.kind.task_due_soon",
  "task.created": "notifications.kind.task_created",
  "task.assigned": "notifications.kind.task_assigned",
  "task.accepted": "notifications.kind.task_accepted",
  "task.declined": "notifications.kind.task_declined",
  "task.completed": "notifications.kind.task_completed",
  "task.cancelled": "notifications.kind.task_cancelled",
  "task.unlocked": "notifications.kind.task_unlocked",
  "task.slot_requested": "notifications.kind.task_slot_requested",
  "task.negotiation_submitted": "notifications.kind.task_negotiation_submitted",
  "task.negotiation_resolved": "notifications.kind.task_negotiation_resolved",
  "fact.definition_changed": "notifications.kind.fact_definition_changed",
  "rebalance.requested": "notifications.kind.rebalance_requested",
  "rebalance.resolved": "notifications.kind.rebalance_resolved",
  platform_notice: "notifications.kind.platform_notice",
  task_negotiation: "notifications.kind.task_negotiation",
  task_assigned: "notifications.kind.task_assigned",
  task_cancelled: "notifications.kind.task_cancelled",
  rebalance: "notifications.kind.rebalance",
  fact_updated: "notifications.kind.fact_updated",
  slot_request: "notifications.kind.slot_request",
  announcement: "notifications.kind.announcement",
};

const SOURCE_KEY_MAP: Record<string, string> = {
  due_soon: "notifications.source.due_soon",
  due_soon_worker: "notifications.source.due_soon_worker",
  scheduler: "notifications.source.scheduler",
  admin: "notifications.source.admin",
  system: "notifications.source.system",
};

const TRIGGER_KEY_MAP: Record<string, string> = {
  due_soon: "notifications.trigger.due_soon",
  before_start: "notifications.trigger.before_start",
};

export const DETAIL_KEYS = [
  "sender",
  "actor",
  "source",
  "trigger_kind",
  "scope_id",
  "due_at",
  "label",
  "task_title",
  "reason",
] as const;

export function getDetailKeyLabel(key: string): string {
  if ((DETAIL_KEYS as readonly string[]).includes(key)) {
    return t(`notifications.detail.${key}`);
  }
  return key;
}

export function getKindLabel(kind: string): string | null {
  const key = KIND_KEY_MAP[kind.toLowerCase()];
  return key ? t(key) : null;
}

export function formatNotifTime(iso: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return formatIntlDate(dt, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function getNotificationActionMeta(
  item: UserNotificationItem
): { kind: "task" | "inbox" | "facts" | "account"; label: string } | null {
  const act = item.action_type;
  if ((act === "task" || act === "open_task") && item.action_target_id) {
    return { kind: "task", label: t("notifications.action.task") };
  }
  if (act === "inbox" || act === "open_inbox") {
    return { kind: "inbox", label: t("notifications.action.inbox") };
  }
  if (act === "facts" || act === "open_facts") {
    return { kind: "facts", label: t("notifications.action.facts") };
  }
  if (act === "settings_account" || act === "open_settings_account") {
    return { kind: "account", label: t("notifications.action.account") };
  }
  return null;
}

export function getNotificationDisplayTitle(item: UserNotificationItem): string {
  const d = item.detail || {};
  const taskTitle = typeof d.task_title === "string" ? d.task_title.trim() : "";
  const factLabel = typeof d.label === "string" ? d.label.trim() : "";
  const kind = item.kind.toLowerCase();
  if (taskTitle) {
    if (kind === "due_soon_worker") return t("notifications.title.due_soon_worker", { task: taskTitle });
    if (kind === "task_due_soon") return t("notifications.title.task_due_soon", { task: taskTitle });
    if (kind === "task.assigned" || kind === "task_assigned") {
      return t("notifications.title.task_assigned", { task: taskTitle });
    }
    if (kind === "task.declined") return t("notifications.title.task_declined", { task: taskTitle });
    if (kind === "task.cancelled" || kind === "task_cancelled") {
      return t("notifications.title.task_cancelled", { task: taskTitle });
    }
    if (kind === "task.negotiation_submitted") {
      return t("notifications.title.task_negotiation_submitted", { task: taskTitle });
    }
    if (kind === "task.negotiation_resolved") {
      return t("notifications.title.task_negotiation_resolved", { task: taskTitle });
    }
    if (kind === "task.slot_requested") {
      return t("notifications.title.task_slot_requested", { task: taskTitle });
    }
  }
  if (factLabel && kind === "fact.definition_changed") {
    return t("notifications.title.fact_definition_changed", { label: factLabel });
  }
  return item.title;
}

export function formatNotificationDetailValue(
  key: string,
  value: unknown,
  scopesById: Record<string, Scope>
): string {
  const raw = String(value);
  if (key === "source") return SOURCE_KEY_MAP[raw] ? t(SOURCE_KEY_MAP[raw]) : raw;
  if (key === "trigger_kind") return TRIGGER_KEY_MAP[raw] ? t(TRIGGER_KEY_MAP[raw]) : raw;
  if (key === "due_at") return formatNotifTime(raw);
  if (key === "scope_id") {
    if (raw.startsWith("personal/")) return t("common.personalSpace");
    return scopesById[raw]?.name || t("common.workspace");
  }
  return raw;
}
