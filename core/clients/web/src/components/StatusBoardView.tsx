import { Lock } from "lucide-react";
import { motion } from "motion/react";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n";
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
  const { t } = useT();
  const { showCompletedBoard, openInspector } = useUIStore(
    useShallow((s) => ({
      showCompletedBoard: s.showCompletedBoard,
      openInspector: s.openInspector,
    }))
  );

  const hasConflicts = tasks.some((task) => task.state === "CONFLICT");

  const cols = [
    ...(hasConflicts ? [{ key: "CONFLICT", title: t("common.state.CONFLICT"), dot: "#D97706" }] : []),
    { key: "PENDING_CONFIRM", title: t("common.state.PENDING_CONFIRM"), dot: "#3B5BDB" },
    { key: "WAITING", title: t("common.state.WAITING"), dot: "#94A3B8" },
    { key: "READY", title: t("common.state.READY"), dot: "#157347" },
    ...(showCompletedBoard ? [{ key: "DONE", title: t("common.state.DONE"), dot: "#CBD5E1" }] : []),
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
        const colTasks = tasks.filter((task) => task.state === col.key);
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
              <div className="py-8 text-center text-xs text-[#94A3B8]">{t("workspace.board.empty")}</div>
            ) : (
              colTasks.map((task) => {
                const sc = scopesById[task.scope_id];
                const accent = sc?.accent_color || "#0E7490";
                const showAcceptBtn =
                  task.state === "PENDING_CONFIRM" &&
                  (!currentUserId || canAcceptTask(task, currentUserId, membersMap));
                return (
                  <motion.div
                    key={task.task_id}
                    layoutId={`board-card-${task.task_id}`}
                    transition={SPRING_SNAPPY}
                    role="button"
                    tabIndex={0}
                    onClick={() => openInspector(task.task_id)}
                    onKeyDown={(e) => {
                      if (
                        (e.key === "Enter" || e.key === " ") &&
                        !(e.target as HTMLElement | null)?.closest("button, a")
                      ) {
                        e.preventDefault();
                        openInspector(task.task_id);
                      }
                    }}
                    style={{ borderLeftWidth: 3, borderLeftColor: accent }}
                    className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-[#E2E8F0] bg-white p-3 shadow-2xs transition-colors hover:border-[#CBD5E1] focus-visible:outline-2 focus-visible:outline-[#0E7490]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      <span className="truncate font-medium" style={{ color: accent }}>
                        {sc?.effective_tier === "PERSONAL"
                          ? t("workspace.toolbar.personalShort")
                          : sc?.name || task.scope_id}
                        {showAssignee
                          ? ` · ${membersMap[task.assignee_id]?.display_name || task.assignee_id}`
                          : ""}
                      </span>
                      <span className="font-mono-num shrink-0 text-[#64748B]">
                        {formatShortDateTime(task.due_at)}
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-[#0F172A]">{task.title}</div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                      <span className="inline-flex items-center gap-1">
                        {task.rigidity === "HARD_LOCK" ? (
                          <>
                            <Lock className="h-3 w-3" />
                            <span>{t("common.rigidity.HARD_LOCK")}</span>
                          </>
                        ) : (
                          t("common.rigidity.NEGOTIABLE")
                        )}
                      </span>
                      {task.state === "PENDING_CONFIRM" &&
                        (showAcceptBtn ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onAction(task, "accept");
                            }}
                            className="rounded bg-[#0F172A] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#1E293B]"
                          >
                            {t("workspace.task.accept")}
                          </button>
                        ) : (
                          <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#64748B]">
                            {t("workspace.task.awaitingPeer")}
                          </span>
                        ))}
                      {task.state === "READY" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onAction(task, "complete");
                          }}
                          className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[10px] font-medium text-[#0F172A] hover:bg-[#ECFDF5] hover:text-[#157347]"
                        >
                          {t("workspace.task.complete")}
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
