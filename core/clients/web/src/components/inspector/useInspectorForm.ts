import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n";
import { api } from "../../lib/api";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "../../lib/dateUtils";
import { getTaskLimits, validateTaskFields } from "../../lib/taskValidation";
import { visualWidth } from "../../lib/textWidth";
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
  ) => Promise<boolean | void>;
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
  const [durationMin, setDurationMin] = useState(60);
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

  const ghostInputRef = useRef<HTMLInputElement | null>(null);
  const subFormsRef = useRef<HTMLDivElement | null>(null);
  const loadedTaskIdRef = useRef<string | null>(null);
  const loadedVersionRef = useRef<number | null>(null);
  const savedFromVersionRef = useRef<number | null>(null);
  const isDirtyRef = useRef(false);

  const resetFormFromTask = (src: TaskCard) => {
    setTitle(src.title);
    setChecklist(src.checklist);
    setDraftStep("");
    setDeliverable(src.deliverable || "");
    setTimeMode(src.time_mode);
    setDueLocal(toDatetimeLocalValue(src.due_at));
    setDurationMin(src.duration_minutes);
    setDependsOn(src.depends_on || []);
    setHandoffTarget(src.assignee_id);
    setSlotDrafts({});
    setSlotSaveAsFact({});
  };

  useEffect(() => {
    if (!task) {
      loadedTaskIdRef.current = null;
      loadedVersionRef.current = null;
      savedFromVersionRef.current = null;
      setExternalUpdateAvailable(false);
      return;
    }
    const isNewTask = loadedTaskIdRef.current !== task.task_id;
    const versionChanged = loadedVersionRef.current !== task.version;
    if (!isNewTask && !versionChanged) return;
    const ownSaveCompleted =
      !isNewTask &&
      savedFromVersionRef.current !== null &&
      task.version > savedFromVersionRef.current;
    if (!isNewTask && versionChanged && isDirtyRef.current && !ownSaveCompleted) {
      setExternalUpdateAvailable(true);
      return;
    }
    loadedTaskIdRef.current = task.task_id;
    loadedVersionRef.current = task.version;
    savedFromVersionRef.current = null;
    setExternalUpdateAvailable(false);
    resetFormFromTask(task);
    setMoreMenuOpen(false);
    setActiveSubForm(null);
    setDeclineReason("");
    setDiscardConfirmOpen(false);
    setRipple(null);
  }, [task]);

  useEffect(() => {
    if (activeSubForm !== null) {
      subFormsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [activeSubForm]);

  useEffect(() => {
    if (!task || timeMode !== "EXACT" || !dueLocal) {
      setRipple(null);
      return;
    }
    const iso = fromDatetimeLocalValue(dueLocal);
    if (!iso) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.ripplePreview(task.task_id, iso, durationMin);
        if (!cancelled) setRipple(res);
      } catch {
        if (!cancelled) setRipple(null);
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

  const { maxTitleUnits, maxChecklistItems, maxChecklistItemChars } = getTaskLimits(capabilities);

  const effectiveChecklist = useMemo(() => {
    const merged = [...checklist, ...(draftStep.trim() ? [draftStep.trim()] : [])];
    return merged.map((c) => c.trim()).filter(Boolean).slice(0, maxChecklistItems);
  }, [checklist, draftStep, maxChecklistItems]);

  const dependsChanged =
    !!task && JSON.stringify(dependsOn) !== JSON.stringify(task.depends_on || []);

  const isDirty =
    !!task &&
    (title.trim() !== task.title ||
      (deliverable.trim() || "") !== (task.deliverable || "") ||
      timeMode !== task.time_mode ||
      durationMin !== task.duration_minutes ||
      (timeMode === "EXACT" && dueLocal !== toDatetimeLocalValue(task.due_at)) ||
      dependsChanged ||
      JSON.stringify(effectiveChecklist) !== JSON.stringify(task.checklist));
  isDirtyRef.current = isDirty;

  const saveDisabled =
    !task ||
    busyAction !== null ||
    Boolean(ripple?.has_hard_conflict) ||
    (timeMode === "EXACT" && !dueLocal) ||
    !title.trim() ||
    visualWidth(title.trim()) > maxTitleUnits;

  const saveEdits = async (): Promise<boolean> => {
    if (!task || busyAction) return false;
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
    const patchPayload: Record<string, unknown> = {
      title: cleanTitle,
      checklist: effectiveChecklist,
      deliverable: cleanDeliverable || null,
      clear_deliverable: !cleanDeliverable,
      time_mode: timeMode,
      due_at: cleanDue,
      clear_due_at: timeMode !== "EXACT",
      duration_minutes: durationMin,
    };
    if (dependsChanged) patchPayload.depends_on = dependsOn;

    setBusyAction("save");
    try {
      savedFromVersionRef.current = task.version;
      const result = await onPatchTask(task.task_id, patchPayload, task.version);
      if (result === false) {
        savedFromVersionRef.current = null;
        return false;
      }
      setDraftStep("");
      setDiscardConfirmOpen(false);
      return true;
    } catch {
      savedFromVersionRef.current = null;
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
    setChecklist((prev) => [...prev, clean.slice(0, maxChecklistItemChars)]);
    setDraftStep("");
  };

  const dismissExternalUpdate = () => {
    if (!task) return;
    loadedVersionRef.current = task.version;
    setExternalUpdateAvailable(false);
    resetFormFromTask(task);
  };

  return {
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
    durationMin,
    setDurationMin,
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
    ghostInputRef,
    subFormsRef,
    maxTitleUnits,
    maxChecklistItems,
    maxChecklistItemChars,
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
