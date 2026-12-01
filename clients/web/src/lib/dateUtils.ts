import type { ScopeMember, TaskCard } from "./types";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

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
    const shortLabel = WEEKDAY_LABELS[d.getDay()];
    const dateLabel = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
    const fullLabel = `${shortLabel} · ${d.getMonth() + 1}月${d.getDate()}日`;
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
  if (isoDateKey === "TBD") return { title: "待定时间", isToday: false };
  const now = new Date();
  const todayKey = toLocalDateKey(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowKey = toLocalDateKey(tomorrow);

  const [y, m, d] = isoDateKey.split("-").map(Number);
  const dateObj = new Date(y, m - 1, d);
  const weekday = WEEKDAY_LABELS[dateObj.getDay()];
  if (isoDateKey === todayKey) {
    return { title: `今天 · ${weekday} · ${m}月${d}日`, isToday: true };
  }
  if (isoDateKey === tomorrowKey) {
    return { title: `明天 · ${weekday} · ${m}月${d}日`, isToday: false };
  }
  return { title: `${weekday} · ${m}月${d}日`, isToday: false };
}

export function formatTimeRange(dueAt: string | null, durationMin: number, timeMode: string): string {
  if (timeMode === "FLEXIBLE") return "本周弹性";
  if (!dueAt || timeMode === "TBD") return "待定";
  const start = new Date(dueAt);
  const sh = String(start.getHours()).padStart(2, "0");
  const sm = String(start.getMinutes()).padStart(2, "0");
  if (durationMin <= 60) return `${sh}:${sm}`;
  const end = new Date(start.getTime() + durationMin * 60000);
  const eh = String(end.getHours()).padStart(2, "0");
  const em = String(end.getMinutes()).padStart(2, "0");
  return `${sh}:${sm}–${eh}:${em}`;
}

export function formatShortDateTime(iso: string | null): string {
  if (!iso) return "待定";
  const d = new Date(iso);
  const wd = WEEKDAY_LABELS[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()} ${wd} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

export function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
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

export const STATE_META: Record<
  string,
  { label: string; textClass: string; badgeBg: string; dot: string }
> = {
  PENDING_CONFIRM: {
    label: "待确认",
    textClass: "text-[#3B5BDB]",
    badgeBg: "bg-[#EEF2FF] text-[#3B5BDB]",
    dot: "#3B5BDB",
  },
  WAITING: {
    label: "等待前置",
    textClass: "text-[#8C857B]",
    badgeBg: "bg-[#F4F1EA] text-[#78716C]",
    dot: "#A8A29E",
  },
  READY: {
    label: "可执行",
    textClass: "text-[#157347]",
    badgeBg: "bg-[#ECFDF5] text-[#157347]",
    dot: "#157347",
  },
  CONFLICT: {
    label: "排期冲突",
    textClass: "text-[#B45309]",
    badgeBg: "bg-[#FFFBEB] text-[#B45309]",
    dot: "#D97706",
  },
  DONE: {
    label: "已完成",
    textClass: "text-[#A8A29E] line-through",
    badgeBg: "bg-[#F4F1EA] text-[#A8A29E]",
    dot: "#D5CEC0",
  },
  CANCELLED_NOTICE: {
    label: "已取消",
    textClass: "text-[#C84B31]",
    badgeBg: "bg-[#FDF1EE] text-[#AD3D26]",
    dot: "#C84B31",
  },
};

export interface DayLaneInfo {
  lane: number;
  laneCount: number;
}

/**
 * Computes side-by-side visual lanes for overlapping tasks within one calendar day.
 */
export function computeDayLanes(dayTasks: TaskCard[]): Map<string, DayLaneInfo> {
  const result = new Map<string, DayLaneInfo>();
  const intervals = dayTasks
    .filter((t) => !!t.due_at)
    .map((t) => {
      const dt = new Date(t.due_at!);
      const startMin = dt.getHours() * 60 + dt.getMinutes();
      const endMin = Math.max(startMin + 15, startMin + Math.max(15, t.duration_minutes));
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
  const tomorrowMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0, 0);
  return { plusOneHour, todayEvening, tomorrowMorning };
}
