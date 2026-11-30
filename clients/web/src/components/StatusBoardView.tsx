import { motion } from "motion/react";
import { formatShortDateTime } from "../lib/dateUtils";
import { SPRING_SNAPPY } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface StatusBoardViewProps {
  tasks: TaskCard[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  showAssignee: boolean;
  onAction: (task: TaskCard, action: TaskAction) => Promise<void>;
}

export function StatusBoardView({
  tasks,
  scopesById,
  membersMap,
  showAssignee,
  onAction,
}: StatusBoardViewProps) {
  const { showCompletedBoard, openInspector } = useUIStore();

  const cols = [
    { key: "PENDING_CONFIRM", title: "待确认", dot: "#4F46E5" },
    { key: "WAITING", title: "等待前置", dot: "#A1A1AA" },
    { key: "READY", title: "可执行", dot: "#10B981" },
    ...(showCompletedBoard ? [{ key: "DONE", title: "已完成", dot: "#D4D4D8" }] : []),
  ];

  return (
    <div
      className={`grid grid-cols-1 gap-4 ${
        showCompletedBoard ? "md:grid-cols-4" : "md:grid-cols-3"
      }`}
    >
      {cols.map((col) => {
        const colTasks = tasks.filter((t) => t.state === col.key);
        return (
          <div
            key={col.key}
            className="flex flex-col gap-2.5 rounded-xl border border-[#EAEAEF] bg-[#F7F7F8]/80 p-3"
          >
            <div className="flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#18181B]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: col.dot }} />
                {col.title}
              </span>
              <span className="font-mono-num text-[11px] text-[#A1A1AA]">
                {colTasks.length}
              </span>
            </div>

            {colTasks.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#A1A1AA]">空</div>
            ) : (
              colTasks.map((t) => {
                const sc = scopesById[t.scope_id];
                const accent = sc?.accent_color || "#4F46E5";
                return (
                  <motion.div
                    key={t.task_id}
                    layoutId={`board-card-${t.task_id}`}
                    transition={SPRING_SNAPPY}
                    onClick={() => openInspector(t.task_id)}
                    style={{ borderLeftWidth: 3, borderLeftColor: accent }}
                    className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-[#EAEAEF] bg-white p-3 transition-colors hover:border-[#D4D4D8]"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium" style={{ color: accent }}>
                        {sc?.effective_tier === "PERSONAL" ? "私事" : sc?.name || t.scope_id}
                        {showAssignee
                          ? ` · ${membersMap[t.assignee_id]?.display_name || t.assignee_id}`
                          : ""}
                      </span>
                      <span className="font-mono-num text-[#A1A1AA]">
                        {formatShortDateTime(t.due_at)}
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-[#18181B]">{t.title}</div>
                    <div className="flex items-center justify-between text-[11px] text-[#71717A]">
                      <span>{t.rigidity === "HARD_LOCK" ? "🔒 刚性" : "可协商"}</span>
                      {t.state === "PENDING_CONFIRM" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onAction(t, "accept");
                          }}
                          className="rounded bg-[#18181B] px-2 py-0.5 text-[10px] font-medium text-white"
                        >
                          接受
                        </button>
                      )}
                      {t.state === "READY" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onAction(t, "complete");
                          }}
                          className="rounded bg-[#F4F4F5] px-2 py-0.5 text-[10px] font-medium text-[#18181B] hover:bg-[#E4E4E7]"
                        >
                          完成
                        </button>
                      )}
                    </div>
                  </motion.div>
                );
              })
            )}
          </div>
        );
      })}
    </div>
  );
}
