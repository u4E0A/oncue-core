import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { api } from "../../lib/api";
import { canQuickRescheduleTask, MAX_TASK_DURATION_MINUTES, type WeekDayInfo } from "../../lib/dateUtils";
import { useGestureCoach } from "../../lib/gestureCoach";
import type { RippleImpact, ScopeMember, TaskCard } from "../../lib/types";
import type { ToastItem } from "../../store/uiStore";
import { PX_PER_HOUR } from "./WeekTaskBlock";

const SNAP_MINUTES = 15;

export interface DragSession {
  task: TaskCard;
  mode: "move" | "resize";
  originClientX: number;
  originClientY: number;
  initialStartMin: number;
  initialDurationMin: number;
  initialDayIdx: number;
  initialDueAtIso: string;
  currentStartMin: number;
  currentDurationMin: number;
  currentDayIdx: number;
  moved: boolean;
}

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

interface UseWeekGridDragOptions {
  tasks: TaskCard[];
  days: WeekDayInfo[];
  visibleDays: Array<{ day: WeekDayInfo; dayIdx: number }>;
  membersMap: Record<string, ScopeMember>;
  gridBoundsRef: React.MutableRefObject<{ startHour: number; hours: number[] }>;
  currentUserId: string;
  openInspector: (taskId: string) => void;
  pushToast: PushToastFn;
  onReschedule: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
}

export function useWeekGridDrag({
  tasks,
  days,
  visibleDays,
  membersMap,
  gridBoundsRef,
  currentUserId,
  openInspector,
  pushToast,
  onReschedule,
}: UseWeekGridDragOptions) {
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [pendingMove, setPendingMove] = useState<{
    taskId: string;
    dueAt: string;
    durationMinutes: number;
  } | null>(null);
  const [ripple, setRipple] = useState<RippleImpact | null>(null);
  const [shakeTaskId, setShakeTaskId] = useState<string | null>(null);
  const [activeCoachKind, setActiveCoachKind] = useState<"move" | "resize" | "other_locked">("move");

  const gridColsRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const rippleRef = useRef<RippleImpact | null>(null);
  const dragMetaRef = useRef<{ downAt: number; maxDist: number }>({ downAt: 0, maxDist: 0 });
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickTaskRef = useRef<string | null>(null);

  const visibleDaysRef = useRef(visibleDays);
  visibleDaysRef.current = visibleDays;

  const hasDraggableTask = tasks.some(
    (t) =>
      Boolean(t.due_at) &&
      t.time_mode !== "TBD" &&
      canQuickRescheduleTask(t, currentUserId, membersMap)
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
    if (otherCardCoach.open) setActiveCoachKind("other_locked");
    else if (resizeCoach.open) setActiveCoachKind("resize");
    else if (dragCoach.open) setActiveCoachKind("move");
  }, [dragCoach.open, resizeCoach.open, otherCardCoach.open]);

  const dragProposedIso = useMemo(() => {
    if (!drag || !drag.moved) return null;
    if (drag.mode === "resize") return drag.initialDueAtIso;
    const dayInfo = days[drag.currentDayIdx];
    if (!dayInfo) return null;
    const d = new Date(dayInfo.dateObj);
    d.setHours(Math.floor(drag.currentStartMin / 60), drag.currentStartMin % 60, 0, 0);
    return d.toISOString();
  }, [drag, days]);

  useEffect(() => {
    setRipple(null);
    if (!drag || !drag.moved || !dragProposedIso) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.ripplePreview(
          drag.task.task_id,
          dragProposedIso,
          drag.currentDurationMin
        );
        if (!cancelled) setRipple(res);
      } catch {
        if (!cancelled) setRipple(null);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [drag?.task.task_id, drag?.moved, drag?.currentDurationMin, dragProposedIso]);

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
      initialDueAtIso: task.due_at!,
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
        const curVisible = visibleDaysRef.current;
        const colCount = curVisible.length || 7;
        const rectWidth = gridColsRef.current?.getBoundingClientRect().width ?? 0;
        const colWidth = rectWidth > 0 ? rectWidth / colCount : 150;
        const colDelta = Math.round(dx / colWidth);
        const initialPos = curVisible.findIndex((item) => item.dayIdx === cur.initialDayIdx);
        const basePos = initialPos >= 0 ? initialPos : 0;
        const nextPos = Math.max(0, Math.min(colCount - 1, basePos + colDelta));
        const nextDayIdx =
          curVisible[nextPos]?.dayIdx ?? Math.max(0, Math.min(6, cur.initialDayIdx + colDelta));
        const nextStart = Math.max(
          0,
          Math.min(23 * 60 + 45, cur.initialStartMin + deltaMinSnap)
        );
        void gridBoundsRef.current;
        nextSession = {
          ...cur,
          moved,
          currentDayIdx: nextDayIdx,
          currentStartMin: nextStart,
        };
      } else {
        const nextDur = Math.max(
          15,
          Math.min(MAX_TASK_DURATION_MINUTES, cur.initialDurationMin + deltaMinSnap)
        );
        nextSession = { ...cur, moved, currentDurationMin: nextDur };
      }
      dragRef.current = nextSession;
      setDrag(nextSession);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    const onPointerCancel = () => {
      cleanup();
      dragRef.current = null;
      setDrag(null);
      rippleRef.current = null;
      setRipple(null);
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

      suppressClickTaskRef.current = active.task.task_id;
      window.setTimeout(() => {
        if (suppressClickTaskRef.current === active.task.task_id) {
          suppressClickTaskRef.current = null;
        }
      }, 0);

      if (activeRipple?.has_hard_conflict) {
        pushToast({ message: t("workspace.week.hardConflictToast"), tone: "warn" });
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

      let nextIso: string;
      if (active.mode === "resize") {
        nextIso = active.initialDueAtIso;
      } else {
        const dayInfo = days[active.currentDayIdx];
        if (!dayInfo) return;
        const d = new Date(dayInfo.dateObj);
        d.setHours(Math.floor(active.currentStartMin / 60), active.currentStartMin % 60, 0, 0);
        nextIso = d.toISOString();
      }
      setPendingMove({
        taskId: active.task.task_id,
        dueAt: nextIso,
        durationMinutes: active.currentDurationMin,
      });
      try {
        await onReschedule(active.task, nextIso, active.currentDurationMin);
        if (active.mode === "resize") resizeCoach.recordSuccess();
        else dragCoach.recordSuccess();
      } finally {
        setPendingMove(null);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerCancel, { once: true });
  };

  const probeBlockedDrag = (e: React.PointerEvent, task: TaskCard) => {
    e.stopPropagation();
    dragCleanupRef.current?.();
    const ox = e.clientX;
    const oy = e.clientY;
    let triedDrag = false;
    const onMove = (mv: PointerEvent) => {
      if (Math.hypot(mv.clientX - ox, mv.clientY - oy) > 8) triedDrag = true;
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    const onUp = () => {
      cleanup();
      if (triedDrag) {
        suppressClickTaskRef.current = task.task_id;
        window.setTimeout(() => {
          if (suppressClickTaskRef.current === task.task_id) suppressClickTaskRef.current = null;
        }, 250);
        setShakeTaskId(task.task_id);
        window.setTimeout(() => setShakeTaskId((cur) => (cur === task.task_id ? null : cur)), 380);
        setActiveCoachKind("other_locked");
        otherCardCoach.recordFailure();
      }
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
  };

  const shownCoach =
    activeCoachKind === "other_locked" && otherCardCoach.open
      ? otherCardCoach
      : activeCoachKind === "resize" && resizeCoach.open
        ? resizeCoach
        : dragCoach;

  return {
    drag,
    pendingMove,
    ripple,
    shakeTaskId,
    gridColsRef,
    suppressClickTaskRef,
    shownCoach,
    startDrag,
    probeBlockedDrag,
  };
}
