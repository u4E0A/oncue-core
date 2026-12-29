import { useMemo, useState } from "react";
import { CalendarClock, Check, ChevronDown, ChevronRight, Layers } from "lucide-react";
import { useT } from "../i18n";
import {
  canAcceptTask,
  canQuickRescheduleTask,
  formatShortDateTime,
  planSlotsAfterNow,
  STATE_META,
} from "../lib/dateUtils";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";

interface FlexibleBacklogDockProps {
  tasks: TaskCard[];
  occupiedTasks: TaskCard[];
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
  onOpenInspector: (taskId: string) => void;
}

const DEFAULT_VISIBLE_COUNT = 3;

export function FlexibleBacklogDock({
  tasks,
  occupiedTasks,
  scopesById,
  membersMap,
  currentUserId,
  showAssignee,
  onAction,
  onQuickReschedule,
  onOpenInspector,
}: FlexibleBacklogDockProps) {
  const { t, tPlural } = useT();
  const [collapsed, setCollapsed] = useState(false);
  const [expandedAll, setExpandedAll] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const visibleTasks = useMemo(
    () => (expandedAll ? tasks : tasks.slice(0, DEFAULT_VISIBLE_COUNT)),
    [tasks, expandedAll]
  );
  const hiddenCount = Math.max(0, tasks.length - DEFAULT_VISIBLE_COUNT);

  if (tasks.length === 0) return null;

  const scheduleTask = async (task: TaskCard, mode: "after_now" | "tomorrow") => {
    if (!onQuickReschedule || busyTaskId === task.task_id) return;
    setBusyTaskId(task.task_id);
    try {
      const plan = planSlotsAfterNow([task], occupiedTasks, Date.now(), mode);
      const slot = plan[0];
      if (slot) {
        await onQuickReschedule(task, slot.newDueIso, task.duration_minutes);
      }
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <section
      aria-label={t("workspace.flex.title")}
      className="rounded-xl border border-[#CBD5E1] bg-gradient-to-r from-[#F8FAFC] via-white to-[#ECFEFF]/55 px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#ECFEFF] text-[#0E7490]">
            <Layers className="h-3.5 w-3.5" />
          </span>
          <span className="text-xs font-semibold text-[#0F172A]">{t("workspace.flex.title")}</span>
          <span className="font-mono-num rounded-full border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-0.5 text-[10px] font-semibold text-[#0E7490]">
            {tPlural("workspace.flex.count", tasks.length)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!collapsed && hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setExpandedAll((v) => !v)}
              className="rounded-md px-2 py-0.5 text-[11px] font-medium text-[#0E7490] hover:bg-[#ECFEFF]"
            >
              {expandedAll
                ? t("workspace.flex.showTop")
                : t("workspace.flex.expandAll", { count: hiddenCount })}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
          >
            {collapsed ? (
              <>
                <ChevronRight className="h-3.5 w-3.5" />
                <span>{t("workspace.flex.expand")}</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span>{t("workspace.flex.collapse")}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-2.5 flex flex-col divide-y divide-[#E2E8F0]/80">
          {visibleTasks.map((task) => {
            const scope = scopesById[task.scope_id];
            const accent = scope?.accent_color || "#0E7490";
            const canReschedule =
              Boolean(onQuickReschedule) &&
              canQuickRescheduleTask(task, currentUserId, membersMap);
            const canAccept = canAcceptTask(task, currentUserId, membersMap);
            const assigneeLabel =
              task.assignee_id === "UNASSIGNED"
                ? t("common.role.unassigned")
                : membersMap[task.assignee_id]?.display_name ||
                  (task.assignee_id === currentUserId ? t("workspace.flex.me") : task.assignee_id);
            const isBusy = busyTaskId === task.task_id;
            const stateMeta = STATE_META[task.state];

            return (
              <div
                key={task.task_id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0.5 last:pb-0.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: accent }}
                  />
                  <button
                    type="button"
                    onClick={() => onOpenInspector(task.task_id)}
                    className="truncate text-left text-xs font-medium text-[#0F172A] transition-colors hover:text-[#0E7490]"
                  >
                    {task.title}
                  </button>
                  <span className="font-mono-num shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#475569]">
                    {t("common.unit.minutes", { count: task.duration_minutes })}
                  </span>
                  {task.flex_window_end && (
                    <span className="font-mono-num shrink-0 rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10px] text-[#64748B]">
                      ≤ {formatShortDateTime(task.flex_window_end)}
                    </span>
                  )}
                  {task.state !== "READY" && stateMeta && (
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${stateMeta.badgeBg}`}
                    >
                      {stateMeta.label}
                    </span>
                  )}
                  {showAssignee && (
                    <span className="shrink-0 text-[11px] text-[#64748B]">· {assigneeLabel}</span>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {canReschedule && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void scheduleTask(task, "after_now")}
                        className="inline-flex items-center gap-1 rounded-md border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-1 text-[11px] font-medium text-[#0E7490] transition-colors hover:bg-[#CFFAFE] disabled:opacity-50"
                      >
                        <CalendarClock className="h-3 w-3" />
                        <span>{t("workspace.flex.afterNow")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void scheduleTask(task, "tomorrow")}
                        className="rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] font-medium text-[#475569] transition-colors hover:border-[#0F172A] hover:text-[#0F172A] disabled:opacity-50"
                      >
                        {t("workspace.flex.tomorrow10")}
                      </button>
                    </>
                  )}
                  {canAccept && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onAction(task, "accept")}
                      className="rounded-md bg-[#0E7490] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
                    >
                      {t("workspace.task.accept")}
                    </button>
                  )}
                  {task.state === "READY" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onAction(task, "complete")}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A] transition-colors hover:border-[#157347] hover:text-[#157347] disabled:opacity-50"
                    >
                      <Check className="h-3 w-3" />
                      <span>{t("workspace.task.complete")}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
