import { Lock } from "lucide-react";
import { motion } from "motion/react";
import { useShallow } from "zustand/react/shallow";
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
  onAction: (task: TaskCard, action: TaskAction) => Promise<boolean | void> | void;
}

export function StatusBoardView({
  tasks,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  onAction,
}: StatusBoardViewProps) {
  const { showCompletedBoard, openInspector } = useUIStore(
    useShallow((s) => ({
      showCompletedBoard: s.showCompletedBoard,
      openInspector: s.openInspector,
    }))
  );

  const hasConflicts = tasks.some((t) => t.state === "CONFLICT");

  const cols = [
    ...(hasConflicts ? [{ key: "CONFLICT", title: "排期冲突", dot: "#D97706" }] : []),
    { key: "PENDING_CONFIRM", title: "待确认", dot: "#3B5BDB" },
    { key: "WAITING", title: "等待前置", dot: "#94A3B8" },
    { key: "READY", title: "可执行", dot: "#157347" },
    ...(showCompletedBoard ? [{ key: "DONE", title: "已完成", dot: "#CBD5E1" }] : []),
  ];

  const gridColsClass =
    cols.length >= 5
      ? "md:grid-cols-5"
      : cols.length === 4
        ? "md:grid-cols-4"
        : "md:grid-cols-3";

  return (
    <div className={`grid grid-cols-1 gap-4 ${gridColsClass}`}>
      {cols.map((col) => {
        const colTasks = tasks.filter((t) => t.state === col.key);
        return (
          <div
            key={col.key}
            className="flex flex-col gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F1F5F9]/75 p-3"
          >
            <div className="flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: col.dot }} />
                {col.title}
              </span>
              <span className="font-mono-num text-[11px] text-[#64748B]">
                {colTasks.length}
              </span>
            </div>

            {colTasks.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#94A3B8]">暂无任务</div>
            ) : (
              colTasks.map((t) => {
                const sc = scopesById[t.scope_id];
                const accent = sc?.accent_color || "#0E7490";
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
                    className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-[#E2E8F0] bg-white p-3 shadow-2xs transition-colors hover:border-[#CBD5E1]"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium" style={{ color: accent }}>
                        {sc?.effective_tier === "PERSONAL" ? "私事" : sc?.name || t.scope_id}
                        {showAssignee
                          ? ` · ${membersMap[t.assignee_id]?.display_name || t.assignee_id}`
                          : ""}
                      </span>
                      <span className="font-mono-num text-[#64748B]">
                        {formatShortDateTime(t.due_at)}
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-[#0F172A]">{t.title}</div>
                    <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                      <span className="inline-flex items-center gap-1">
                        {t.rigidity === "HARD_LOCK" ? (
                          <>
                            <Lock className="h-3 w-3" />
                            <span>已锁定</span>
                          </>
                        ) : (
                          "可协商"
                        )}
                      </span>
                      {t.state === "PENDING_CONFIRM" &&
                        (showAcceptBtn ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onAction(t, "accept");
                            }}
                            className="rounded bg-[#0F172A] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#1E293B]"
                          >
                            接受
                          </button>
                        ) : (
                          <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#64748B]">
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
                          className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-medium text-[#0F172A] hover:bg-[#ECFDF5] hover:text-[#157347]"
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
