import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import type { QueryClient } from "@tanstack/react-query";
import { t, tPlural } from "../i18n";
import { api, ApiProblemError } from "../lib/api";
import { planSlotsAfterNow } from "../lib/dateUtils";
import { notifyQuotaOrError } from "../lib/quotaToast";
import type {
  Capabilities,
  TaskAction,
  TaskCard,
  TaskNegotiationLeaderDecision,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface UseWorkspaceActionsOptions {
  qc: QueryClient;
  capabilities: Capabilities | undefined;
  rawViewTasks: TaskCard[];
}

export function useWorkspaceActions({
  qc,
  capabilities,
  rawViewTasks,
}: UseWorkspaceActionsOptions) {
  const { openSettings, pushToast } = useUIStore(
    useShallow((s) => ({
      openSettings: s.openSettings,
      pushToast: s.pushToast,
    }))
  );

  const invalidateAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["capabilities"] });
    void qc.invalidateQueries({ queryKey: ["me"] });
    void qc.invalidateQueries({ queryKey: ["my-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-inbox"] });
    void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-facts"] });
    void qc.invalidateQueries({ queryKey: ["scopes"] });
    void qc.invalidateQueries({ queryKey: ["members-all"] });
    void qc.invalidateQueries({ queryKey: ["pending-runs"] });
    void qc.invalidateQueries({ queryKey: ["my-invites"] });
    void qc.invalidateQueries({ queryKey: ["task"] });
  }, [qc]);

  const invalidateScheduleAndTask = useCallback(
    (taskId?: string) => {
      void qc.invalidateQueries({ queryKey: ["my-schedule"] });
      void qc.invalidateQueries({ queryKey: ["my-inbox"] });
      void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
      if (taskId) {
        void qc.invalidateQueries({ queryKey: ["task", taskId] });
      }
    },
    [qc]
  );

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiProblemError && err.status === 409) {
        pushToast({
          message:
            err.code === "HARD_LOCK_CONFLICT"
              ? err.userMessage
              : t("workspace.action.conflictSynced"),
          tone: "warn",
        });
        invalidateAll();
        return;
      }
      notifyQuotaOrError(err, {
        fallback: t("workspace.action.fallback"),
        capabilities,
        pushToast,
        openSettings,
      });
    },
    [capabilities, invalidateAll, openSettings, pushToast]
  );

  const handleTaskAction = async (
    task: TaskCard,
    action: TaskAction,
    payload: Record<string, unknown> = {}
  ): Promise<boolean> => {
    try {
      const res = await api.taskAction(task.task_id, action, payload, task.version);
      invalidateScheduleAndTask(task.task_id);

      if (action === "complete") {
        const updatedTask = res.task;
        pushToast({
          message: t("workspace.action.completed", { title: task.title }),
          tone: "success",
          undoLabel: t("common.action.undo"),
          onUndo: async () => {
            await api.taskAction(updatedTask.task_id, "undo_complete", {}, updatedTask.version);
            invalidateScheduleAndTask(updatedTask.task_id);
          },
        });
      } else if (action === "toggle_rigidity") {
        pushToast({
          message:
            res.task.rigidity === "HARD_LOCK"
              ? t("workspace.action.locked", { title: task.title })
              : t("workspace.action.unlocked", { title: task.title }),
          tone: "info",
        });
      } else if (action === "accept") {
        pushToast({ message: t("workspace.action.accepted", { title: task.title }), tone: "success" });
      } else if (action === "decline") {
        pushToast({ message: t("workspace.action.declined", { title: task.title }), tone: "info" });
      }
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handleResolveNegotiation = async (
    taskId: string,
    negotiationId: string,
    payload: {
      decision: TaskNegotiationLeaderDecision;
      reply?: string;
      assignee_id?: string;
      due_at?: string;
      clear_due_at?: boolean;
      duration_minutes?: number;
      time_mode?: "EXACT" | "FLEXIBLE" | "TBD";
      flex_window_end?: string;
      clear_flex_window_end?: boolean;
      deliverable?: string;
      checklist?: string[];
    }
  ): Promise<boolean> => {
    try {
      await api.resolveTaskNegotiation(taskId, negotiationId, payload);
      invalidateScheduleAndTask(taskId);
      const label =
        payload.decision === "accept"
          ? t("workspace.action.negAccepted")
          : payload.decision === "counter"
            ? t("inspector.history.act.negotiation_counter")
            : payload.decision === "reassign"
              ? t("workspace.action.negReassigned")
              : payload.decision === "cancel_task"
                ? t("workspace.action.negCancelled")
                : payload.decision === "release_unassigned"
                  ? t("workspace.action.negUnassigned")
                  : t("workspace.action.negResolved");
      pushToast({ message: label, tone: "success" });
      return true;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handlePatchTask = async (
    taskId: string,
    payload: Record<string, unknown>,
    version: number
  ): Promise<TaskCard | false> => {
    try {
      const { task } = await api.patchTask(taskId, payload, version);
      invalidateScheduleAndTask(taskId);
      pushToast({ message: t("workspace.action.taskUpdated"), tone: "success" });
      return task;
    } catch (err) {
      handleApiError(err);
      return false;
    }
  };

  const handleReschedule = async (
    task: TaskCard,
    newDueIso: string,
    newDurationMin: number
  ) => {
    const prevDue = task.due_at;
    const prevDuration = task.duration_minutes;
    const prevMode = task.time_mode;
    try {
      const res = await api.patchTask(
        task.task_id,
        {
          due_at: newDueIso,
          duration_minutes: newDurationMin,
          time_mode: "EXACT",
        },
        task.version
      );
      invalidateScheduleAndTask(task.task_id);
      pushToast({
        message: t("workspace.action.rescheduled", { title: task.title }),
        tone: "success",
        undoLabel: t("common.action.undo"),
        onUndo: async () => {
          await api.patchTask(
            res.task.task_id,
            {
              due_at: prevDue,
              clear_due_at: prevDue === null,
              duration_minutes: prevDuration,
              time_mode: prevMode,
            },
            res.task.version
          );
          invalidateScheduleAndTask(res.task.task_id);
        },
      });
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleMoveToFlexible = async (task: TaskCard) => {
    const prevDue = task.due_at;
    const prevDuration = task.duration_minutes;
    const prevMode = task.time_mode;
    try {
      const res = await api.patchTask(
        task.task_id,
        { time_mode: "FLEXIBLE", clear_due_at: true },
        task.version
      );
      invalidateScheduleAndTask(task.task_id);
      pushToast({
        message: t("workspace.action.movedFlexible", { title: task.title }),
        tone: "info",
        undoLabel: t("common.action.undo"),
        onUndo: async () => {
          await api.patchTask(
            res.task.task_id,
            {
              due_at: prevDue,
              clear_due_at: prevDue === null,
              duration_minutes: prevDuration,
              time_mode: prevMode,
            },
            res.task.version
          );
          invalidateScheduleAndTask(res.task.task_id);
        },
      });
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleBatchMigrateOverdue = async (
    tasksToMove: TaskCard[],
    mode: "after_now" | "tomorrow" | "flexible"
  ) => {
    if (tasksToMove.length === 0) return;
    const snapshots: Array<{
      taskId: string;
      newVersion: number;
      prevDue: string | null;
      prevDuration: number;
      prevMode: TaskCard["time_mode"];
    }> = [];
    let blockedCount = 0;

    if (mode === "flexible") {
      for (const task of tasksToMove) {
        try {
          const res = await api.patchTask(
            task.task_id,
            { time_mode: "FLEXIBLE", clear_due_at: true },
            task.version
          );
          snapshots.push({
            taskId: res.task.task_id,
            newVersion: res.task.version,
            prevDue: task.due_at,
            prevDuration: task.duration_minutes,
            prevMode: task.time_mode,
          });
        } catch {
          blockedCount += 1;
        }
      }
    } else {
      const plan = planSlotsAfterNow(tasksToMove, rawViewTasks, Date.now(), mode);
      for (const { task, newDueIso } of plan) {
        try {
          const res = await api.patchTask(
            task.task_id,
            {
              due_at: newDueIso,
              duration_minutes: task.duration_minutes,
              time_mode: "EXACT",
            },
            task.version
          );
          snapshots.push({
            taskId: res.task.task_id,
            newVersion: res.task.version,
            prevDue: task.due_at,
            prevDuration: task.duration_minutes,
            prevMode: task.time_mode,
          });
        } catch {
          blockedCount += 1;
        }
      }
    }

    invalidateAll();
    if (snapshots.length === 0) {
      pushToast({ message: t("workspace.action.batchBlocked"), tone: "warn" });
      return;
    }

    const modeLabel =
      mode === "flexible"
        ? t("workspace.action.batchModeFlexible")
        : mode === "tomorrow"
          ? t("workspace.action.batchModeTomorrow")
          : t("workspace.action.batchModeAfterNow");
    pushToast({
      message:
        blockedCount > 0
          ? t("workspace.action.batchPartial", {
              count: snapshots.length,
              mode: modeLabel,
              blocked: blockedCount,
            })
          : tPlural("workspace.action.batchDone", snapshots.length, { mode: modeLabel }),
      tone: blockedCount > 0 ? "warn" : "success",
      undoLabel: t("common.action.undo"),
      onUndo: async () => {
        for (const s of snapshots) {
          await api
            .patchTask(
              s.taskId,
              {
                due_at: s.prevDue,
                clear_due_at: s.prevDue === null,
                duration_minutes: s.prevDuration,
                time_mode: s.prevMode,
              },
              s.newVersion
            )
            .catch(() => {});
        }
        invalidateAll();
      },
    });
  };

  return {
    invalidateAll,
    invalidateScheduleAndTask,
    handleApiError,
    handleTaskAction,
    handleResolveNegotiation,
    handlePatchTask,
    handleReschedule,
    handleMoveToFlexible,
    handleBatchMigrateOverdue,
  };
}
