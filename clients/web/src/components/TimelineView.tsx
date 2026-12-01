import { useEffect, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { ArrowRight, CalendarClock, ChevronDown, ChevronRight, Layers, Plus, PlusCircle } from "lucide-react";
import {
  canQuickRescheduleTask,
  formatDayHeading,
  getTaskTimingStatus,
  groupTasksByDay,
} from "../lib/dateUtils";
import { SPRING_GENTLE } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import * as Popover from "@radix-ui/react-popover";
import { TaskCardRow } from "./TaskCardRow";

interface TimelineViewProps {
  tasks: TaskCard[];
  flexTasks: TaskCard[];
  allTasksById: Record<string, TaskCard>;
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  onAction: (task: TaskCard, action: TaskAction, payload?: Record<string, unknown>) => Promise<void>;
  onQuickReschedule?: (task: TaskCard, newDueIso: string, newDurationMin: number) => Promise<void>;
  onMoveToFlexible?: (task: TaskCard) => Promise<void>;
  onBatchMigrateOverdue?: (
    tasks: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => Promise<void>;
}

const NOW_CROSS_SPRING = {
  type: "spring" as const,
  stiffness: 220,
  damping: 26,
  mass: 0.9,
};

function NowCueNeedle({
  nowMs,
  crossPulseKey,
  overdueMovable,
  onBatchMigrateOverdue,
}: {
  nowMs: number;
  crossPulseKey: number;
  overdueMovable: TaskCard[];
  onBatchMigrateOverdue?: (
    tasks: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => Promise<void>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = new Date(nowMs);
  const stamp = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

  const runBatch = async (mode: "after_now" | "tomorrow" | "flexible") => {
    if (!onBatchMigrateOverdue || busy || overdueMovable.length === 0) return;
    setBusy(true);
    setMenuOpen(false);
    try {
      await onBatchMigrateOverdue(overdueMovable, mode);
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      layout="position"
      transition={NOW_CROSS_SPRING}
      className="flex items-center gap-1.5 sm:gap-2"
      aria-label={`此刻 ${stamp}`}
    >
      <div className="flex shrink-0 justify-end sm:w-[112px]">
        <motion.span
          key={crossPulseKey}
          initial={crossPulseKey > 0 ? { scale: 1.08 } : false}
          animate={{ scale: 1 }}
          transition={{ duration: 0.35 }}
          className="font-mono-num whitespace-nowrap rounded-full border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-0.5 text-[10px] font-semibold text-[#0E7490]"
        >
          此刻 {stamp}
        </motion.span>
      </div>

      <div className="relative hidden w-5 shrink-0 flex-col items-center self-stretch sm:flex" aria-hidden="true">
        <span className="w-px flex-1 bg-[#E2E8F0]" />
        <motion.span
          key={crossPulseKey}
          initial={crossPulseKey > 0 ? { scale: 1.45 } : false}
          animate={{ scale: 1 }}
          transition={{ duration: 0.45 }}
          className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#0891B2] ring-4 ring-[#0891B2]/15"
        />
        <span className="w-px flex-1 bg-[#E2E8F0]" />
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 py-1">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#0891B2] sm:hidden" />
        <div className="h-[1.5px] flex-1 bg-gradient-to-r from-[#0891B2]/75 via-[#0891B2]/30 to-transparent" />

        {overdueMovable.length > 0 && onBatchMigrateOverdue && (
          <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                disabled={busy}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#FCD34D] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] font-medium text-[#B45309] transition-colors hover:border-[#F59E0B] hover:bg-[#FEF3C7] disabled:opacity-50"
              >
                <span>顺延 {overdueMovable.length} 项过期</span>
                <ChevronDown className="h-3 w-3" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-50 flex w-48 flex-col gap-1 rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-lg"
              >
                <div className="px-2 py-1 text-[10px] font-medium text-[#64748B]">
                  一键处理已过时任务
                </div>
                <button
                  type="button"
                  onClick={() => void runBatch("after_now")}
                  className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left font-medium text-[#0E7490] transition-colors hover:bg-[#ECFEFF]"
                >
                  <span>顺延至此刻后</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void runBatch("tomorrow")}
                  className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[#0F172A] transition-colors hover:bg-[#F1F5F9]"
                >
                  <span>顺延至明天 10:00</span>
                  <CalendarClock className="h-3 w-3 text-[#64748B]" />
                </button>
                <button
                  type="button"
                  onClick={() => void runBatch("flexible")}
                  className="flex items-center justify-between rounded-lg border-t border-[#E2E8F0] px-2 pt-1.5 pb-1 text-left text-[#475569] transition-colors hover:text-[#0F172A]"
                >
                  <span>全部转入弹性待办</span>
                  <Layers className="h-3 w-3 text-[#64748B]" />
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
    </motion.div>
  );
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
  const { setQuickCreateSlot } = useUIStore();
  const [showFlex, setShowFlex] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const todayRef = useRef<HTMLDivElement | null>(null);
  const prevSplitRef = useRef<number | null>(null);
  const [crossPulseKey, setCrossPulseKey] = useState(0);

  const groups = groupTasksByDay(tasks);
  const hasToday = groups.some((g) => formatDayHeading(g.dayKey).isToday);

  // Align tick cleanly to wall-clock minute boundaries so `此刻` & task badges transition on the exact minute
  useEffect(() => {
    let intervalId: number | undefined;
    const msUntilNextMin = 60_000 - (Date.now() % 60_000) + 50;
    const alignTimer = window.setTimeout(() => {
      setNowMs(Date.now());
      intervalId = window.setInterval(() => setNowMs(Date.now()), 60_000);
    }, msUntilNextMin);
    return () => {
      window.clearTimeout(alignTimer);
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, []);

  const todayGroup = groups.find((g) => formatDayHeading(g.dayKey).isToday);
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
      {hasToday && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => todayRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" })}
            className="rounded-full border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] shadow-2xs transition-colors hover:border-[#0E7490] hover:text-[#0E7490]"
          >
            回到今天
          </button>
        </div>
      )}

      {groups.length === 0 ? (
        <div className="cue-paper-dots flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#CBD5E1] px-6 py-14 text-center">
          <p className="text-sm font-medium text-[#0F172A]">当前筛选条件下暂无排期</p>
          <p className="mt-1 text-xs text-[#64748B]">
            输入一条安排，或点击下方快速新建
          </p>
          <button
            type="button"
            onClick={() => setQuickCreateSlot({ dueLocal: "", label: "快速新建" })}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E293B]"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            <span>快速创建日程</span>
          </button>
        </div>
      ) : (
        groups.map((grp) => {
          const heading = formatDayHeading(grp.dayKey);
          const nowSplitIdx = heading.isToday
            ? grp.items.findIndex((t) => {
                if (!t.due_at || t.time_mode === "TBD") return true;
                return new Date(t.due_at).getTime() > nowMs;
              })
            : -1;

          const overdueMovableToday = heading.isToday
            ? grp.items.filter(
                (t) =>
                  getTaskTimingStatus(t, nowMs)?.kind === "overdue" &&
                  canQuickRescheduleTask(t, currentUserId, membersMap)
              )
            : [];

          type TimelineEntry =
            | { kind: "task"; key: string; task: TaskCard }
            | { kind: "now"; key: string };

          const entries: TimelineEntry[] = [];
          grp.items.forEach((t, idx) => {
            if (heading.isToday && nowSplitIdx === idx) {
              entries.push({ kind: "now", key: "__now_cue__" });
            }
            entries.push({ kind: "task", key: t.task_id, task: t });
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
                    {grp.items.length} 项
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
                    <span>在这天添加</span>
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
                          overdueMovable={overdueMovableToday}
                          onBatchMigrateOverdue={onBatchMigrateOverdue}
                        />
                      ) : (
                        <TaskCardRow
                          key={entry.key}
                          task={entry.task}
                          scope={scopesById[entry.task.scope_id]}
                          allTasksById={allTasksById}
                          allDayTasks={grp.items}
                          membersMap={membersMap}
                          currentUserId={currentUserId}
                          showAssignee={showAssignee}
                          nowMs={nowMs}
                          isFirstInGroup={entryIdx === 0}
                          isLastInGroup={entryIdx === entries.length - 1}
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

      {/* Canonical Elastic Backlog Pool (弹性待办) */}
      <section className="border-t border-[#E2E8F0] pt-3">
        <button
          type="button"
          onClick={() => setShowFlex((v) => !v)}
          className="flex w-full items-center justify-between py-1 text-xs text-[#64748B] transition-colors hover:text-[#0F172A]"
        >
          <span className="flex items-center gap-1.5 font-medium">
            {showFlex ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>弹性待办</span>
          </span>
          <span className="font-mono-num">{flexTasks.length}</span>
        </button>

        <AnimatePresence initial={false}>
          {showFlex && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={SPRING_GENTLE}
              className="overflow-hidden"
            >
              <div className="mt-3 flex flex-col">
                {flexTasks.length === 0 ? (
                  <div className="py-4 text-center text-xs text-[#94A3B8]">暂无弹性待办</div>
                ) : (
                  flexTasks.map((t, idx) => (
                    <TaskCardRow
                      key={t.task_id}
                      task={t}
                      scope={scopesById[t.scope_id]}
                      allTasksById={allTasksById}
                      membersMap={membersMap}
                      currentUserId={currentUserId}
                      showAssignee={showAssignee}
                      nowMs={nowMs}
                      isFirstInGroup={idx === 0}
                      isLastInGroup={idx === flexTasks.length - 1}
                      onAction={onAction}
                      onQuickReschedule={onQuickReschedule}
                    />
                  ))
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </div>
  );
}
