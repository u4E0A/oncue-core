import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { AnimatePresence, LayoutGroup } from "motion/react";
import { Plus, PlusCircle } from "lucide-react";
import { useT } from "../i18n";
import {
  canQuickRescheduleTask,
  formatDayHeading,
  getTaskTimingStatus,
  groupTasksByDay,
  projectTaskToDaySegments,
  toLocalDateKey,
} from "../lib/dateUtils";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { useUIStore } from "../store/uiStore";
import { FlexibleBacklogDock } from "./FlexibleBacklogDock";
import { TaskCardRow } from "./TaskCardRow";
import { NowCueNeedle } from "./timeline/NowCueNeedle";

interface TimelineViewProps {
  tasks: TaskCard[];
  flexTasks: TaskCard[];
  allTasksById: Record<string, TaskCard>;
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  onAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void> | void;
  onQuickReschedule?: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
  onMoveToFlexible?: (task: TaskCard) => Promise<void>;
  onBatchMigrateOverdue?: (
    tasks: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => Promise<void>;
}

export function TimelineView({
  tasks,
  flexTasks,
  allTasksById,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  onAction,
  onQuickReschedule,
  onMoveToFlexible,
  onBatchMigrateOverdue,
}: TimelineViewProps) {
  const { t, tPlural } = useT();
  const { setQuickCreateSlot, openInspector } = useUIStore(
    useShallow((s) => ({
      setQuickCreateSlot: s.setQuickCreateSlot,
      openInspector: s.openInspector,
    }))
  );
  const nowMs = useMinuteClock(true, { alignToMinute: true });
  const todayRef = useRef<HTMLDivElement | null>(null);
  const prevSplitRef = useRef<number | null>(null);
  const [crossPulseKey, setCrossPulseKey] = useState(0);

  const groups = groupTasksByDay(tasks);
  const todayKey = toLocalDateKey(new Date(nowMs));
  const overnightCarryovers = tasks
    .filter((t) => {
      if (
        !t.due_at ||
        t.time_mode !== "EXACT" ||
        t.state === "DONE" ||
        t.state === "CANCELLED_NOTICE"
      ) {
        return false;
      }
      if (toLocalDateKey(new Date(t.due_at)) >= todayKey) return false;
      return projectTaskToDaySegments(t).some((s) => s.dayKey === todayKey);
    })
    .sort((a, b) => new Date(a.due_at!).getTime() - new Date(b.due_at!).getTime());
  const effectiveGroups =
    overnightCarryovers.length === 0
      ? groups
      : groups.some((g) => g.dayKey === todayKey)
        ? groups.map((g) =>
            g.dayKey === todayKey ? { ...g, items: [...overnightCarryovers, ...g.items] } : g
          )
        : [
            { dayKey: todayKey, items: overnightCarryovers },
            ...groups,
          ].sort((a, b) => {
            if (a.dayKey === "TBD") return 1;
            if (b.dayKey === "TBD") return -1;
            return a.dayKey.localeCompare(b.dayKey);
          });
  const hasToday = effectiveGroups.some((g) => formatDayHeading(g.dayKey).isToday);
  const overdueMovableAll = tasks.filter(
    (t) =>
      getTaskTimingStatus(t, nowMs)?.kind === "overdue" &&
      canQuickRescheduleTask(t, currentUserId, membersMap)
  );

  const todayGroup = effectiveGroups.find((g) => formatDayHeading(g.dayKey).isToday);
  const currentTodaySplit = todayGroup
    ? todayGroup.items.findIndex((t) => {
        if (!t.due_at || t.time_mode === "TBD") return true;
        return new Date(t.due_at).getTime() > nowMs;
      })
    : -99;

  useEffect(() => {
    if (prevSplitRef.current !== null && prevSplitRef.current !== currentTodaySplit) {
      setCrossPulseKey((k) => k + 1);
    }
    prevSplitRef.current = currentTodaySplit;
  }, [currentTodaySplit]);

  return (
    <div className="flex flex-col gap-6">
      <FlexibleBacklogDock
        tasks={flexTasks}
        occupiedTasks={tasks}
        scopesById={scopesById}
        membersMap={membersMap}
        currentUserId={currentUserId}
        showAssignee={showAssignee}
        onAction={onAction}
        onQuickReschedule={onQuickReschedule}
        onOpenInspector={openInspector}
      />

      {hasToday && (
        <div className="pointer-events-none sticky top-16 z-10 flex justify-end">
          <button
            type="button"
            onClick={() => todayRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" })}
            className="pointer-events-auto rounded-full border border-[#E2E8F0] bg-white/95 px-2.5 py-1 text-[11px] font-medium text-[#475569] shadow-xs backdrop-blur-xs transition-colors hover:border-[#0E7490] hover:text-[#0E7490]"
          >
            {t("workspace.timeline.jumpToday")}
          </button>
        </div>
      )}

      {!hasToday && overdueMovableAll.length > 0 && (
        <NowCueNeedle
          nowMs={nowMs}
          crossPulseKey={crossPulseKey}
          overdueMovable={overdueMovableAll}
          onBatchMigrateOverdue={onBatchMigrateOverdue}
        />
      )}

      {effectiveGroups.length === 0 ? (
        <div className="cue-paper-dots flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#CBD5E1] px-6 py-14 text-center">
          <p className="text-sm font-medium text-[#0F172A]">{t("workspace.timeline.emptyTitle")}</p>
          <p className="mt-1 text-xs text-[#64748B]">{t("workspace.timeline.emptyDesc")}</p>
          <button
            type="button"
            onClick={() => setQuickCreateSlot({ dueLocal: "", label: t("workspace.composer.quickAdd") })}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E293B]"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            <span>{t("workspace.timeline.newTask")}</span>
          </button>
        </div>
      ) : (
        effectiveGroups.map((grp) => {
          const heading = formatDayHeading(grp.dayKey);
          const carryoverIds = new Set(
            heading.isToday ? overnightCarryovers.map((c) => c.task_id) : []
          );
          const nowSplitIdx = heading.isToday
            ? grp.items.findIndex((t) => {
                if (!t.due_at || t.time_mode === "TBD") return true;
                return new Date(t.due_at).getTime() > nowMs;
              })
            : -1;

          const overdueMovableForNeedle = heading.isToday ? overdueMovableAll : [];

          type TimelineEntry =
            | { kind: "task"; key: string; task: TaskCard; continuedFromPrev: boolean }
            | { kind: "now"; key: string };

          const entries: TimelineEntry[] = [];
          grp.items.forEach((t, idx) => {
            if (heading.isToday && nowSplitIdx === idx) {
              entries.push({ kind: "now", key: "__now_cue__" });
            }
            entries.push({
              kind: "task",
              key: `${grp.dayKey}:${t.task_id}`,
              task: t,
              continuedFromPrev: carryoverIds.has(t.task_id),
            });
          });
          if (heading.isToday && nowSplitIdx === -1) {
            entries.push({ kind: "now", key: "__now_cue__" });
          }

          return (
            <section
              key={grp.dayKey}
              ref={heading.isToday ? todayRef : undefined}
              className="group/day flex flex-col gap-2"
            >
              <div className="sticky top-14 z-10 flex items-center justify-between gap-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC]/95 pb-1.5 pt-1 backdrop-blur-xs">
                <div className="flex items-center gap-2.5">
                  <h2
                    className={`m-0 text-xs font-semibold ${
                      heading.isToday ? "text-[#0E7490]" : "text-[#0F172A]"
                    }`}
                  >
                    {heading.title}
                  </h2>
                  <span className="font-mono-num text-[11px] text-[#64748B]">
                    {tPlural("workspace.timeline.count", grp.items.length)}
                  </span>
                </div>
                {grp.dayKey !== "TBD" && (
                  <button
                    type="button"
                    onClick={() =>
                      setQuickCreateSlot({
                        dueLocal: `${grp.dayKey}T10:00`,
                        label: heading.title,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#64748B] opacity-80 transition-all hover:bg-[#F1F5F9] hover:text-[#0E7490] sm:opacity-0 sm:group-hover/day:opacity-100"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{t("workspace.timeline.addOnDay")}</span>
                  </button>
                )}
              </div>

              <LayoutGroup id={`timeline-day-${grp.dayKey}`}>
                <div className="flex flex-col">
                  <AnimatePresence initial={false}>
                    {entries.map((entry, entryIdx) =>
                      entry.kind === "now" ? (
                        <NowCueNeedle
                          key={entry.key}
                          nowMs={nowMs}
                          crossPulseKey={crossPulseKey}
                          overdueMovable={overdueMovableForNeedle}
                          onBatchMigrateOverdue={onBatchMigrateOverdue}
                        />
                      ) : (
                        <TaskCardRow
                          key={entry.key}
                          task={entry.task}
                          scope={scopesById[entry.task.scope_id]}
                          allTasksById={allTasksById}
                          allDayTasks={tasks}
                          membersMap={membersMap}
                          currentUserId={currentUserId}
                          showAssignee={showAssignee}
                          nowMs={nowMs}
                          isFirstInGroup={entryIdx === 0}
                          isLastInGroup={entryIdx === entries.length - 1}
                          continuedFromPrev={entry.continuedFromPrev}
                          onAction={onAction}
                          onQuickReschedule={onQuickReschedule}
                          onMoveToFlexible={onMoveToFlexible}
                        />
                      )
                    )}
                  </AnimatePresence>
                </div>
              </LayoutGroup>
            </section>
          );
        })
      )}
    </div>
  );
}
