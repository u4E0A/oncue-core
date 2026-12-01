import { motion } from "motion/react";
import { canAcceptTask, formatShortDateTime } from "../lib/dateUtils";
import { SPRING_SNAPPY } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface StatusBoardViewProps {
  tasks: TaskCard[];
  scopesById: Record<string, Scope>;
  membersMap: Record<string, ScopeMember>;
  currentUserId?: string;
  showAssignee: boolean;
  onAction: (task: TaskCard, action: TaskAction) => Promise<void>;
}

export function StatusBoardView({
  tasks,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  onAction,
}: StatusBoardViewProps) {
  const { showCompletedBoard, openInspector } = useUIStore();

  const cols = [
    { key: "PENDING_CONFIRM", title: "待确认", dot: "#3B5BDB" },
    { key: "WAITING", title: "等待前置", dot: "#A8A29E" },
    { key: "READY", title: "可执行", dot: "#157347" },
    ...(showCompletedBoard ? [{ key: "DONE", title: "已完成", dot: "#D5CEC0" }] : []),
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
            className="flex flex-col gap-2.5 rounded-xl border border-[#E6E1D6] bg-[#F4F1EA]/75 p-3"
          >
            <div className="flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#1C1917]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: col.dot }} />
                {col.title}
              </span>
              <span className="font-mono-num text-[11px] text-[#78716C]">
                {colTasks.length}
              </span>
            </div>

            {colTasks.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#A8A29E]">空</div>
            ) : (
              colTasks.map((t) => {
                const sc = scopesById[t.scope_id];
                const accent = sc?.accent_color || "#C84B31";
                const showAcceptBtn =
                  t.state === "PENDING_CONFIRM" &&
                  (!currentUserId || canAcceptTask(t, currentUserId, membersMap));
                return (
                  <motion.div
                    key={t.task_id}
                    layoutId={`board-card-${t.task_id}`}
                    transition={SPRING_SNAPPY}
                    onClick={() => openInspector(t.task_id)}
                    style={{ borderLeftWidth: 3, borderLeftColor: accent }}
                    className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-[#E6E1D6] bg-white p-3 shadow-2xs transition-colors hover:border-[#CFC8B9]"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium" style={{ color: accent }}>
                        {sc?.effective_tier === "PERSONAL" ? "私事" : sc?.name || t.scope_id}
                        {showAssignee
                          ? ` · ${membersMap[t.assignee_id]?.display_name || t.assignee_id}`
                          : ""}
                      </span>
                      <span className="font-mono-num text-[#78716C]">
                        {formatShortDateTime(t.due_at)}
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-[#1C1917]">{t.title}</div>
                    <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                      <span>{t.rigidity === "HARD_LOCK" ? "🔒 刚性" : "可协商"}</span>
                      {t.state === "PENDING_CONFIRM" &&
                        (showAcceptBtn ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onAction(t, "accept");
                            }}
                            className="rounded bg-[#1C1917] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#292524]"
                          >
                            接受
                          </button>
                        ) : (
                          <span className="rounded bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] text-[#78716C]">
                            待对方确认
                          </span>
                        ))}
                      {t.state === "READY" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onAction(t, "complete");
                          }}
                          className="rounded bg-[#F4F1EA] px-2 py-0.5 text-[10px] font-medium text-[#1C1917] hover:bg-[#ECFDF5] hover:text-[#157347]"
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
