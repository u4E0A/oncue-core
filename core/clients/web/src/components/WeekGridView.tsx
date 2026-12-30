import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n";
import {
  computeSegmentLanes,
  getWeekDays,
  projectIntervalToDaySegments,
  projectTasksToWeekSegments,
  type DayTimeSegment,
} from "../lib/dateUtils";
import type { Scope, ScopeMember, TaskCard } from "../lib/types";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";
import { useWeekGridDrag } from "./weekgrid/useWeekGridDrag";
import { WeekDayHeader } from "./weekgrid/WeekDayHeader";
import { PX_PER_HOUR, WeekDragGhost, WeekTaskBlock } from "./weekgrid/WeekTaskBlock";

interface WeekGridViewProps {
  tasks: TaskCard[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  llmConfigured?: boolean;
  onReschedule: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
}

const DEFAULT_START_HOUR = 8;
const DEFAULT_END_HOUR = 22;

export function WeekGridView({
  tasks,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  llmConfigured = false,
  onReschedule,
}: WeekGridViewProps) {
  const { t } = useT();
  const {
    weekOffset,
    shiftWeek,
    resetWeek,
    openInspector,
    setComposerPrefill,
    setQuickCreateSlot,
    pushToast,
  } = useUIStore(
    useShallow((s) => ({
      weekOffset: s.weekOffset,
      shiftWeek: s.shiftWeek,
      resetWeek: s.resetWeek,
      openInspector: s.openInspector,
      setComposerPrefill: s.setComposerPrefill,
      setQuickCreateSlot: s.setQuickCreateSlot,
      pushToast: s.pushToast,
    }))
  );
  const days = useMemo(() => getWeekDays(weekOffset), [weekOffset]);
  const [mobileSpan, setMobileSpan] = useState<1 | 3 | 7>(3);
  const [mobileStartIdx, setMobileStartIdx] = useState<number | null>(null);
  const isNarrow = useMediaQuery("(max-width: 767px)");
  const nowMs = useMinuteClock();
  const nowDate = new Date(nowMs);
  const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();

  useEffect(() => {
    setMobileStartIdx(null);
  }, [mobileSpan]);

  const effectiveMobileStart = useMemo(() => {
    if (!isNarrow || mobileSpan === 7) return 0;
    const maxStart = 7 - mobileSpan;
    if (mobileStartIdx !== null) {
      return Math.max(0, Math.min(maxStart, mobileStartIdx));
    }
    const todayPos = days.findIndex((day) => day.isToday);
    const anchor = todayPos >= 0 ? todayPos : 0;
    return Math.max(0, Math.min(maxStart, anchor));
  }, [days, isNarrow, mobileSpan, mobileStartIdx]);

  const visibleDays = useMemo(() => {
    const indexed = days.map((day, dayIdx) => ({ day, dayIdx }));
    if (!isNarrow || mobileSpan === 7) return indexed;
    return indexed.slice(effectiveMobileStart, effectiveMobileStart + mobileSpan);
  }, [days, isNarrow, mobileSpan, effectiveMobileStart]);

  const handleResetToToday = () => {
    setMobileStartIdx(null);
    resetWeek();
  };

  const handlePrevWindow = () => {
    if (!isNarrow || mobileSpan === 7) {
      shiftWeek(-1);
      return;
    }
    const maxStart = 7 - mobileSpan;
    if (effectiveMobileStart <= 0) {
      shiftWeek(-1);
      setMobileStartIdx(maxStart);
    } else {
      setMobileStartIdx(Math.max(0, effectiveMobileStart - mobileSpan));
    }
  };

  const handleNextWindow = () => {
    if (!isNarrow || mobileSpan === 7) {
      shiftWeek(1);
      return;
    }
    const maxStart = 7 - mobileSpan;
    if (effectiveMobileStart >= maxStart) {
      shiftWeek(1);
      setMobileStartIdx(0);
    } else {
      setMobileStartIdx(Math.min(maxStart, effectiveMobileStart + mobileSpan));
    }
  };

  const gridBoundsRef = useRef<{ startHour: number; hours: number[] }>({
    startHour: DEFAULT_START_HOUR,
    hours: Array.from(
      { length: DEFAULT_END_HOUR - DEFAULT_START_HOUR + 1 },
      (_, i) => DEFAULT_START_HOUR + i
    ),
  });

  const {
    drag,
    pendingMove,
    ripple,
    shakeTaskId,
    gridColsRef,
    suppressClickTaskRef,
    shownCoach,
    startDrag,
    probeBlockedDrag,
  } = useWeekGridDrag({
    tasks,
    days,
    visibleDays,
    membersMap,
    gridBoundsRef,
    currentUserId,
    openInspector,
    pushToast,
    onReschedule,
  });

  const effectiveTasks = useMemo(() => {
    if (!pendingMove) return tasks;
    return tasks.map((t) =>
      t.task_id === pendingMove.taskId
        ? { ...t, due_at: pendingMove.dueAt, duration_minutes: pendingMove.durationMinutes }
        : t
    );
  }, [tasks, pendingMove]);

  const segmentsByDay = useMemo(() => {
    const visibleDates = new Set(days.map((d) => d.isoDate));
    return projectTasksToWeekSegments(effectiveTasks, visibleDates);
  }, [days, effectiveTasks]);

  const dragSegmentsByDay = useMemo(() => {
    const map = new Map<string, DayTimeSegment<null>>();
    if (!drag?.moved) return map;
    const visibleDates = new Set(days.map((d) => d.isoDate));
    const dragStart =
      drag.mode === "resize"
        ? new Date(drag.initialDueAtIso)
        : (() => {
            const base = days[drag.currentDayIdx]?.dateObj;
            if (!base) return null;
            const d = new Date(base);
            d.setHours(
              Math.floor(drag.currentStartMin / 60),
              drag.currentStartMin % 60,
              0,
              0
            );
            return d;
          })();
    if (!dragStart || Number.isNaN(dragStart.getTime())) return map;
    const dragEnd = new Date(dragStart.getTime() + drag.currentDurationMin * 60_000);
    for (const seg of projectIntervalToDaySegments({
      id: drag.task.task_id,
      item: null,
      start: dragStart,
      end: dragEnd,
    })) {
      if (!visibleDates.has(seg.dayKey)) continue;
      map.set(seg.dayKey, seg);
    }
    return map;
  }, [drag, days]);

  const rippleSegmentsByDay = useMemo(() => {
    const map = new Map<string, DayTimeSegment<{ task: TaskCard; projStart: Date }>[]>();
    if (!ripple?.downstream_impacts?.length) return map;
    const visibleDates = new Set(days.map((d) => d.isoDate));
    const tasksById = new Map(effectiveTasks.map((t) => [t.task_id, t]));
    for (const imp of ripple.downstream_impacts) {
      if (!imp.requires_shift || !imp.projected_due_at) continue;
      const targetTask = tasksById.get(imp.task_id);
      if (!targetTask) continue;
      const projStart = new Date(imp.projected_due_at);
      if (Number.isNaN(projStart.getTime())) continue;
      const projEnd = new Date(
        projStart.getTime() + Math.max(15, targetTask.duration_minutes) * 60_000
      );
      for (const seg of projectIntervalToDaySegments({
        id: `ripple:${targetTask.task_id}`,
        item: { task: targetTask, projStart },
        start: projStart,
        end: projEnd,
      })) {
        if (!visibleDates.has(seg.dayKey)) continue;
        const arr = map.get(seg.dayKey) ?? [];
        arr.push(seg);
        map.set(seg.dayKey, arr);
      }
    }
    return map;
  }, [ripple, days, effectiveTasks]);

  const { startHour, hours } = useMemo(() => {
    let minHour = DEFAULT_START_HOUR;
    let maxHour = DEFAULT_END_HOUR;
    for (const daySegments of segmentsByDay.values()) {
      for (const seg of daySegments) {
        minHour = Math.min(minHour, Math.floor(seg.startMin / 60));
        maxHour = Math.max(maxHour, Math.floor(Math.max(0, seg.endMin - 1) / 60));
      }
    }
    for (const seg of dragSegmentsByDay.values()) {
      minHour = Math.min(minHour, Math.floor(seg.startMin / 60));
      maxHour = Math.max(maxHour, Math.floor(Math.max(0, seg.endMin - 1) / 60));
    }
    for (const dayRipples of rippleSegmentsByDay.values()) {
      for (const seg of dayRipples) {
        minHour = Math.min(minHour, Math.floor(seg.startMin / 60));
        maxHour = Math.max(maxHour, Math.floor(Math.max(0, seg.endMin - 1) / 60));
      }
    }
    const clampedMin = Math.max(0, minHour);
    const clampedMax = Math.min(23, Math.max(clampedMin, maxHour));
    const computedHours = Array.from(
      { length: clampedMax - clampedMin + 1 },
      (_, i) => clampedMin + i
    );
    return { startHour: clampedMin, hours: computedHours };
  }, [segmentsByDay, dragSegmentsByDay, rippleSegmentsByDay]);

  const prevStartHourRef = useRef(startHour);
  useLayoutEffect(() => {
    gridBoundsRef.current = { startHour, hours };
    if (drag?.moved && prevStartHourRef.current !== startHour && typeof window !== "undefined") {
      const deltaPx = (prevStartHourRef.current - startHour) * PX_PER_HOUR;
      if (deltaPx !== 0) {
        window.scrollBy(0, deltaPx);
      }
    }
    prevStartHourRef.current = startHour;
  }, [startHour, hours, drag?.moved]);
  useEffect(() => {
    gridBoundsRef.current = { startHour, hours };
  }, [startHour, hours]);

  const totalH = hours.length * PX_PER_HOUR;
  const weekRangeLabel =
    isNarrow && mobileSpan < 7 && visibleDays.length > 0
      ? visibleDays.length === 1
        ? visibleDays[0].day.dateLabel
        : `${visibleDays[0].day.dateLabel} – ${visibleDays[visibleDays.length - 1].day.dateLabel}`
      : `${days[0].dateLabel} – ${days[6].dateLabel}`;
  const weekOffsetPrefix =
    weekOffset === 0
      ? null
      : weekOffset === 1
        ? t("workspace.week.nextWeek")
        : weekOffset === -1
          ? t("workspace.week.lastWeek")
          : weekOffset > 1
            ? t("workspace.week.weeksAhead", { count: weekOffset })
            : t("workspace.week.weeksAgo", { count: Math.abs(weekOffset) });
  const weekRangeDisplay = weekOffsetPrefix
    ? `${weekOffsetPrefix} · ${weekRangeLabel}`
    : weekRangeLabel;
  const todayAnchor = useMemo(() => {
    if (!isNarrow || mobileSpan === 7) return 0;
    const todayPos = days.findIndex((day) => day.isToday);
    return Math.max(0, Math.min(7 - mobileSpan, todayPos >= 0 ? todayPos : 0));
  }, [days, isNarrow, mobileSpan]);
  const isAtToday =
    weekOffset === 0 &&
    (!isNarrow || mobileSpan === 7 || effectiveMobileStart === todayAnchor);
  const currentLineTop = ((nowMinutes - startHour * 60) / 60) * PX_PER_HOUR;
  const nowStamp = `${String(Math.floor(nowMinutes / 60)).padStart(2, "0")}:${String(
    nowMinutes % 60
  ).padStart(2, "0")}`;

  return (
    <div className="relative flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isAtToday}
            onClick={handleResetToToday}
            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
              isAtToday
                ? "cursor-default border-[#E2E8F0] bg-[#F8FAFC] text-[#94A3B8]"
                : "border-[#A5F3FC] bg-[#ECFEFF] text-[#0E7490] hover:bg-[#CFFAFE]"
            }`}
          >
            {isAtToday ? t("workspace.week.today") : t("workspace.week.backToThisWeek")}
          </button>
          <button
            type="button"
            aria-label={t("workspace.week.prev")}
            onClick={handlePrevWindow}
            className="rounded-lg border border-[#E2E8F0] bg-white p-1.5 text-[#475569] hover:bg-[#F1F5F9]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={t("workspace.week.next")}
            onClick={handleNextWindow}
            className="rounded-lg border border-[#E2E8F0] bg-white p-1.5 text-[#475569] hover:bg-[#F1F5F9]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <span className="font-mono-num ml-2 text-xs text-[#64748B]">{weekRangeDisplay}</span>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white p-0.5 md:hidden">
          {([1, 3, 7] as const).map((span) => (
            <button
              key={span}
              type="button"
              onClick={() => setMobileSpan(span)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                mobileSpan === span
                  ? "bg-[#0E7490] text-white"
                  : "text-[#64748B] hover:text-[#0F172A]"
              }`}
            >
              {t("workspace.week.spanDays", { count: span })}
            </button>
          ))}
        </div>
      </div>

      <GestureCoachPopover coach={shownCoach} className="absolute right-0 top-9 z-40" />

      <div className="overflow-x-auto rounded-xl border border-[#E2E8F0] bg-white shadow-[0_2px_10px_rgba(15,23,42,0.03)] md:overflow-x-visible">
        <div className={isNarrow && mobileSpan < 7 ? "min-w-0" : "min-w-[680px] md:min-w-0"}>
          <WeekDayHeader
            visibleDays={visibleDays}
            dragMovedDayIdx={drag?.moved && drag.mode === "move" ? drag.currentDayIdx : null}
          />

          <div className="relative grid grid-cols-[52px_1fr]" style={{ height: totalH }}>
            <div className="sticky left-0 z-20 relative border-r border-[#E2E8F0] bg-[#F8FAFC]">
              {hours.map((h, i) => (
                <div
                  key={h}
                  className="font-mono-num absolute right-2 text-[10px] text-[#94A3B8]"
                  style={{ top: Math.max(2, i * PX_PER_HOUR - 7) }}
                >
                  {String(h).padStart(2, "0")}:00
                </div>
              ))}
            </div>

            <div
              ref={gridColsRef}
              className="relative grid"
              style={{ gridTemplateColumns: `repeat(${visibleDays.length}, minmax(0, 1fr))` }}
            >
              {visibleDays.map(({ day: d, dayIdx }) => {
                const daySegments = segmentsByDay.get(d.isoDate) ?? [];
                const lanesMap = computeSegmentLanes(daySegments, Math.ceil((48 * 60) / PX_PER_HOUR));
                const isDragTargetCol = Boolean(
                  drag?.moved && drag.mode === "move" && drag.currentDayIdx === dayIdx
                );
                const dragSeg = dragSegmentsByDay.get(d.isoDate);

                return (
                  <div
                    key={d.isoDate}
                    className={`relative border-l border-[#E2E8F0] ${
                      isDragTargetCol
                        ? "bg-[#ECFEFF]/40"
                        : d.isToday
                          ? "bg-[#ECFEFF]/20"
                          : "bg-white"
                    }`}
                  >
                    {hours.map((h) => {
                      const hh = String(h).padStart(2, "0");
                      const slotDueLocal = `${d.isoDate}T${hh}:00`;
                      const slotLabel = `${d.fullLabel} ${hh}:00`;
                      return (
                        <button
                          key={h}
                          type="button"
                          title={t("workspace.week.addSlotTitle", { label: slotLabel })}
                          onClick={() => {
                            const hasDraft = Boolean(useUIStore.getState().composerDraft.trim());
                            if (llmConfigured && !hasDraft) {
                              setComposerPrefill(`${d.shortLabel} ${hh}:00 `);
                              pushToast({ message: t("workspace.week.prefilled", { label: slotLabel }), tone: "info" });
                            } else {
                              setQuickCreateSlot({ dueLocal: slotDueLocal, label: slotLabel });
                            }
                          }}
                          className="group/slot flex w-full items-start justify-start border-b border-[#F1F5F9] px-1.5 pt-1 text-[10px] text-transparent transition-colors hover:bg-[#ECFEFF]/75 hover:text-[#0E7490]"
                          style={{ height: PX_PER_HOUR }}
                        >
                          <span className="font-mono-num pointer-events-none">+ {hh}:00</span>
                        </button>
                      );
                    })}

                    {d.isToday && currentLineTop >= 0 && currentLineTop <= totalH && (
                      <div
                        className="pointer-events-none absolute left-0 right-0 z-20 flex -translate-y-1/2 items-center"
                        style={{ top: currentLineTop }}
                      >
                        <span className="font-mono-num -ml-0.5 rounded bg-[#0891B2] px-1 py-0.5 text-[9px] font-semibold leading-none text-white shadow-2xs">
                          {nowStamp}
                        </span>
                        <div className="h-[1.5px] flex-1 bg-[#0891B2]" />
                      </div>
                    )}

                    {daySegments.map((seg) => {
                      const t = seg.item;
                      const laneInfo = lanesMap.get(seg.segmentKey) ?? { lane: 0, laneCount: 1 };
                      const isBeingDragged = Boolean(drag?.moved && drag.task.task_id === t.task_id);
                      return (
                        <WeekTaskBlock
                          key={seg.segmentKey}
                          segment={seg}
                          scope={scopesById[t.scope_id]}
                          membersMap={membersMap}
                          currentUserId={currentUserId}
                          showAssignee={showAssignee}
                          dayIdx={dayIdx}
                          startHour={startHour}
                          totalHours={hours.length}
                          lane={laneInfo.lane}
                          laneCount={laneInfo.laneCount}
                          isBeingDragged={isBeingDragged}
                          isShaking={shakeTaskId === t.task_id}
                          suppressClickRef={suppressClickTaskRef}
                          onStartDrag={startDrag}
                          onProbeBlockedDrag={probeBlockedDrag}
                          onOpenInspector={openInspector}
                        />
                      );
                    })}

                    {(rippleSegmentsByDay.get(d.isoDate) ?? []).map((rSeg) => {
                      const rawTop = Math.max(0, ((rSeg.startMin - startHour * 60) / 60) * PX_PER_HOUR + 2);
                      const segDur = Math.max(15, rSeg.endMin - rSeg.startMin);
                      const height = Math.min(
                        totalH - 2,
                        Math.max(segDur < 45 ? 24 : 46, (segDur / 60) * PX_PER_HOUR - 4)
                      );
                      const top = Math.min(rawTop, Math.max(0, totalH - height - 2));
                      return (
                        <div
                          key={rSeg.segmentKey}
                          style={{ top, height }}
                          className="pointer-events-none absolute left-1 right-1 z-20 flex flex-col justify-between rounded-lg border border-dashed border-[#D97706] bg-[#FFFBEB]/92 px-2 py-1 text-[10px] text-[#92400E]"
                        >
                          <span className="truncate font-semibold">
                            {t("workspace.week.shiftPreview", { title: rSeg.item.task.title })}
                          </span>
                          <span className="font-mono-num">
                            → {String(rSeg.item.projStart.getHours()).padStart(2, "0")}:
                            {String(rSeg.item.projStart.getMinutes()).padStart(2, "0")}
                          </span>
                        </div>
                      );
                    })}

                    {dragSeg && drag && (
                      <WeekDragGhost
                        title={drag.task.title}
                        startMin={dragSeg.startMin}
                        endMin={dragSeg.endMin}
                        totalStartMin={drag.currentStartMin}
                        durationMin={drag.currentDurationMin}
                        startHour={startHour}
                        totalHours={hours.length}
                        continuesBefore={dragSeg.continuesBefore}
                        continuesAfter={dragSeg.continuesAfter}
                        ripple={ripple}
                      />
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
