import { formatIntlDate, t } from "../i18n";
import type { ScopeMember, TaskCard } from "./types";

export const IANA_TIMEZONE_OPTIONS = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Singapore",
  "Asia/Tokyo",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
] as const;

export function getBrowserTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && typeof tz === "string" ? tz : null;
  } catch {
    return null;
  }
}

export function getAllIanaTimezones(currentTz?: string): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (tz: string | null | undefined) => {
    const clean = (tz || "").trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
  };
  add(currentTz);
  add(getBrowserTimezone());
  for (const tz of IANA_TIMEZONE_OPTIONS) add(tz);
  try {
    const supportedFn = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf;
    if (typeof supportedFn === "function") {
      for (const tz of supportedFn("timeZone")) add(tz);
    }
  } catch {
    // fallback to common zones when Intl.supportedValuesOf is unavailable
  }
  return ordered;
}

export function getWeekdayShortLabel(dayIndex: number): string {
  const base = new Date(2024, 0, 7 + (dayIndex % 7)); // Sunday = 0
  return formatIntlDate(base, { weekday: "short" });
}

function formatMonthDay(d: Date): string {
  return formatIntlDate(d, { month: "short", day: "numeric" });
}

export interface WeekDayInfo {
  isoDate: string;
  shortLabel: string;
  dateLabel: string;
  fullLabel: string;
  isToday: boolean;
  dateObj: Date;
}

export function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getMondayOfWeek(ref: Date, weekOffset: number): Date {
  const copy = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const jsDay = copy.getDay(); // 0=Sun..6=Sat
  const diffToMon = jsDay === 0 ? -6 : 1 - jsDay;
  copy.setDate(copy.getDate() + diffToMon + weekOffset * 7);
  return copy;
}

export function getWeekDays(weekOffset: number): WeekDayInfo[] {
  const now = new Date();
  const todayKey = toLocalDateKey(now);
  const monday = getMondayOfWeek(now, weekOffset);
  const out: WeekDayInfo[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const isoDate = toLocalDateKey(d);
    const shortLabel = getWeekdayShortLabel(d.getDay());
    const dateLabel = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
    const fullLabel = `${shortLabel} · ${formatMonthDay(d)}`;
    out.push({
      isoDate,
      shortLabel,
      dateLabel,
      fullLabel,
      isToday: isoDate === todayKey,
      dateObj: d,
    });
  }
  return out;
}

export function formatDayHeading(isoDateKey: string): { title: string; isToday: boolean } {
  if (isoDateKey === "TBD") return { title: t("common.day.tbd"), isToday: false };
  const now = new Date();
  const todayKey = toLocalDateKey(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowKey = toLocalDateKey(tomorrow);

  const [y, m, d] = isoDateKey.split("-").map(Number);
  const dateObj = new Date(y, m - 1, d);
  const weekday = getWeekdayShortLabel(dateObj.getDay());
  const md = formatMonthDay(dateObj);
  if (isoDateKey === todayKey) {
    return { title: `${t("common.day.today")} · ${weekday} · ${md}`, isToday: true };
  }
  if (isoDateKey === tomorrowKey) {
    return { title: `${t("common.day.tomorrow")} · ${weekday} · ${md}`, isToday: false };
  }
  return { title: `${weekday} · ${md}`, isToday: false };
}

export function formatTimeRange(dueAt: string | null, durationMin: number, timeMode: string): string {
  if (timeMode === "FLEXIBLE") return t("common.day.flexibleShort");
  if (!dueAt || timeMode === "TBD") return t("common.day.tbd");
  const start = new Date(dueAt);
  const sh = String(start.getHours()).padStart(2, "0");
  const sm = String(start.getMinutes()).padStart(2, "0");
  if (durationMin === 60) return `${sh}:${sm}`;
  const end = new Date(start.getTime() + durationMin * 60000);
  const eh = String(end.getHours()).padStart(2, "0");
  const em = String(end.getMinutes()).padStart(2, "0");
  return `${sh}:${sm}–${eh}:${em}`;
}

export function formatShortDateTime(iso: string | null): string {
  if (!iso) return t("common.day.tbd");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const wd = getWeekdayShortLabel(d.getDay());
  return `${d.getMonth() + 1}/${d.getDate()} ${wd} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

export function formatDatetimeLocalFromDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

export function getTodayAtHourLocal(hour = 18, minute = 0): string {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return formatDatetimeLocalFromDate(d);
}

export function getTomorrowAtHourDate(hour = 10, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hour, minute, 0, 0);
  return d;
}

export function getTomorrowAtHourLocal(hour = 10, minute = 0): string {
  return formatDatetimeLocalFromDate(getTomorrowAtHourDate(hour, minute));
}

export function getNextWholeHourLocal(): string {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return formatDatetimeLocalFromDate(d);
}

export function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  return formatDatetimeLocalFromDate(new Date(iso));
}

export function fromDatetimeLocalValue(val: string): string | null {
  if (!val) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function groupTasksByDay(tasks: TaskCard[]): Array<{ dayKey: string; items: TaskCard[] }> {
  const sorted = [...tasks].sort((a, b) => {
    const ta = a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER;
    const tb = b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  const groups: Map<string, TaskCard[]> = new Map();
  for (const t of sorted) {
    const key = t.due_at && t.time_mode !== "TBD" ? toLocalDateKey(new Date(t.due_at)) : "TBD";
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }
  return Array.from(groups.entries()).map(([dayKey, items]) => ({ dayKey, items }));
}

export function getStateLabel(state: string): string {
  switch (state) {
    case "PENDING_CONFIRM":
    case "WAITING":
    case "READY":
    case "CONFLICT":
    case "DONE":
    case "CANCELLED_NOTICE":
      return t(`common.state.${state}`);
    default:
      return state;
  }
}

export const STATE_META: Record<
  string,
  { get label(): string; textClass: string; badgeBg: string; dot: string }
> = {
  PENDING_CONFIRM: {
    get label() {
      return t("common.state.PENDING_CONFIRM");
    },
    textClass: "text-[#3B5BDB]",
    badgeBg: "bg-[#EEF2FF] text-[#3B5BDB]",
    dot: "#3B5BDB",
  },
  WAITING: {
    get label() {
      return t("common.state.WAITING");
    },
    textClass: "text-[#64748B]",
    badgeBg: "bg-[#F1F5F9] text-[#64748B]",
    dot: "#94A3B8",
  },
  READY: {
    get label() {
      return t("common.state.READY");
    },
    textClass: "text-[#157347]",
    badgeBg: "bg-[#ECFDF5] text-[#157347]",
    dot: "#157347",
  },
  CONFLICT: {
    get label() {
      return t("common.state.CONFLICT");
    },
    textClass: "text-[#B45309]",
    badgeBg: "bg-[#FFFBEB] text-[#B45309]",
    dot: "#D97706",
  },
  DONE: {
    get label() {
      return t("common.state.DONE");
    },
    textClass: "text-[#94A3B8] line-through",
    badgeBg: "bg-[#F1F5F9] text-[#94A3B8]",
    dot: "#CBD5E1",
  },
  CANCELLED_NOTICE: {
    get label() {
      return t("common.state.CANCELLED_NOTICE");
    },
    textClass: "text-[#BE123C]",
    badgeBg: "bg-[#FFF1F2] text-[#BE123C]",
    dot: "#E11D48",
  },
};

export interface DayLaneInfo {
  lane: number;
  laneCount: number;
}

/**
 * Computes side-by-side visual lanes for overlapping tasks within one calendar day.
 */
export function computeDayLanes(dayTasks: TaskCard[], minVisualMinutes = 15): Map<string, DayLaneInfo> {
  const result = new Map<string, DayLaneInfo>();
  const intervals = dayTasks
    .filter((t) => !!t.due_at)
    .map((t) => {
      const dt = new Date(t.due_at!);
      const startMin = dt.getHours() * 60 + dt.getMinutes();
      const endMin = Math.max(startMin + minVisualMinutes, startMin + Math.max(15, t.duration_minutes));
      return { taskId: t.task_id, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.taskId.localeCompare(b.taskId));

  if (intervals.length === 0) return result;

  type Interval = (typeof intervals)[number];
  const clusters: Interval[][] = [];
  let currentCluster: Interval[] = [intervals[0]];
  let clusterEnd = intervals[0].endMin;

  for (let i = 1; i < intervals.length; i += 1) {
    const item = intervals[i];
    if (item.startMin < clusterEnd) {
      currentCluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterEnd = item.endMin;
    }
  }
  clusters.push(currentCluster);

  for (const cluster of clusters) {
    const laneEnds: number[] = [];
    const assigned: Array<{ taskId: string; lane: number }> = [];

    for (const item of cluster) {
      let laneIdx = laneEnds.findIndex((end) => end <= item.startMin);
      if (laneIdx === -1) {
        laneIdx = laneEnds.length;
        laneEnds.push(item.endMin);
      } else {
        laneEnds[laneIdx] = item.endMin;
      }
      assigned.push({ taskId: item.taskId, lane: laneIdx });
    }

    const laneCount = Math.max(1, laneEnds.length);
    for (const a of assigned) {
      result.set(a.taskId, { lane: a.lane, laneCount });
    }
  }

  return result;
}

export function canAcceptTask(
  task: TaskCard,
  currentUserId: string,
  membersMap: Record<string, ScopeMember>
): boolean {
  if (task.state !== "PENDING_CONFIRM") return false;
  if (task.pending_handoff_to) {
    return task.pending_handoff_to === currentUserId;
  }
  return (
    task.assignee_id === currentUserId ||
    task.assignee_id === "UNASSIGNED" ||
    task.scope_id.startsWith("personal/") ||
    membersMap[task.assignee_id]?.status === "SHADOW"
  );
}

export function getQuickTimePresetDates(currentDueAt: string | null): {
  plusOneHour: Date;
  todayEvening: Date;
  tomorrowMorning: Date;
} {
  const now = new Date();
  const baseMs = currentDueAt ? Math.max(now.getTime(), new Date(currentDueAt).getTime()) : now.getTime();
  const plusOneHour = new Date(baseMs + 60 * 60 * 1000);
  plusOneHour.setSeconds(0, 0);

  const todayEvening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
  const tomorrowMorning = getTomorrowAtHourDate(10, 0);
  return { plusOneHour, todayEvening, tomorrowMorning };
}

export interface TaskTimingStatus {
  kind: "in_progress" | "overdue" | "due_soon";
  text: string;
  cls: string;
}

export function getTaskTimingStatus(
  task: TaskCard,
  nowMs: number
): TaskTimingStatus | null {
  if (
    !task.due_at ||
    task.time_mode !== "EXACT" ||
    task.state === "DONE" ||
    task.state === "CANCELLED_NOTICE"
  ) {
    return null;
  }
  const startMs = new Date(task.due_at).getTime();
  if (Number.isNaN(startMs)) return null;
  const endMs = startMs + Math.max(15, task.duration_minutes) * 60_000;
  if (nowMs >= endMs) {
    return { kind: "overdue", text: t("common.timing.overdue"), cls: "bg-[#FFFBEB] text-[#B45309]" };
  }
  if (nowMs >= startMs) {
    return { kind: "in_progress", text: t("common.timing.inProgress"), cls: "bg-[#ECFDF5] text-[#157347]" };
  }
  if (startMs - nowMs <= 2 * 60 * 60 * 1000) {
    return { kind: "due_soon", text: t("common.timing.dueSoon"), cls: "bg-[#FFF1F2] text-[#BE123C]" };
  }
  return null;
}

export function canQuickRescheduleTask(
  task: TaskCard,
  currentUserId: string,
  membersMap: Record<string, ScopeMember>
): boolean {
  if (task.state === "DONE" || task.state === "CANCELLED_NOTICE") return false;
  return (
    task.assignee_id === currentUserId ||
    task.scope_id.startsWith("personal/") ||
    membersMap[task.assignee_id]?.status === "SHADOW"
  );
}

const FIFTEEN_MIN_MS = 15 * 60 * 1000;

export function planSlotsAfterNow(
  tasksToMove: TaskCard[],
  allTasks: TaskCard[],
  nowMs: number,
  mode: "after_now" | "tomorrow"
): Array<{ task: TaskCard; newDueIso: string }> {
  const movingIds = new Set(tasksToMove.map((t) => t.task_id));
  const occupied: Array<{ startMs: number; endMs: number; assigneeId: string }> = [];
  for (const t of allTasks) {
    if (movingIds.has(t.task_id)) continue;
    if (t.state === "DONE" || t.state === "CANCELLED_NOTICE") continue;
    if (!t.due_at || t.time_mode !== "EXACT") continue;
    const s = new Date(t.due_at).getTime();
    if (Number.isNaN(s)) continue;
    occupied.push({
      startMs: s,
      endMs: s + Math.max(15, t.duration_minutes) * 60_000,
      assigneeId: t.assignee_id,
    });
  }

  let baseCursor: number;
  if (mode === "after_now") {
    baseCursor = Math.ceil((nowMs + 5 * 60_000) / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS;
  } else {
    const tmr = new Date(nowMs);
    tmr.setDate(tmr.getDate() + 1);
    tmr.setHours(10, 0, 0, 0);
    baseCursor = tmr.getTime();
  }

  const ordered = [...tasksToMove].sort((a, b) => {
    const ta = a.due_at ? new Date(a.due_at).getTime() : 0;
    const tb = b.due_at ? new Date(b.due_at).getTime() : 0;
    return ta - tb || a.task_id.localeCompare(b.task_id);
  });

  const assigneeCursors = new Map<string, number>();
  const planned: Array<{ task: TaskCard; newDueIso: string }> = [];

  for (const task of ordered) {
    const durMs = Math.max(15, task.duration_minutes) * 60_000;
    let cursor = assigneeCursors.get(task.assignee_id) ?? baseCursor;

    let guard = 0;
    while (guard < 200) {
      guard += 1;
      const conflict = occupied.find(
        (ov) => ov.assigneeId === task.assignee_id && ov.startMs < cursor + durMs && ov.endMs > cursor
      );
      if (!conflict) break;
      cursor = Math.max(
        cursor + FIFTEEN_MIN_MS,
        Math.ceil(conflict.endMs / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS
      );
    }

    occupied.push({
      startMs: cursor,
      endMs: cursor + durMs,
      assigneeId: task.assignee_id,
    });
    assigneeCursors.set(
      task.assignee_id,
      Math.ceil((cursor + durMs) / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS
    );
    planned.push({ task, newDueIso: new Date(cursor).toISOString() });
  }

  return planned;
}
