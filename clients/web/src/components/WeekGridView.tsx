import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { api } from "../lib/api";
import {
  computeDayLanes,
  formatTimeRange,
  getWeekDays,
  STATE_META,
  toLocalDateKey,
} from "../lib/dateUtils";
import { useGestureCoach } from "../lib/gestureCoach";
import type { RippleImpact, Scope, ScopeMember, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";

interface WeekGridViewProps {
  tasks: TaskCard[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  llmConfigured?: boolean;
  onReschedule: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
}

const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
const START_HOUR = 8;
const PX_PER_HOUR = 56;
const SNAP_MINUTES = 15;

interface DragSession {
  task: TaskCard;
  mode: "move" | "resize";
  originClientX: number;
  originClientY: number;
  initialStartMin: number;
  initialDurationMin: number;
  initialDayIdx: number;
  currentStartMin: number;
  currentDurationMin: number;
  currentDayIdx: number;
  moved: boolean;
}

export function WeekGridView({
  tasks,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  llmConfigured = false,
  onReschedule,
}: WeekGridViewProps) {
  const {
    weekOffset,
    shiftWeek,
    resetWeek,
    openInspector,
    setComposerPrefill,
    setQuickCreateSlot,
    pushToast,
  } = useUIStore();
  const days = useMemo(() => getWeekDays(weekOffset), [weekOffset]);
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [ripple, setRipple] = useState<RippleImpact | null>(null);
  const [shakeTaskId, setShakeTaskId] = useState<string | null>(null);
  const [activeCoachKind, setActiveCoachKind] = useState<"move" | "resize" | "other_locked">("move");
  const [nowMinutes, setNowMinutes] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });

  const gridColsRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const rippleRef = useRef<RippleImpact | null>(null);
  const dragMetaRef = useRef<{ downAt: number; maxDist: number }>({ downAt: 0, maxDist: 0 });
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickTaskRef = useRef<string | null>(null);
  const hasDraggableTask = tasks.some(
    (t) =>
      Boolean(t.due_at) &&
      t.time_mode !== "TBD" &&
      t.state !== "DONE" &&
      t.state !== "CANCELLED_NOTICE" &&
      (t.assignee_id === currentUserId || t.scope_id.startsWith("personal/")),
  );
  const dragCoach = useGestureCoach("week_drag_reschedule", { autoShow: hasDraggableTask });
  const resizeCoach = useGestureCoach("week_resize_duration", { autoShow: false });
  const otherCardCoach = useGestureCoach("week_other_card_locked", { autoShow: false });

  useEffect(() => {
    rippleRef.current = ripple;
  }, [ripple]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (otherCardCoach.open) {
      setActiveCoachKind("other_locked");
    } else if (resizeCoach.open) {
      setActiveCoachKind("resize");
    } else if (dragCoach.open) {
      setActiveCoachKind("move");
    }
  }, [dragCoach.open, resizeCoach.open, otherCardCoach.open]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const n = new Date();
      setNowMinutes(n.getHours() * 60 + n.getMinutes());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Build proposed ISO from current drag session
  const dragProposedIso = useMemo(() => {
    if (!drag || !drag.moved) return null;
    const dayInfo = days[drag.currentDayIdx];
    if (!dayInfo) return null;
    const d = new Date(dayInfo.dateObj);
    d.setHours(Math.floor(drag.currentStartMin / 60), drag.currentStartMin % 60, 0, 0);
    return d.toISOString();
  }, [drag, days]);

  // 200ms debounced ripple preview while dragging
  useEffect(() => {
    if (!drag || !drag.moved || !dragProposedIso) {
      setRipple(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.ripplePreview(
          drag.task.task_id,
          dragProposedIso,
          drag.currentDurationMin
        );
        setRipple(res);
      } catch {
        setRipple(null);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [drag, dragProposedIso]);

  const startDrag = (
    e: React.PointerEvent,
    task: TaskCard,
    mode: "move" | "resize",
    dayIdx: number,
    startMin: number
  ) => {
    if (task.state === "DONE" || task.state === "CANCELLED_NOTICE") return;
    if (task.assignee_id !== currentUserId && !task.scope_id.startsWith("personal/")) return;
    e.stopPropagation();
    dragCleanupRef.current?.();
    dragMetaRef.current = { downAt: Date.now(), maxDist: 0 };
    const initialSession: DragSession = {
      task,
      mode,
      originClientX: e.clientX,
      originClientY: e.clientY,
      initialStartMin: startMin,
      initialDurationMin: task.duration_minutes,
      initialDayIdx: dayIdx,
      currentStartMin: startMin,
      currentDurationMin: task.duration_minutes,
      currentDayIdx: dayIdx,
      moved: false,
    };
    dragRef.current = initialSession;
    setDrag(initialSession);

    const onPointerMove = (mv: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dx = mv.clientX - cur.originClientX;
      const dy = mv.clientY - cur.originClientY;
      const dist = Math.hypot(dx, dy);
      dragMetaRef.current.maxDist = Math.max(dragMetaRef.current.maxDist, dist);
      const moved = cur.moved || dist > 5;
      const deltaMinRaw = (dy / PX_PER_HOUR) * 60;
      const deltaMinSnap = Math.round(deltaMinRaw / SNAP_MINUTES) * SNAP_MINUTES;

      let nextSession: DragSession;
      if (cur.mode === "move") {
        const rectWidth = gridColsRef.current?.getBoundingClientRect().width ?? 0;
        const colWidth = rectWidth > 0 ? rectWidth / 7 : 150;
        const colDelta = Math.round(dx / colWidth);
        const nextDayIdx = Math.max(0, Math.min(6, cur.initialDayIdx + colDelta));
        const maxStart = (HOURS[HOURS.length - 1] + 1) * 60 - cur.initialDurationMin;
        const nextStart = Math.max(
          START_HOUR * 60,
          Math.min(maxStart, cur.initialStartMin + deltaMinSnap)
        );
        nextSession = {
          ...cur,
          moved,
          currentDayIdx: nextDayIdx,
          currentStartMin: nextStart,
        };
      } else {
        const nextDur = Math.max(15, Math.min(8 * 60, cur.initialDurationMin + deltaMinSnap));
        nextSession = { ...cur, moved, currentDurationMin: nextDur };
      }
      dragRef.current = nextSession;
      setDrag(nextSession);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onPointerUp = async () => {
      cleanup();
      const active = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      const activeRipple = rippleRef.current;
      rippleRef.current = null;
      setRipple(null);
      if (!active) return;

      const elapsed = Date.now() - dragMetaRef.current.downAt;
      const maxDist = dragMetaRef.current.maxDist;

      if (!active.moved) {
        if (elapsed >= 320 && maxDist >= 3) {
          if (active.mode === "resize") {
            setActiveCoachKind("resize");
            resizeCoach.recordFailure();
          } else {
            setActiveCoachKind("move");
            dragCoach.recordFailure();
          }
          return;
        }
        openInspector(active.task.task_id);
        return;
      }

      if (activeRipple?.has_hard_conflict) {
        pushToast({ message: "目标时段撞上刚性锁定安排，已恢复原位", tone: "warn" });
        setActiveCoachKind("move");
        dragCoach.recordFailure();
        return;
      }

      if (
        active.mode === "move" &&
        active.currentDayIdx === active.initialDayIdx &&
        active.currentStartMin === active.initialStartMin
      ) {
        setActiveCoachKind("move");
        dragCoach.recordFailure();
        return;
      }
      if (
        active.mode === "resize" &&
        active.currentDurationMin === active.initialDurationMin
      ) {
        setActiveCoachKind("resize");
        resizeCoach.recordFailure();
        return;
      }

      const dayInfo = days[active.currentDayIdx];
      if (!dayInfo) return;
      const d = new Date(dayInfo.dateObj);
      d.setHours(Math.floor(active.currentStartMin / 60), active.currentStartMin % 60, 0, 0);
      await onReschedule(active.task, d.toISOString(), active.currentDurationMin);
      if (active.mode === "resize") {
        resizeCoach.recordSuccess();
      } else {
        dragCoach.recordSuccess();
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
  };

  const totalH = HOURS.length * PX_PER_HOUR;
  const weekRangeLabel = `${days[0].dateLabel} – ${days[6].dateLabel}`;
  const currentLineTop = ((nowMinutes - START_HOUR * 60) / 60) * PX_PER_HOUR;
  const nowStamp = `${String(Math.floor(nowMinutes / 60)).padStart(2, "0")}:${String(
    nowMinutes % 60
  ).padStart(2, "0")}`;

  const probeBlockedDrag = (e: React.PointerEvent, task: TaskCard) => {
    e.stopPropagation();
    const ox = e.clientX;
    const oy = e.clientY;
    let triedDrag = false;
    const onMove = (mv: PointerEvent) => {
      if (Math.hypot(mv.clientX - ox, mv.clientY - oy) > 8) {
        triedDrag = true;
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      if (triedDrag) {
        suppressClickTaskRef.current = task.task_id;
        window.setTimeout(() => {
          if (suppressClickTaskRef.current === task.task_id) {
            suppressClickTaskRef.current = null;
          }
        }, 250);
        setShakeTaskId(task.task_id);
        window.setTimeout(() => setShakeTaskId((cur) => (cur === task.task_id ? null : cur)), 380);
        setActiveCoachKind("other_locked");
        otherCardCoach.recordFailure();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  const shownCoach =
    activeCoachKind === "other_locked" && otherCardCoach.open
      ? otherCardCoach
      : activeCoachKind === "resize" && resizeCoach.open
        ? resizeCoach
        : dragCoach;

  return (
    <div className="relative flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="上一周"
            onClick={() => shiftWeek(-1)}
            className="rounded-lg border border-[#E6E1D6] bg-white p-1.5 text-[#57534E] hover:bg-[#F4F1EA]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetWeek}
            className="rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1 text-xs font-medium text-[#1C1917] hover:bg-[#F4F1EA]"
          >
            本周
          </button>
          <button
            type="button"
            aria-label="下一周"
            onClick={() => shiftWeek(1)}
            className="rounded-lg border border-[#E6E1D6] bg-white p-1.5 text-[#57534E] hover:bg-[#F4F1EA]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <span className="font-mono-num ml-2 text-xs text-[#78716C]">{weekRangeLabel}</span>
        </div>
      </div>

      <GestureCoachPopover
        coach={shownCoach}
        className="absolute right-0 top-9 z-40"
      />

      <div className="overflow-x-auto rounded-xl border border-[#E6E1D6] bg-white shadow-[0_2px_10px_rgba(28,25,23,0.03)]">
        <div className="min-w-[680px]">
          {/* 7-Day Column Header */}
          <div className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))] border-b border-[#E6E1D6] bg-[#F4F1EA] text-xs">
            <div className="font-mono-num px-1.5 py-2 text-right text-[10px] text-[#78716C]">
              时间
            </div>
            {days.map((d, dayIdx) => {
              const isDragTarget = Boolean(drag?.moved && drag.currentDayIdx === dayIdx);
              return (
                <div
                  key={d.isoDate}
                  className={`flex items-center justify-between border-l border-[#E6E1D6] px-1.5 py-2 transition-colors ${
                    isDragTarget ? "bg-[#FDF1EE]" : d.isToday ? "bg-[#FDF1EE]/50" : ""
                  }`}
                >
                  <strong className={d.isToday || isDragTarget ? "text-[#C84B31]" : "text-[#1C1917]"}>
                    {d.shortLabel}
                  </strong>
                  <span
                    className={`font-mono-num text-[11px] ${
                      d.isToday
                        ? "rounded-md bg-[#C84B31] px-1.5 py-0.5 font-medium text-white"
                        : "text-[#78716C]"
                    }`}
                  >
                    {d.dateLabel}
                  </span>
                </div>
              );
            })}
          </div>

          {/* 7-Day Time Canvas */}
          <div className="relative grid grid-cols-[52px_1fr]" style={{ height: totalH }}>
            <div className="relative bg-[#FBF9F5]">
              {HOURS.map((h, i) => (
                <div
                  key={h}
                  className="font-mono-num absolute right-2 text-[10px] text-[#A8A29E]"
                  style={{ top: Math.max(2, i * PX_PER_HOUR - 7) }}
                >
                  {String(h).padStart(2, "0")}:00
                </div>
              ))}
            </div>

            <div ref={gridColsRef} className="relative grid grid-cols-7">
              {days.map((d, dayIdx) => {
                const dayTasks = tasks.filter(
                  (t) =>
                    t.due_at &&
                    t.time_mode !== "FLEXIBLE" &&
                    toLocalDateKey(new Date(t.due_at)) === d.isoDate
                );
                const lanesMap = computeDayLanes(dayTasks);
                const isDragTargetCol = Boolean(drag?.moved && drag.currentDayIdx === dayIdx);

                return (
                  <div
                    key={d.isoDate}
                    className={`relative border-l border-[#E6E1D6] ${
                      isDragTargetCol
                        ? "bg-[#FDF1EE]/35"
                        : d.isToday
                          ? "bg-[#FDF1EE]/20"
                          : "bg-white"
                    }`}
                  >
                    {HOURS.map((h) => {
                      const hh = String(h).padStart(2, "0");
                      const slotDueLocal = `${d.isoDate}T${hh}:00`;
                      const slotLabel = `${d.fullLabel} ${hh}:00`;
                      return (
                        <button
                          key={h}
                          type="button"
                          title={`点击在此时间段新建 (${slotLabel})`}
                          onClick={() => {
                            if (llmConfigured) {
                              setComposerPrefill(`${d.shortLabel} ${hh}:00 `);
                              pushToast({
                                message: `已预填 ${slotLabel}`,
                                tone: "info",
                              });
                            } else {
                              setQuickCreateSlot({
                                dueLocal: slotDueLocal,
                                label: slotLabel,
                              });
                            }
                          }}
                          className="group/slot flex w-full items-start justify-start border-b border-[#EFECE4] px-1.5 pt-1 text-[10px] text-transparent transition-colors hover:bg-[#FDF1EE]/65 hover:text-[#C84B31]"
                          style={{ height: PX_PER_HOUR }}
                        >
                          <span className="font-mono-num pointer-events-none">+ {hh}:00</span>
                        </button>
                      );
                    })}

                    {/* Live Current Time Cue Needle on Today */}
                    {d.isToday && currentLineTop >= 0 && currentLineTop <= totalH && (
                      <div
                        className="pointer-events-none absolute left-0 right-0 z-20 flex -translate-y-1/2 items-center"
                        style={{ top: currentLineTop }}
                      >
                        <span className="font-mono-num -ml-0.5 rounded bg-[#C84B31] px-1 py-0.5 text-[9px] font-semibold leading-none text-white shadow-2xs">
                          {nowStamp}
                        </span>
                        <div className="h-[1.5px] flex-1 bg-[#C84B31]" />
                      </div>
                    )}

                    {/* Actual Scheduled Task Blocks */}
                    {dayTasks.map((t) => {
                      const dt = new Date(t.due_at!);
                      const startMin = dt.getHours() * 60 + dt.getMinutes();
                      const top = Math.max(0, ((startMin - START_HOUR * 60) / 60) * PX_PER_HOUR + 2);
                      const height = Math.max(46, (t.duration_minutes / 60) * PX_PER_HOUR - 4);
                      const laneInfo = lanesMap.get(t.task_id) ?? { lane: 0, laneCount: 1 };
                      const leftPct = (laneInfo.lane / laneInfo.laneCount) * 100;
                      const widthPct = 100 / laneInfo.laneCount;
                      const sc = scopesById[t.scope_id];
                      const accent = sc?.accent_color || "#C84B31";
                      const canDrag =
                        t.state !== "DONE" &&
                        t.state !== "CANCELLED_NOTICE" &&
                        (t.assignee_id === currentUserId || t.scope_id.startsWith("personal/"));
                      const isShadowTask = membersMap[t.assignee_id]?.status === "SHADOW";
                      const isBeingDragged = drag?.moved && drag.task.task_id === t.task_id;
                      const rippleImpact = ripple?.downstream_impacts.find(
                        (imp) => imp.task_id === t.task_id && imp.requires_shift
                      );

                      return (
                        <div key={t.task_id}>
                          <motion.div
                            animate={
                              shakeTaskId === t.task_id
                                ? { x: [0, -5, 5, -3, 0] }
                                : undefined
                            }
                            transition={{ duration: 0.32 }}
                            onPointerDown={
                              canDrag
                                ? (e) => startDrag(e, t, "move", dayIdx, startMin)
                                : (e) => probeBlockedDrag(e, t)
                            }
                            onClick={
                              !canDrag
                                ? (e) => {
                                    e.stopPropagation();
                                    if (suppressClickTaskRef.current === t.task_id) return;
                                    openInspector(t.task_id);
                                  }
                                : undefined
                            }
                            style={{
                              top,
                              height,
                              left: `calc(${leftPct}% + 3px)`,
                              width: `calc(${widthPct}% - 6px)`,
                              borderLeftWidth: 3,
                              borderLeftColor: accent,
                            }}
                            className={`group absolute z-10 flex select-none flex-col justify-between overflow-hidden rounded-lg border border-[#E6E1D6] px-2 py-1 text-left leading-tight shadow-2xs transition-shadow hover:shadow-md ${
                              canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                            } ${
                              isBeingDragged
                                ? "border-dashed border-[#A8A29E] bg-[#F4F1EA]/70 opacity-45"
                                : t.state === "WAITING"
                                  ? "bg-[#F4F1EA]/85 opacity-80"
                                  : canDrag
                                    ? "bg-white"
                                    : "bg-[#F7F4EE]"
                            } ${t.rigidity === "HARD_LOCK" ? "cue-hard-lock-stripe" : ""}`}
                          >
                            <div className="min-w-0">
                              <div
                                className="flex items-center justify-between text-[10px] font-medium leading-none"
                                style={{ color: accent }}
                              >
                                <span className="truncate">
                                  {sc?.effective_tier === "PERSONAL" ? "私事" : sc?.name || ""}
                                  {(showAssignee || (t.assignee_id !== currentUserId && isShadowTask))
                                    ? ` · ${membersMap[t.assignee_id]?.display_name || t.assignee_id}`
                                    : ""}
                                </span>
                                {t.rigidity === "HARD_LOCK" && <Lock className="h-2.5 w-2.5 shrink-0" />}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] font-semibold leading-snug text-[#1C1917]">
                                {t.title}
                              </div>
                            </div>

                            <div className="font-mono-num flex items-center justify-between text-[10px] leading-none text-[#78716C]">
                              <span>{formatTimeRange(t.due_at, t.duration_minutes, t.time_mode)}</span>
                              <span className={STATE_META[t.state]?.textClass}>
                                {STATE_META[t.state]?.label}
                              </span>
                            </div>

                            {/* Bottom Resize Handle (for draggable tasks only) */}
                            {canDrag && (
                              <div
                                onPointerDown={(e) => startDrag(e, t, "resize", dayIdx, startMin)}
                                title="调整预估时长"
                                className="absolute bottom-0 left-0 right-0 h-2 cursor-ns-resize opacity-0 transition-opacity group-hover:opacity-100"
                              />
                            )}
                          </motion.div>

                          {/* Ripple Downstream Shift Dashed Preview */}
                          {rippleImpact?.projected_due_at && (
                            <div
                              style={{
                                top: Math.max(
                                  0,
                                  ((new Date(rippleImpact.projected_due_at).getHours() * 60 +
                                    new Date(rippleImpact.projected_due_at).getMinutes() -
                                    START_HOUR * 60) /
                                    60) *
                                    PX_PER_HOUR +
                                    2
                                ),
                                height,
                              }}
                              className="pointer-events-none absolute left-1 right-1 z-20 flex flex-col justify-between rounded-lg border border-dashed border-[#D97706] bg-[#FFFBEB]/92 px-2 py-1 text-[10px] text-[#92400E]"
                            >
                              <span className="font-semibold">顺延预览：{t.title}</span>
                              <span className="font-mono-num">
                                →{" "}
                                {String(new Date(rippleImpact.projected_due_at).getHours()).padStart(
                                  2,
                                  "0"
                                )}
                                :
                                {String(
                                  new Date(rippleImpact.projected_due_at).getMinutes()
                                ).padStart(2, "0")}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Floating Drag Preview Ghost */}
                    {drag?.moved && drag.currentDayIdx === dayIdx && (
                      <div
                        style={{
                          top: Math.max(
                            0,
                            ((drag.currentStartMin - START_HOUR * 60) / 60) * PX_PER_HOUR + 2
                          ),
                          height: Math.max(46, (drag.currentDurationMin / 60) * PX_PER_HOUR - 4),
                        }}
                        className={`pointer-events-none absolute left-1 right-1 z-30 flex flex-col justify-between rounded-lg border-2 px-2 py-1.5 text-left shadow-lg ${
                          ripple?.has_hard_conflict
                            ? "border-[#D97706] bg-[#FFFBEB] text-[#92400E]"
                            : "border-[#C84B31] bg-[#FDF1EE] text-[#7A271A]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] font-semibold">{drag.task.title}</span>
                          <span className="font-mono-num shrink-0 text-[10px] opacity-80">
                            {drag.currentDurationMin}m
                          </span>
                        </div>
                        <div className="font-mono-num flex items-center justify-between text-[10px]">
                          <span>
                            {String(Math.floor(drag.currentStartMin / 60)).padStart(2, "0")}:
                            {String(drag.currentStartMin % 60).padStart(2, "0")}–
                            {String(
                              Math.floor((drag.currentStartMin + drag.currentDurationMin) / 60)
                            ).padStart(2, "0")}
                            :
                            {String((drag.currentStartMin + drag.currentDurationMin) % 60).padStart(
                              2,
                              "0"
                            )}
                          </span>
                          <span className="font-medium">
                            {ripple?.has_hard_conflict
                              ? "撞上刚性锁"
                              : ripple?.causes_cascade
                                ? `顺延 ${ripple.downstream_impacts.filter((d) => d.requires_shift).length} 项`
                                : "无冲突"}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
