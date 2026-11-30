import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, ChevronRight, PlusCircle } from "lucide-react";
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
}: TimelineViewProps) {
  const { setQuickCreateSlot } = useUIStore();
  const [showFlex, setShowFlex] = useState(false);
  const todayRef = useRef<HTMLDivElement | null>(null);
  const groups = groupTasksByDay(tasks);
  const hasToday = groups.some((g) => formatDayHeading(g.dayKey).isToday);

  return (
    <div className="flex flex-col gap-6">
      {hasToday && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => todayRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="rounded-full border border-[#EAEAEF] bg-white px-2.5 py-1 text-[11px] font-medium text-[#52525B] shadow-2xs transition-colors hover:border-[#4F46E5] hover:text-[#4F46E5]"
          >
            回到今天
          </button>
        </div>
      )}

      {groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#EAEAEF] bg-white px-6 py-14 text-center">
          <p className="text-sm font-medium text-[#18181B]">当前筛选条件下暂无排期</p>
          <p className="mt-1 text-xs text-[#71717A]">
            可在顶部输入自然语言或聊天片段，也可免模型直接建立四要素卡片
          </p>
          <button
            type="button"
            onClick={() => setQuickCreateSlot({ dueLocal: "", label: "快速新建" })}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#18181B] px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-800"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            <span>快速创建日程</span>
          </button>
        </div>
      ) : (
        groups.map((grp) => {
          const heading = formatDayHeading(grp.dayKey);
          return (
            <section
              key={grp.dayKey}
              ref={heading.isToday ? todayRef : undefined}
              className="flex flex-col gap-2.5"
            >
              <div className="sticky top-14 z-10 flex items-center gap-2.5 border-b border-[#EAEAEF] bg-white/95 pb-1.5 pt-1 backdrop-blur-xs">
                <h2
                  className={`m-0 text-xs font-semibold ${
                    heading.isToday ? "text-[#4F46E5]" : "text-[#18181B]"
                  }`}
                >
                  {heading.title}
                </h2>
                <span className="font-mono-num text-[11px] text-[#A1A1AA]">
                  {grp.items.length} 项
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {grp.items.map((t) => (
                    <TaskCardRow
                      key={t.task_id}
                      task={t}
                      scope={scopesById[t.scope_id]}
                      allTasksById={allTasksById}
                      membersMap={membersMap}
                      currentUserId={currentUserId}
                      showAssignee={showAssignee}
                      onAction={onAction}
                    />
                  ))}
                </AnimatePresence>
              </div>
            </section>
          );
        })
      )}

      {/* Canonical Elastic Backlog Pool (弹性待办) */}
      <section className="border-t border-[#EAEAEF] pt-3">
        <button
          type="button"
          onClick={() => setShowFlex((v) => !v)}
          className="flex w-full items-center justify-between py-1 text-xs text-[#71717A] transition-colors hover:text-[#18181B]"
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
              <div className="mt-3 flex flex-col gap-2">
                {flexTasks.length === 0 ? (
                  <div className="py-4 text-center text-xs text-[#A1A1AA]">暂无弹性待办</div>
                ) : (
                  flexTasks.map((t) => (
                    <TaskCardRow
                      key={t.task_id}
                      task={t}
                      scope={scopesById[t.scope_id]}
                      allTasksById={allTasksById}
                      membersMap={membersMap}
                      currentUserId={currentUserId}
                      showAssignee={showAssignee}
                      onAction={onAction}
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
