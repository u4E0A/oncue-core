import { Fragment, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, ChevronRight, Plus, PlusCircle } from "lucide-react";
import { formatDayHeading, groupTasksByDay } from "../lib/dateUtils";
import { SPRING_GENTLE } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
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
}

function NowCueNeedle({ nowMs }: { nowMs: number }) {
  const d = new Date(nowMs);
  const stamp = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return (
    <div className="flex items-center gap-1.5 sm:gap-2" aria-label={`此刻 ${stamp}`}>
      <div className="flex shrink-0 justify-end sm:w-[98px]">
        <span className="font-mono-num rounded-full border border-[#F2C9BE] bg-[#FDF1EE] px-2 py-0.5 text-[10px] font-semibold text-[#C84B31]">
          此刻 {stamp}
        </span>
      </div>
      <div className="relative hidden w-5 shrink-0 flex-col items-center self-stretch sm:flex" aria-hidden="true">
        <span className="w-px flex-1 bg-[#E6E1D6]" />
        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#C84B31] ring-4 ring-[#C84B31]/15" />
        <span className="w-px flex-1 bg-[#E6E1D6]" />
      </div>
      <div className="flex flex-1 items-center gap-2 py-1">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#C84B31] sm:hidden" />
        <div className="h-[1.5px] flex-1 bg-gradient-to-r from-[#C84B31]/75 via-[#C84B31]/30 to-transparent" />
      </div>
    </div>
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
}: TimelineViewProps) {
  const { setQuickCreateSlot } = useUIStore();
  const [showFlex, setShowFlex] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const todayRef = useRef<HTMLDivElement | null>(null);
  const groups = groupTasksByDay(tasks);
  const hasToday = groups.some((g) => formatDayHeading(g.dayKey).isToday);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="flex flex-col gap-6">
      {hasToday && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => todayRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" })}
            className="rounded-full border border-[#E6E1D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57534E] shadow-2xs transition-colors hover:border-[#C84B31] hover:text-[#C84B31]"
          >
            回到今天
          </button>
        </div>
      )}

      {groups.length === 0 ? (
        <div className="cue-paper-dots flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#D5CEC0] px-6 py-14 text-center">
          <p className="text-sm font-medium text-[#1C1917]">当前筛选条件下暂无排期</p>
          <p className="mt-1 text-xs text-[#78716C]">
            输入一条安排，或点击下方快速新建
          </p>
          <button
            type="button"
            onClick={() => setQuickCreateSlot({ dueLocal: "", label: "快速新建" })}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#1C1917] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#292524]"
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

          return (
            <section
              key={grp.dayKey}
              ref={heading.isToday ? todayRef : undefined}
              className="group/day flex flex-col gap-2"
            >
              <div className="sticky top-14 z-10 flex items-center justify-between gap-2.5 border-b border-[#E6E1D6] bg-[#FBF9F5]/95 pb-1.5 pt-1 backdrop-blur-xs">
                <div className="flex items-center gap-2.5">
                  <h2
                    className={`m-0 text-xs font-semibold ${
                      heading.isToday ? "text-[#C84B31]" : "text-[#1C1917]"
                    }`}
                  >
                    {heading.title}
                  </h2>
                  <span className="font-mono-num text-[11px] text-[#78716C]">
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
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#78716C] opacity-80 transition-all hover:bg-[#F4F1EA] hover:text-[#C84B31] sm:opacity-0 sm:group-hover/day:opacity-100"
                  >
                    <Plus className="h-3 w-3" />
                    <span>在这天添加</span>
                  </button>
                )}
              </div>

              <div className="flex flex-col">
                <AnimatePresence initial={false}>
                  {grp.items.map((t, idx) => (
                    <Fragment key={t.task_id}>
                      {heading.isToday && nowSplitIdx === idx && <NowCueNeedle nowMs={nowMs} />}
                      <TaskCardRow
                        task={t}
                        scope={scopesById[t.scope_id]}
                        allTasksById={allTasksById}
                        membersMap={membersMap}
                        currentUserId={currentUserId}
                        showAssignee={showAssignee}
                        isFirstInGroup={idx === 0 && !(heading.isToday && nowSplitIdx === 0)}
                        isLastInGroup={
                          idx === grp.items.length - 1 && !(heading.isToday && nowSplitIdx === -1)
                        }
                        onAction={onAction}
                        onQuickReschedule={onQuickReschedule}
                      />
                    </Fragment>
                  ))}
                </AnimatePresence>
                {heading.isToday && nowSplitIdx === -1 && <NowCueNeedle nowMs={nowMs} />}
              </div>
            </section>
          );
        })
      )}

      {/* Canonical Elastic Backlog Pool (弹性待办) */}
      <section className="border-t border-[#E6E1D6] pt-3">
        <button
          type="button"
          onClick={() => setShowFlex((v) => !v)}
          className="flex w-full items-center justify-between py-1 text-xs text-[#78716C] transition-colors hover:text-[#1C1917]"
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
                  <div className="py-4 text-center text-xs text-[#A8A29E]">暂无弹性待办</div>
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
