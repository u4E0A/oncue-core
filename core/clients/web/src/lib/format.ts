import { formatShortDateTime } from "./dateUtils";
import type { ScopeMember, TaskCard } from "./types";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const TIME_MODE_LABELS: Record<string, string> = {
  EXACT: "指定时间",
  FLEXIBLE: "本周弹性",
  TBD: "待定",
};

const RIGIDITY_LABELS: Record<string, string> = {
  HARD_LOCK: "已锁定",
  NEGOTIABLE: "可协商",
};

export function formatDiffValue(
  fieldName: string,
  value: unknown,
  lookups?: {
    membersMap?: Record<string, ScopeMember>;
    tasksMap?: Record<string, TaskCard>;
  }
): string {
  if (value === null || value === undefined || value === "") return "无";

  if (fieldName === "time_mode") {
    return TIME_MODE_LABELS[String(value)] || String(value);
  }
  if (fieldName === "rigidity") {
    return RIGIDITY_LABELS[String(value)] || String(value);
  }
  if (fieldName === "due_at") {
    const raw = String(value);
    const formatted = formatShortDateTime(raw);
    return formatted || raw;
  }
  if (fieldName === "duration_minutes") {
    return `${String(value)} 分钟`;
  }
  if (fieldName === "assignee_id") {
    const id = String(value);
    if (id === "UNASSIGNED") return "待指派";
    return lookups?.membersMap?.[id]?.display_name || "协作者";
  }
  if (fieldName === "depends_on" && Array.isArray(value)) {
    if (value.length === 0) return "无";
    return value
      .map((id) => lookups?.tasksMap?.[String(id)]?.title || "前置任务")
      .join("、");
  }
  if (Array.isArray(value)) {
    const cleaned = value.map((v) => String(v).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned.join("、") : "无";
  }
  return String(value);
}
