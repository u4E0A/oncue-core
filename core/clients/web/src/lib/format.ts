import { formatIntlList, t } from "../i18n";
import { formatShortDateTime } from "./dateUtils";
import type { ScopeMember, TaskCard } from "./types";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDiffValue(
  fieldName: string,
  value: unknown,
  lookups?: {
    membersMap?: Record<string, ScopeMember>;
    tasksMap?: Record<string, TaskCard>;
  }
): string {
  if (value === null || value === undefined || value === "") return t("common.action.none");

  if (fieldName === "time_mode") {
    const raw = String(value);
    if (raw === "EXACT" || raw === "FLEXIBLE" || raw === "TBD") {
      return t(`common.timeMode.${raw}`);
    }
    return raw;
  }
  if (fieldName === "rigidity") {
    const raw = String(value);
    if (raw === "HARD_LOCK" || raw === "NEGOTIABLE") {
      return t(`common.rigidity.${raw}`);
    }
    return raw;
  }
  if (fieldName === "due_at") {
    const raw = String(value);
    const formatted = formatShortDateTime(raw);
    return formatted || raw;
  }
  if (fieldName === "duration_minutes") {
    return t("common.unit.minutes", { count: Number(value) || String(value) });
  }
  if (fieldName === "assignee_id") {
    const id = String(value);
    if (id === "UNASSIGNED") return t("common.role.unassigned");
    return lookups?.membersMap?.[id]?.display_name || t("common.role.collaborator");
  }
  if (fieldName === "depends_on" && Array.isArray(value)) {
    if (value.length === 0) return t("common.action.none");
    return formatIntlList(
      value.map((id) => lookups?.tasksMap?.[String(id)]?.title || t("common.role.prerequisite"))
    );
  }
  if (Array.isArray(value)) {
    const cleaned = value.map((v) => String(v).trim()).filter(Boolean);
    return cleaned.length > 0 ? formatIntlList(cleaned) : t("common.action.none");
  }
  return String(value);
}
