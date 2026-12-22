import { useCallback } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { api, ApiProblemError, formatFriendlyError } from "../lib/api";
import { planSlotsAfterNow } from "../lib/dateUtils";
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
  const { openSettings, pushToast } = useUIStore();

  const invalidateAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["capabilities"] });
    void qc.invalidateQueries({ queryKey: ["me"] });
    void qc.invalidateQueries({ queryKey: ["my-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-inbox"] });
    void qc.invalidateQueries({ queryKey: ["scope-schedule"] });
    void qc.invalidateQueries({ queryKey: ["my-facts"] });
    void qc.invalidateQueries({ queryKey: ["scopes"] });
    void qc.invalidateQueries({ queryKey: ["members-all"] });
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
      if (err instanceof ApiProblemError) {
        if (err.status === 409) {
          pushToast({
            message:
              err.code === "HARD_LOCK_CONFLICT" ? err.userMessage : "日程已更新，已自动同步",
            tone: "warn",
          });
          invalidateAll();
          return;
        }
        let message = err.userMessage;
        if (err.isAiQuotaExceeded) {
          const used = err.meta?.used_today;
          const limit = err.meta?.daily_limit;
          const reqUnits = err.meta?.required_units;
          if (
            typeof used === "number" &&
            typeof limit === "number" &&
            !/\d+\s*\/\s*\d+/.test(message)
          ) {
            const base = `${message.replace(/[。．.]+$/, "")}（今日已用 ${used} / ${limit} 次`;
            message =
              typeof reqUnits === "number" && reqUnits > 1
                ? `${base} · 本次预计消耗 ${reqUnits} 次）`
                : `${base}）`;
          }
        }
        if (Boolean(capabilities?.commercial?.billing_enabled) && err.isQuotaOrPlanError) {
          pushToast({
            message,
            tone: "warn",
            actionLabel: "查看套餐",
            onAction: () => openSettings("billing"),
          });
          return;
        }
        pushToast({ message, tone: "warn" });
        return;
      }
      pushToast({ message: formatFriendlyError(err, "操作未完成，请重试"), tone: "warn" });
    },
    [capabilities?.commercial?.billing_enabled, invalidateAll, openSettings, pushToast]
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
          message: `已完成「${task.title}」`,
          tone: "success",
          undoLabel: "撤销",
          onUndo: async () => {
            await api.taskAction(updatedTask.task_id, "undo_complete", {}, updatedTask.version);
            invalidateScheduleAndTask(updatedTask.task_id);
          },
        });
      } else if (action === "toggle_rigidity") {
        pushToast({
          message:
            res.task.rigidity === "HARD_LOCK"
              ? `已锁定「${task.title}」`
              : `已取消锁定「${task.title}」`,
          tone: "info",
        });
      } else if (action === "accept") {
        pushToast({ message: `已接受「${task.title}」`, tone: "success" });
      } else if (action === "decline") {
        pushToast({ message: `已拒绝「${task.title}」，已通知发起人`, tone: "info" });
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
    }
  ): Promise<boolean> => {
    try {
      await api.resolveTaskNegotiation(taskId, negotiationId, payload);
      invalidateScheduleAndTask(taskId);
      const label =
        payload.decision === "accept"
          ? "已采纳协商方案并更新任务"
          : payload.decision === "reassign"
            ? "已改派任务负责人"
            : payload.decision === "cancel_task"
              ? "已取消该任务"
              : payload.decision === "release_unassigned"
                ? "已转为待指派"
                : "协商反馈已处理";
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
  ): Promise<boolean> => {
    try {
      await api.patchTask(taskId, payload, version);
      invalidateScheduleAndTask(taskId);
      pushToast({ message: "日程详情已更新", tone: "success" });
      return true;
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
        message: `已调整「${task.title}」时段`,
        tone: "success",
        undoLabel: "撤销",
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
        message: `已将「${task.title}」转入弹性待办`,
        tone: "info",
        undoLabel: "撤销",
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
      pushToast({ message: "无法调整：目标时段已被锁定", tone: "warn" });
      return;
    }

    const modeLabel =
      mode === "flexible"
        ? "已转为本周弹性"
        : mode === "tomorrow"
          ? "已顺延至明天"
          : "已顺延至此刻后";
    pushToast({
      message:
        blockedCount > 0
          ? `${snapshots.length} 项${modeLabel}（${blockedCount} 项因冲突保持原位）`
          : `${snapshots.length} 项逾期任务${modeLabel}`,
      tone: blockedCount > 0 ? "warn" : "success",
      undoLabel: "撤销",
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
