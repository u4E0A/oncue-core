import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { api } from "../../lib/api";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "../../lib/dateUtils";
import { getTaskLimits, validateTaskFields } from "../../lib/taskValidation";
import { clipToVisualWidth, visualWidth } from "../../lib/textWidth";
import type {
  Capabilities,
  RadarSnapshot,
  RippleImpact,
  TaskAction,
  TaskCard,
} from "../../lib/types";
import type { ToastItem } from "../../store/uiStore";

export type InspectorSubFormKind = "decline" | "relay" | "reschedule" | "cancel" | null;

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

interface UseInspectorFormOptions {
  task: TaskCard | null;
  loading: boolean;
  capabilities?: Capabilities;
  onPatchTask: (
    taskId: string,
    payload: Record<string, unknown>,
    expectedVersion?: number
  ) => Promise<TaskCard | boolean | void>;
  onAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void>;
  openInspector: (taskId: string) => void;
  closeInspector: () => void;
  pushToast: PushToastFn;
}

export function useInspectorForm({
  task,
  loading,
  capabilities,
  onPatchTask,
  onAction,
  openInspector,
  closeInspector,
  pushToast,
}: UseInspectorFormOptions) {
  const [title, setTitle] = useState("");
  const [checklist, setChecklist] = useState<string[]>([]);
  const [draftStep, setDraftStep] = useState("");
  const [deliverable, setDeliverable] = useState("");
  const [timeMode, setTimeMode] = useState<"EXACT" | "FLEXIBLE" | "TBD">("TBD");
  const [dueLocal, setDueLocal] = useState("");
  const [flexWindowEndLocal, setFlexWindowEndLocal] = useState("");
  const [durationMin, setDurationMin] = useState(60);
  const [endTimeInvalid, setEndTimeInvalid] = useState(false);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [ripple, setRipple] = useState<RippleImpact | null>(null);
  const [slotDrafts, setSlotDrafts] = useState<Record<string, string>>({});
  const [slotSaveAsFact, setSlotSaveAsFact] = useState<Record<string, boolean>>({});

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [activeSubForm, setActiveSubForm] = useState<InspectorSubFormKind>(null);
  const [relayAssignee, setRelayAssignee] = useState("");
  const [relayTitle, setRelayTitle] = useState("");
  const [handoffTarget, setHandoffTarget] = useState("");
  const [handoffRadar, setHandoffRadar] = useState<RadarSnapshot | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [declineReason, setDeclineReason] = useState("");
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [externalUpdateAvailable, setExternalUpdateAvailable] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [formResetTick, setFormResetTick] = useState(0);

  const ghostInputRef = useRef<HTMLInputElement | null>(null);
  const subFormsRef = useRef<HTMLDivElement | null>(null);
  const [base, setBase] = useState<TaskCard | null>(null);
  const isDirtyRef = useRef(false);
  const activeTaskId = useRef(task?.task_id);
  const [previewPending, setPreviewPending] = useState(false);

  const resetFormFromTask = (src: TaskCard) => {
    setBase(src);
    setExternalUpdateAvailable(false);
    setTitle(src.title);
    setChecklist(src.checklist);
    setDraftStep("");
    setDeliverable(src.deliverable || "");
    setTimeMode(src.time_mode);
    setDueLocal(toDatetimeLocalValue(src.due_at));
    setFlexWindowEndLocal(toDatetimeLocalValue(src.flex_window_end));
    setDurationMin(src.duration_minutes);
    setEndTimeInvalid(false);
    setDependsOn(src.depends_on || []);
    setHandoffTarget(src.assignee_id);
    setSlotDrafts({});
    setSlotSaveAsFact({});
    setFormResetTick((t) => t + 1);
  };

  useEffect(() => {
    activeTaskId.current = task?.task_id;
    if (!task) {
      setBase(null);
      setExternalUpdateAvailable(false);
      return;
    }
    if (base && base.task_id === task.task_id) {
      if (task.version <= base.version) return;
      if (isDirtyRef.current) {
        setExternalUpdateAvailable(true);
        return;
      }
    }
    resetFormFromTask(task);
    setMoreMenuOpen(false);
    setActiveSubForm(null);
    setDeclineReason("");
    setDiscardConfirmOpen(false);
    setRipple(null);
  }, [task, base]);

  useEffect(() => {
    if (activeSubForm !== null) {
      subFormsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [activeSubForm]);

  useEffect(() => {
    setRipple(null);
    setPreviewPending(false);
    if (!task || timeMode !== "EXACT" || !dueLocal) {
      return;
    }
    const iso = fromDatetimeLocalValue(dueLocal);
    if (!iso) return;
    setPreviewPending(true);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.ripplePreview(task.task_id, iso, durationMin);
        if (!cancelled) setRipple(res);
      } catch {
        if (!cancelled) setRipple(null);
      } finally {
        if (!cancelled) setPreviewPending(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [task?.task_id, timeMode, dueLocal, durationMin]);

  const taskIdForRadar = task?.task_id;
  const taskScopeIdForRadar = task?.scope_id;
  const taskAssigneeForRadar = task?.assignee_id;
  useEffect(() => {
    if (
      !taskIdForRadar ||
      !taskScopeIdForRadar ||
      !handoffTarget ||
      handoffTarget === taskAssigneeForRadar ||
      taskScopeIdForRadar.startsWith("personal/")
    ) {
      setHandoffRadar(null);
      return;
    }
    let cancelled = false;
    api
      .radar(taskScopeIdForRadar, handoffTarget)
      .then((res) => {
        if (!cancelled) setHandoffRadar(res);
      })
      .catch(() => {
        if (!cancelled) setHandoffRadar(null);
      });
    return () => {
      cancelled = true;
    };
  }, [taskIdForRadar, taskScopeIdForRadar, taskAssigneeForRadar, handoffTarget]);

  const {
    maxTitleUnits,
    maxChecklistItems,
    maxChecklistItemChars,
    maxChecklistItemVisualUnits,
  } = getTaskLimits(capabilities);

  const effectiveChecklist = useMemo(() => {
    const merged = [...checklist, ...(draftStep.trim() ? [draftStep.trim()] : [])];
    return merged.map((c) => c.trim()).filter(Boolean).slice(0, maxChecklistItems);
  }, [checklist, draftStep, maxChecklistItems]);

  const dependsChanged =
    !!base && JSON.stringify(dependsOn) !== JSON.stringify(base.depends_on || []);

  const closed = task?.state === "DONE" || task?.state === "CANCELLED_NOTICE";
  const isDirty =
    !!base &&
    (title.trim() !== base.title ||
      (deliverable.trim() || "") !== (base.deliverable || "") ||
      timeMode !== base.time_mode ||
      durationMin !== base.duration_minutes ||
      (timeMode === "EXACT" && dueLocal !== toDatetimeLocalValue(base.due_at)) ||
      (timeMode === "FLEXIBLE" &&
        flexWindowEndLocal !== toDatetimeLocalValue(base.flex_window_end)) ||
      dependsChanged ||
      JSON.stringify(effectiveChecklist) !== JSON.stringify(base.checklist));
  isDirtyRef.current = isDirty;

  const scheduleChanged =
    !!base && (base.time_mode !== timeMode || base.duration_minutes !== durationMin ||
      toDatetimeLocalValue(base.due_at) !== dueLocal);
  const saveDisabled =
    !task || closed || externalUpdateAvailable ||
    base?.task_id !== task.task_id || base.version !== task.version ||
    (scheduleChanged && previewPending) ||
    busyAction !== null ||
    (scheduleChanged && Boolean(ripple?.has_hard_conflict)) ||
    (timeMode === "EXACT" && (!dueLocal || endTimeInvalid)) ||
    !title.trim() ||
    visualWidth(title.trim()) > maxTitleUnits ||
    effectiveChecklist.some((item) => visualWidth(item) > maxChecklistItemVisualUnits);

  const saveEdits = async (): Promise<boolean> => {
    if (!task || !base || saveDisabled || !isDirty) return false;
    const validationErr = validateTaskFields(
      { title, checklist: effectiveChecklist, deliverable },
      capabilities
    );
    if (validationErr) {
      pushToast({ message: validationErr, tone: "warn" });
      return false;
    }
    const cleanTitle = title.trim();
    if (timeMode === "EXACT" && !dueLocal) {
      pushToast({ message: t("inspector.saveSelectStart"), tone: "warn" });
      return false;
    }
    const cleanDeliverable = deliverable.trim();
    const cleanDue = timeMode === "EXACT" ? fromDatetimeLocalValue(dueLocal) : null;
    const patchPayload: Record<string, unknown> = {};
    if (cleanTitle !== task.title) patchPayload.title = cleanTitle;
    if (JSON.stringify(effectiveChecklist) !== JSON.stringify(task.checklist)) {
      patchPayload.checklist = effectiveChecklist;
    }
    if (cleanDeliverable !== (task.deliverable || "")) {
      if (cleanDeliverable) patchPayload.deliverable = cleanDeliverable;
      else patchPayload.clear_deliverable = true;
    }
    if (timeMode !== task.time_mode) patchPayload.time_mode = timeMode;
    if (timeMode === "EXACT" && (timeMode !== task.time_mode || dueLocal !== toDatetimeLocalValue(task.due_at))) {
      if (!cleanDue) return false;
      patchPayload.due_at = cleanDue;
    } else if (timeMode !== task.time_mode && timeMode !== "EXACT" && task.due_at) {
      patchPayload.clear_due_at = true;
    }
    if (timeMode === "FLEXIBLE") {
      const prevFlex = toDatetimeLocalValue(task.flex_window_end);
      if (flexWindowEndLocal !== prevFlex || timeMode !== task.time_mode) {
        if (flexWindowEndLocal) {
          const flexIso = fromDatetimeLocalValue(flexWindowEndLocal);
          if (flexIso) patchPayload.flex_window_end = flexIso;
        } else if (task.flex_window_end) {
          patchPayload.clear_flex_window_end = true;
        }
      }
    } else if (timeMode !== task.time_mode && task.flex_window_end) {
      patchPayload.clear_flex_window_end = true;
    }
    if (durationMin !== task.duration_minutes) patchPayload.duration_minutes = durationMin;
    if (dependsChanged) patchPayload.depends_on = dependsOn;

    setBusyAction("save");
    try {
      const result = await onPatchTask(task.task_id, patchPayload, base.version);
      if (result === false || activeTaskId.current !== task.task_id) return false;
      // A concurrent refetch may arrive before the mutation resolves. Only
      // the response to our PATCH can confirm which draft was persisted.
      if (typeof result === "object") resetFormFromTask(result);
      setDiscardConfirmOpen(false);
      return true;
    } catch {
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const runTaskAction = async (
    action: TaskAction,
    payload?: Record<string, unknown>,
    key: string = action
  ): Promise<boolean> => {
    if (!task || busyAction) return false;
    setBusyAction(key);
    try {
      const result = await onAction(task, action, payload);
      return result !== false;
    } catch {
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const requestClose = () => {
    if (isDirtyRef.current && !loading) {
      setDiscardConfirmOpen(true);
      return;
    }
    closeInspector();
  };

  const navigateToDependency = (depId: string) => {
    if (isDirtyRef.current) {
      pushToast({ message: t("inspector.saveBeforeSwitch"), tone: "warn" });
      setDiscardConfirmOpen(true);
      return;
    }
    openInspector(depId);
  };

  const commitDraftStep = () => {
    const clean = draftStep.trim();
    if (!clean || checklist.length >= maxChecklistItems) return;
    if (visualWidth(clean) > maxChecklistItemVisualUnits) {
      pushToast({
        message: t("common.validate.checklistItemTooLong", {
          maxChars: maxChecklistItemChars,
          maxUnits: maxChecklistItemVisualUnits,
        }),
        tone: "warn",
      });
      return;
    }
    setChecklist((prev) => [...prev, clipToVisualWidth(clean, maxChecklistItemVisualUnits)]);
    setDraftStep("");
  };

  const dismissExternalUpdate = () => {
    if (!task || busyAction === "save") return;
    resetFormFromTask(task);
  };

  return {
    editingDisabled: closed || busyAction === "save",
    title,
    setTitle,
    checklist,
    setChecklist,
    draftStep,
    setDraftStep,
    deliverable,
    setDeliverable,
    timeMode,
    setTimeMode,
    dueLocal,
    setDueLocal,
    flexWindowEndLocal,
    setFlexWindowEndLocal,
    durationMin,
    setDurationMin,
    setEndTimeInvalid,
    dependsOn,
    setDependsOn,
    ripple,
    slotDrafts,
    setSlotDrafts,
    slotSaveAsFact,
    setSlotSaveAsFact,
    moreMenuOpen,
    setMoreMenuOpen,
    activeSubForm,
    setActiveSubForm,
    relayAssignee,
    setRelayAssignee,
    relayTitle,
    setRelayTitle,
    handoffTarget,
    setHandoffTarget,
    handoffRadar,
    rescheduleReason,
    setRescheduleReason,
    declineReason,
    setDeclineReason,
    discardConfirmOpen,
    setDiscardConfirmOpen,
    externalUpdateAvailable,
    busyAction,
    historyRevision,
    setHistoryRevision,
    formResetTick,
    ghostInputRef,
    subFormsRef,
    maxTitleUnits,
    maxChecklistItems,
    maxChecklistItemChars,
    maxChecklistItemVisualUnits,
    effectiveChecklist,
    isDirty,
    saveDisabled,
    resetFormFromTask,
    saveEdits,
    runTaskAction,
    requestClose,
    navigateToDependency,
    commitDraftStep,
    dismissExternalUpdate,
  };
}
