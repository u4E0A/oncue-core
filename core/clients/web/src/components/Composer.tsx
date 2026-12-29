import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { AnimatePresence, motion } from "motion/react";
import { Loader2, Paperclip, Sparkles } from "lucide-react";
import { useT } from "../i18n";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes } from "../lib/api";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "../lib/dateUtils";
import { formatModShortcut } from "../lib/platform";
import { notifyQuotaOrError } from "../lib/quotaToast";
import { getTaskLimits, normalizeChecklistLines, validateTaskFields } from "../lib/taskValidation";
import type {
  Capabilities,
  LiveStageInfo,
  RunRecord,
  Scope,
  ScopeMember,
  ScopeSuggestionsResponse,
  TaskAssignSuggestionItem,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";
import {
  LlmPromptBanner,
  PerspectiveBanner,
  RadarStrip,
  StreamingStageBanner,
} from "./composer/ComposerBanners";
import { QuickCreatePopover } from "./composer/QuickCreatePopover";
import { useComposerAutocomplete } from "./composer/useComposerAutocomplete";
import {
  clipToVisualWidth,
  SLASH_COMMANDS,
  SPEAKER_HEADER_RE,
} from "./composer/composerUtils";

interface ComposerProps {
  scopes: Scope[];
  membersByScope: Record<string, ScopeMember[]>;
  capabilities: Capabilities | undefined;
  currentUserId: string;
  isInstanceAdmin?: boolean;
  onOpenAdmin?: () => void;
  liveStage: LiveStageInfo | null;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onCreatedTask: () => void;
  onRunStarted: (run: RunRecord) => void;
}

export function Composer({
  scopes,
  membersByScope,
  capabilities,
  currentUserId,
  isInstanceAdmin = false,
  onOpenAdmin,
  liveStage,
  textareaRef,
  onCreatedTask,
  onRunStarted,
}: ComposerProps) {
  const { t, tPlural, locale } = useT();
  const {
    activeNav,
    scopeFilter,
    targetScope,
    setTargetScope,
    composerDraft,
    setComposerDraft,
    composerPrefill,
    setComposerPrefill,
    quickCreateSlot,
    setQuickCreateSlot,
    openSettings,
    pushToast,
  } = useUIStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      scopeFilter: s.scopeFilter,
      targetScope: s.targetScope,
      setTargetScope: s.setTargetScope,
      composerDraft: s.composerDraft,
      setComposerDraft: s.setComposerDraft,
      composerPrefill: s.composerPrefill,
      setComposerPrefill: s.setComposerPrefill,
      quickCreateSlot: s.quickCreateSlot,
      setQuickCreateSlot: s.setQuickCreateSlot,
      openSettings: s.openSettings,
      pushToast: s.pushToast,
    }))
  );

  const text = composerDraft;
  const setText = (next: string | ((prev: string) => string)) => {
    if (typeof next === "function") {
      const current = useUIStore.getState().composerDraft;
      setComposerDraft(next(current));
    } else {
      setComposerDraft(next);
    }
  };

  const submitRef = useRef<() => Promise<void>>(async () => {});
  const {
    scopeMembers,
    setCursorPos,
    setAcDismissed,
    acIndex,
    acItems,
    radarData,
    composingRef,
    applyAcItem,
    handleKeyDown,
  } = useComposerAutocomplete({
    text,
    setText,
    targetScope,
    setTargetScope,
    scopes,
    membersByScope,
    textareaRef,
    onSubmitShortcut: () => submitRef.current(),
  });

  const [perspectiveMode, setPerspectiveMode] = useState<"to_me" | "from_me" | "group">("to_me");
  const [fromMeTarget, setFromMeTarget] = useState<string>("");
  const [draggingFile, setDraggingFile] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [llmPromptVisible, setLlmPromptVisible] = useState(false);

  const [quickOpen, setQuickOpen] = useState(false);
  const [quickCreating, setQuickCreating] = useState(false);
  const quickCreatingRef = useRef(false);
  const [qTitle, setQTitle] = useState("");
  const [qChecklist, setQChecklist] = useState("");
  const [qDueLocal, setQDueLocal] = useState("");
  const [qFlexEndLocal, setQFlexEndLocal] = useState("");
  const [qTimeMode, setQTimeMode] = useState<"EXACT" | "FLEXIBLE" | "TBD">("TBD");
  const [qDuration, setQDuration] = useState<number>(60);
  const [qRigidity, setQRigidity] = useState<"NEGOTIABLE" | "HARD_LOCK">("NEGOTIABLE");
  const [qAssignee, setQAssignee] = useState<string>(currentUserId);
  const [qDeliverable, setQDeliverable] = useState("");
  const [scopeSuggestions, setScopeSuggestions] = useState<ScopeSuggestionsResponse | null>(null);
  const [aiTaskSuggestions, setAiTaskSuggestions] = useState<TaskAssignSuggestionItem[]>([]);
  const [loadingAiTasks, setLoadingAiTasks] = useState(false);

  useEffect(() => {
    setAiTaskSuggestions([]);
  }, [quickOpen, targetScope]);

  useEffect(() => {
    if (!quickOpen || !targetScope) return;
    let cancelled = false;
    const effectiveAssignee = targetScope.startsWith("personal/")
      ? currentUserId
      : qAssignee || currentUserId;
    Promise.resolve(api.getScopeSuggestions?.(targetScope, effectiveAssignee))
      .then((res) => {
        if (cancelled || !res) return;
        setScopeSuggestions(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [quickOpen, targetScope, qAssignee, currentUserId]);

  const applyTaskSuggestion = (item: TaskAssignSuggestionItem) => {
    setQTitle(item.title);
    setQChecklist(item.checklist.join("\n"));
    setQDeliverable(item.deliverable || "");
    if (!targetScope.startsWith("personal/") && item.assignee_id) {
      setQAssignee(item.assignee_id);
    }
    setQTimeMode(item.time_mode);
    if (item.duration_minutes > 0) {
      setQDuration(item.duration_minutes);
    }
    if (item.time_mode === "EXACT" && item.due_at) {
      setQDueLocal(toDatetimeLocalValue(item.due_at));
    } else {
      setQDueLocal("");
    }
  };

  const handleGenerateAiTasks = async () => {
    if (!targetScope) return;
    setLoadingAiTasks(true);
    try {
      const effectiveAssignee = targetScope.startsWith("personal/")
        ? currentUserId
        : qAssignee || currentUserId;
      const res = await api.generateAIScopeSuggestions(targetScope, {
        assignee_id: effectiveAssignee,
        hint: qTitle.trim() || undefined,
      });
      if (Array.isArray(res?.items)) {
        setAiTaskSuggestions(res.items);
      }
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, t("workspace.composer.aiTaskSuggestFailed")), tone: "warn" });
    } finally {
      setLoadingAiTasks(false);
    }
  };

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const quickTitleRef = useRef<HTMLInputElement | null>(null);
  const ingestAbortRef = useRef<AbortController | null>(null);
  const quickPrefilledFromDraftRef = useRef(false);
  const cancelledByUserRef = useRef(false);

  const trimmedInput = text.trim();
  const isPlanInput = /^\/(plan|规划)(?=\s|$)/i.test(trimmedInput);
  const cleanComposerText = trimmedInput.replace(
    /^\/(assign|private|notes|batch|plan|安排|私事|纪要|批量|规划)\s*/i,
    ""
  );
  const activeMaxChars = isPlanInput
    ? (capabilities?.limits?.max_plan_chars ?? 4000)
    : (capabilities?.limits?.max_ingest_chars ?? 30000);
  const batchThreshold = capabilities?.limits?.batch_threshold_chars ?? 2000;
  const chunkSize = capabilities?.limits?.ingest_chunk_size ?? 1600;
  const maxIngestChunks = capabilities?.limits?.max_ingest_chunks ?? 10;
  const cleanCharCount = cleanComposerText.length;
  const isBatchEstimate =
    !isPlanInput && (/^\/(batch|批量)(?=\s|$)/i.test(trimmedInput) || cleanCharCount > batchThreshold);
  const estimatedChunks =
    isBatchEstimate && cleanCharCount > 0 ? Math.max(1, Math.ceil(cleanCharCount / chunkSize)) : 0;

  useEffect(() => {
    if (composerPrefill) {
      const existing = useUIStore.getState().composerDraft;
      const next = existing ? `${existing.trimEnd()} ${composerPrefill}` : composerPrefill;
      setText(next);
      setCursorPos(next.length);
      setAcDismissed(false);
      setComposerPrefill("");
      textareaRef.current?.focus();
    }
  }, [composerPrefill, setComposerPrefill, textareaRef]);

  useEffect(() => {
    if (!quickCreateSlot) return;
    quickPrefilledFromDraftRef.current = false;
    if (quickCreateSlot.dueLocal) {
      setQTimeMode("EXACT");
      setQDueLocal(quickCreateSlot.dueLocal);
    } else {
      setQTimeMode("TBD");
      setQDueLocal("");
    }
    setQDuration(60);
    setQRigidity("NEGOTIABLE");
    setQAssignee(currentUserId);
    setQuickOpen(true);
    setQuickCreateSlot(null);
    window.setTimeout(() => quickTitleRef.current?.focus(), 40);
  }, [quickCreateSlot, setQuickCreateSlot, currentUserId]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = 22;
    const clamped = Math.min(8 * lineHeight + 8, Math.max(2 * lineHeight, el.scrollHeight));
    el.style.height = `${clamped}px`;
  }, [text, textareaRef]);

  const selectableScopes = useMemo(
    () =>
      scopes.map((s) => ({
        id: s.scope_id,
        label: s.effective_tier === "PERSONAL" ? t("common.personalSpace") : s.name,
        dotColor: s.accent_color || "#0E7490",
        isPersonal: s.effective_tier === "PERSONAL",
      })),
    [scopes, t]
  );

  useEffect(() => {
    if (selectableScopes.length > 0 && !selectableScopes.some((s) => s.id === targetScope)) {
      const teamId = activeNav.startsWith("team:") ? activeNav.slice(5) : null;
      const fromNav = teamId ? selectableScopes.find((s) => s.id === teamId) : undefined;
      const fromFilter =
        !fromNav && activeNav === "me" && scopeFilter !== "ALL"
          ? selectableScopes.find((s) => s.id === scopeFilter)
          : undefined;
      const def =
        fromNav ??
        fromFilter ??
        selectableScopes.find((s) => s.isPersonal) ??
        selectableScopes[0];
      setTargetScope(def.id);
    }
  }, [selectableScopes, targetScope, activeNav, scopeFilter, setTargetScope]);

  const showPerspectiveBar = useMemo(() => {
    if (!text || text.length > 300) return false;
    if (text.includes("@")) return false;
    if (SPEAKER_HEADER_RE.test(text)) return false;
    return /(?:你|你们|您|\b(?:you|your|yours)\b|あなた|君|そちら)/i.test(text);
  }, [text]);

  const handleSubmit = async () => {
    const raw = text.trim();
    if (!raw || submitting) return;

    let mode: "auto" | "parse" | "plan" | "batch" = "auto";
    if (/^\/(plan|规划)(?=\s|$)/i.test(raw)) mode = "plan";
    else if (/^\/(batch|批量)(?=\s|$)/i.test(raw) || raw.length > 2000) mode = "batch";
    else if (/^\/(notes|纪要)(?=\s|$)/i.test(raw)) mode = "parse";

    const cleanText = raw.replace(/^\/(assign|private|notes|batch|plan|安排|私事|纪要|批量|规划)\s*/i, "");
    if (!cleanText) return;

    const maxChars =
      mode === "plan"
        ? (capabilities?.limits?.max_plan_chars ?? 4000)
        : (capabilities?.limits?.max_ingest_chars ?? 30000);
    if (cleanText.length > maxChars) {
      pushToast({
        message: t("workspace.composer.inputTooLong", { count: cleanText.length, max: maxChars }),
        tone: "warn",
      });
      return;
    }

    let effectiveScope = targetScope;
    if (/^\/(private|私事)(?=\s|$)/i.test(raw)) {
      const p = scopes.find((s) => s.effective_tier === "PERSONAL");
      if (p) effectiveScope = p.scope_id;
    }

    const inputMode = showPerspectiveBar
      ? perspectiveMode === "to_me"
        ? "pasted_dm_to_me"
        : perspectiveMode === "from_me"
          ? "pasted_dm_from_me"
          : "group_chat"
      : SPEAKER_HEADER_RE.test(cleanText)
        ? "group_chat"
        : "self_composer";

    setSubmitting(true);
    setLlmPromptVisible(false);
    cancelledByUserRef.current = false;
    ingestAbortRef.current?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    ingestAbortRef.current = controller;
    try {
      const { run } = await api.ingest(
        effectiveScope,
        {
          raw_text: cleanText,
          mode,
          perspective_meta: {
            speaker_id: currentUserId,
            addressee_id:
              inputMode === "pasted_dm_from_me" && fromMeTarget ? fromMeTarget : null,
            input_mode: inputMode,
          },
        },
        controller ? { signal: controller.signal } : undefined
      );
      if (cancelledByUserRef.current) return;
      setRunningId(run.run_id);
      onRunStarted(run);
      if (run.status === "COMPLETED") {
        setText("");
        onCreatedTask();
        pushToast({ message: t("workspace.composer.added"), tone: "success" });
      }
    } catch (err) {
      if (cancelledByUserRef.current || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      if (err instanceof ApiProblemError && err.code === "LLM_NOT_CONFIGURED") {
        setLlmPromptVisible(true);
      } else {
        notifyQuotaOrError(err, {
          fallback: t("workspace.composer.submitFailed"),
          capabilities,
          pushToast,
          openSettings,
        });
      }
    } finally {
      if (ingestAbortRef.current === controller) {
        ingestAbortRef.current = null;
      }
      setSubmitting(false);
      setRunningId(null);
    }
  };
  submitRef.current = handleSubmit;

  const openQuickCreateFromDraft = () => {
    const raw = text.trim();
    if (!raw) {
      quickPrefilledFromDraftRef.current = false;
      setQAssignee(currentUserId);
      setQuickOpen(true);
      return;
    }
    quickPrefilledFromDraftRef.current = true;
    const isPrivate = /^\/(private|私事)(?=\s|$)/i.test(raw);
    const personal = isPrivate ? scopes.find((s) => s.effective_tier === "PERSONAL") : undefined;
    const nextTargetScope = personal ? personal.scope_id : targetScope;
    if (personal) {
      setTargetScope(personal.scope_id);
    }
    let cleaned = raw.replace(/^\/(assign|private|notes|batch|plan|安排|私事|纪要|批量|规划)\s*/i, "");
    let matchedMemberId = currentUserId;
    const mention = cleaned.match(/@([^\s@]+)/);
    if (mention && !isPrivate && !nextTargetScope.startsWith("personal/")) {
      const tok = mention[1].toLowerCase();
      const matched = scopeMembers.find(
        (m) =>
          m.display_name.toLowerCase() === tok ||
          (m.username && m.username.toLowerCase() === tok) ||
          m.unique_aliases.some((a) => a.toLowerCase() === tok)
      );
      if (matched) {
        matchedMemberId = matched.user_id;
        cleaned = cleaned.replace(mention[0], "").trim();
      }
    }
    const { maxTitleUnits } = getTaskLimits(capabilities);
    setQTitle(clipToVisualWidth(cleaned, maxTitleUnits));
    setQAssignee(matchedMemberId);
    setQuickOpen(true);
  };

  const handleQuickCreate = async () => {
    if (quickCreatingRef.current || quickCreating) return;
    const title = qTitle.trim();
    const validationErr = validateTaskFields(
      { title: qTitle, checklist: qChecklist, deliverable: qDeliverable },
      capabilities
    );
    if (validationErr) {
      pushToast({ message: validationErr, tone: "warn" });
      return;
    }
    if (qTimeMode === "EXACT" && !qDueLocal) {
      pushToast({ message: t("inspector.saveSelectStart"), tone: "warn" });
      return;
    }
    const dueIso = qTimeMode === "EXACT" ? fromDatetimeLocalValue(qDueLocal) : null;
    const flexEndIso =
      qTimeMode === "FLEXIBLE" && qFlexEndLocal ? fromDatetimeLocalValue(qFlexEndLocal) : null;
    const rawLines = normalizeChecklistLines(qChecklist);
    const cleanDeliverable = qDeliverable.trim();
    quickCreatingRef.current = true;
    setQuickCreating(true);
    try {
      await api.createTask(targetScope, {
        title,
        checklist: rawLines,
        deliverable: cleanDeliverable || null,
        assignee_id: targetScope.startsWith("personal/") ? currentUserId : qAssignee || currentUserId,
        due_at: dueIso,
        flex_window_end: flexEndIso,
        time_mode: qTimeMode,
        duration_minutes: qDuration,
        rigidity: qRigidity,
        source_text: quickPrefilledFromDraftRef.current && text.trim() ? text.trim() : null,
      });
      setQuickOpen(false);
      setQTitle("");
      setQChecklist("");
      setQDeliverable("");
      setQDueLocal("");
      setQFlexEndLocal("");
      setQTimeMode("TBD");
      setQDuration(60);
      setQRigidity("NEGOTIABLE");
      setLlmPromptVisible(false);
      if (quickPrefilledFromDraftRef.current && text.trim()) setText("");
      quickPrefilledFromDraftRef.current = false;
      onCreatedTask();
      pushToast({ message: t("workspace.composer.createdTask", { title }), tone: "success" });
    } catch (err) {
      notifyQuotaOrError(err, {
        fallback: t("workspace.composer.createFailed"),
        capabilities,
        pushToast,
        openSettings,
      });
    } finally {
      quickCreatingRef.current = false;
      setQuickCreating(false);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const maxBytes = capabilities?.limits?.max_parser_upload_bytes ?? 2 * 1024 * 1024;
    const maxIngestChars = capabilities?.limits?.max_ingest_chars ?? 30000;
    const chunks: string[] = [];
    for (const file of Array.from(files)) {
      if (file.size === 0) {
        pushToast({ message: t("workspace.composer.fileEmpty", { name: file.name }), tone: "warn" });
        continue;
      }
      if (file.size > maxBytes) {
        pushToast({
          message: t("workspace.composer.fileTooLarge", {
            name: file.name,
            limit: formatLimitBytes(maxBytes),
          }),
          tone: "warn",
        });
        continue;
      }
      try {
        const res = await api.uploadFileForParse(file);
        chunks.push(res.raw_text);
      } catch (err) {
        if (err instanceof ApiProblemError) {
          pushToast({ message: err.userMessage, tone: "warn" });
          continue;
        }
        try {
          const fallback = await file.text();
          if (!fallback.trim()) {
            pushToast({ message: t("workspace.composer.fileEmpty", { name: file.name }), tone: "warn" });
            continue;
          }
          if (fallback.length > maxIngestChars) {
            pushToast({
              message: t("workspace.composer.fileReadTooLong", {
                name: file.name,
                count: fallback.length,
                max: maxIngestChars,
              }),
              tone: "warn",
            });
            continue;
          }
          chunks.push(fallback);
        } catch {
          pushToast({ message: t("workspace.composer.fileReadFailed", { name: file.name }), tone: "warn" });
        }
      }
    }
    if (chunks.length === 0) return;
    const merged = chunks.join("\n\n---\n\n");
    setText((prev) => (prev ? `${prev}\n\n${merged}` : merged));
    pushToast({ message: tPlural("workspace.composer.filesLoaded", chunks.length), tone: "info" });
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingFile(false);
    void handleFiles(e.dataTransfer.files);
  };

  const activeRunId = runningId || liveStage?.run_id || null;
  const activeStage = liveStage?.stage || (submitting ? "starting" : null);
  const isWaitingStage = Boolean(activeStage);
  const llmDisabledUpfront = capabilities?.llm_configured === false;
  const {
    maxTitleUnits,
    maxChecklistItems,
    maxChecklistItemChars,
    maxChecklistItemVisualUnits,
  } = getTaskLimits(capabilities);

  useEffect(() => {
    if (!isWaitingStage) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    const timer = window.setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
    return () => window.clearInterval(timer);
  }, [isWaitingStage]);

  const activeSlashCmd = useMemo(() => {
    const m = text.trimStart().match(/^\/(assign|private|notes|plan|batch|安排|私事|纪要|规划|批量)(?=\s|$)/i);
    if (!m) return null;
    const tok = `/${m[1].toLowerCase()}`;
    return SLASH_COMMANDS.find((c) => c.en === tok || c.zh === tok) || null;
  }, [text]);

  return (
    <section className="relative">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDraggingFile(true);
        }}
        onDragLeave={() => setDraggingFile(false)}
        onDrop={onDrop}
        className={`relative rounded-2xl border bg-white transition-all ${
          draggingFile
            ? "border-dashed border-[#0E7490] bg-[#ECFEFF]/50 ring-2 ring-[#0E7490]/15"
            : "border-[#E2E8F0] shadow-[0_2px_12px_rgba(15,23,42,0.04)] focus-within:border-[#0E7490] focus-within:shadow-[0_6px_22px_rgba(14,116,144,0.09)]"
        }`}
      >
        <PerspectiveBanner
          visible={showPerspectiveBar}
          perspectiveMode={perspectiveMode}
          setPerspectiveMode={setPerspectiveMode}
          scopeMembers={scopeMembers}
          fromMeTarget={fromMeTarget}
          setFromMeTarget={setFromMeTarget}
        />

        <div className="px-4 pb-3 pt-3.5">
          <div className="relative">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              onChange={(e) => {
                const nextVal = e.target.value;
                const sel = e.currentTarget.selectionStart;
                const nextPos =
                  typeof sel === "number" && (sel > 0 || nextVal.length === 0)
                    ? sel
                    : nextVal.length;
                setText(nextVal);
                setCursorPos(nextPos);
                setAcDismissed(false);
              }}
              onClick={(e) => {
                const sel = e.currentTarget.selectionStart;
                if (typeof sel === "number") setCursorPos(sel);
                setAcDismissed(false);
              }}
              onKeyUp={(e) => {
                const sel = e.currentTarget.selectionStart;
                if (typeof sel === "number") setCursorPos(sel);
              }}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={handleKeyDown}
              placeholder={
                llmDisabledUpfront
                  ? t("workspace.composer.placeholderNoAi")
                  : t("workspace.composer.placeholder")
              }
              className="w-full resize-none border-none bg-transparent text-sm leading-relaxed text-[#0F172A] outline-none placeholder:text-[#94A3B8]"
            />

            <AnimatePresence>
              {acItems.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.97, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: -4 }}
                  transition={{ duration: 0.13 }}
                  className="absolute left-0 top-full z-40 mt-1 w-80 max-w-full rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-[0_12px_30px_rgba(15,23,42,0.14)]"
                >
                  <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium text-[#94A3B8]">
                    <span>{acItems[0].kind === "slash" ? t("workspace.composer.acCommands") : t("workspace.composer.acMembers")}</span>
                    <span className="font-mono-num">↑↓ ↵ · Esc</span>
                  </div>
                  {acItems.map((it, idx) => (
                    <button
                      key={it.kind === "slash" ? it.id : it.user_id}
                      type="button"
                      onClick={() => applyAcItem(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        idx === acIndex ? "bg-[#ECFEFF] text-[#164E63]" : "hover:bg-[#F4F7FA]"
                      }`}
                    >
                      {it.kind === "slash" ? (
                        <div>
                          <div className="font-medium">
                            <span className="font-mono-num text-[#0E7490]">
                              {locale === "zh-CN" ? it.zh : it.en}
                            </span>{" "}
                            <span aria-hidden="true" className="font-normal text-[#64748B]">
                              ·
                            </span>{" "}
                            <span className="font-normal text-[#64748B]">
                              {locale === "zh-CN" ? it.en : it.zh}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#64748B]">{it.desc}</div>
                        </div>
                      ) : (
                        <>
                          <span className="font-medium">
                            @{it.name}
                            {it.handle && (
                              <span className="ml-1.5 font-mono-num text-[10px] font-normal text-[#64748B]">
                                @{it.handle}
                              </span>
                            )}
                          </span>
                          <span className="text-[11px] text-[#64748B]">{it.meta}</span>
                        </>
                      )}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <RadarStrip
            radarData={radarData}
            onFillSlot={(label) => {
              setText((prev) => `${prev.trim()} ${label} `);
              pushToast({ message: t("workspace.composer.radarFilled", { label }), tone: "success" });
            }}
          />

          <StreamingStageBanner
            activeStage={activeStage}
            liveStage={liveStage}
            elapsedSec={elapsedSec}
            canCancel={Boolean(submitting || activeRunId)}
            onCancel={() => {
              cancelledByUserRef.current = true;
              ingestAbortRef.current?.abort();
              if (activeRunId) void api.cancelRun(activeRunId).catch(() => {});
              setSubmitting(false);
              setRunningId(null);
              pushToast({ message: t("workspace.composer.cancelled"), tone: "info" });
            }}
          />

          <LlmPromptBanner
            visible={llmPromptVisible}
            isInstanceAdmin={isInstanceAdmin}
            allowUserByok={capabilities?.allow_user_byok}
            onOpenAdmin={onOpenAdmin}
            onOpenQuickCreate={openQuickCreateFromDraft}
            onOpenLlmSettings={() => openSettings("llm")}
          />

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[#E2E8F0] pt-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <CueSelect
                ariaLabel={t("workspace.composer.targetScopeAria")}
                size="sm"
                variant="subtle"
                value={targetScope}
                onValueChange={setTargetScope}
                options={selectableScopes.map((s) => ({
                  value: s.id,
                  label: s.label,
                  dotColor: s.dotColor,
                }))}
              />

              {activeSlashCmd && (
                <span className="rounded-md border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-0.5 text-[11px] font-medium text-[#155E75]">
                  {activeSlashCmd.label}
                </span>
              )}

              {estimatedChunks > 1 && (
                <span
                  data-testid="composer-chunk-estimate"
                  className={`font-mono-num rounded-md border px-2 py-0.5 text-[11px] ${
                    estimatedChunks > maxIngestChunks
                      ? "border-[#FECACA] bg-[#FEF2F2] font-medium text-[#B91C1C]"
                      : "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]"
                  }`}
                >
                  {t("workspace.composer.chunkEstimate", { count: estimatedChunks })}
                </span>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".txt,.md,.markdown,.vtt,.log"
                className="hidden"
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span>{t("workspace.composer.importFile")}</span>
              </button>

              <span className="hidden text-[11px] text-[#94A3B8] sm:inline">
                <code className="font-mono-num">/</code> {t("workspace.composer.hintSlash")} ·{" "}
                <code className="font-mono-num">@</code> {t("workspace.composer.hintAt")}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {cleanCharCount >= Math.floor(activeMaxChars * 0.8) && (
                <span
                  data-testid="composer-char-counter"
                  className={`font-mono-num text-[11px] ${
                    cleanCharCount > activeMaxChars
                      ? "font-semibold text-[#E11D48]"
                      : "text-[#D97706]"
                  }`}
                >
                  {t("workspace.composer.charCounter", { count: cleanCharCount, max: activeMaxChars })}
                </span>
              )}
              {text.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setText("");
                    setLlmPromptVisible(false);
                  }}
                  className="px-2 py-1 text-xs text-[#94A3B8] hover:text-[#0F172A]"
                >
                  {t("common.action.clear")}
                </button>
              )}

              <QuickCreatePopover
                open={quickOpen}
                onOpenChange={setQuickOpen}
                onOpenFromDraft={openQuickCreateFromDraft}
                llmDisabledUpfront={llmDisabledUpfront}
                llmConfigured={Boolean(capabilities?.llm_configured)}
                quickTitleRef={quickTitleRef}
                targetScope={targetScope}
                scopeMembers={scopeMembers}
                scopeSuggestions={scopeSuggestions}
                aiTaskSuggestions={aiTaskSuggestions}
                loadingAiTasks={loadingAiTasks}
                onGenerateAiTasks={handleGenerateAiTasks}
                onApplySuggestion={applyTaskSuggestion}
                qTitle={qTitle}
                setQTitle={setQTitle}
                qChecklist={qChecklist}
                setQChecklist={setQChecklist}
                maxTitleUnits={maxTitleUnits}
                maxChecklistItems={maxChecklistItems}
                maxChecklistItemChars={maxChecklistItemChars}
                maxChecklistItemVisualUnits={maxChecklistItemVisualUnits}
                qTimeMode={qTimeMode}
                setQTimeMode={setQTimeMode}
                qDueLocal={qDueLocal}
                setQDueLocal={setQDueLocal}
                qFlexEndLocal={qFlexEndLocal}
                setQFlexEndLocal={setQFlexEndLocal}
                qDuration={qDuration}
                setQDuration={setQDuration}
                qAssignee={qAssignee}
                setQAssignee={setQAssignee}
                qRigidity={qRigidity}
                setQRigidity={setQRigidity}
                qDeliverable={qDeliverable}
                setQDeliverable={setQDeliverable}
                onSubmit={handleQuickCreate}
              />

              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmit()}
                title={
                  capabilities?.llm_configured
                    ? t("workspace.composer.submitTitleAi", { shortcut: formatModShortcut("↵") })
                    : t("workspace.composer.submitTitle", { shortcut: formatModShortcut("↵") })
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                  llmDisabledUpfront
                    ? "border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                    : "bg-[#0E7490] text-white hover:bg-[#155E75]"
                }`}
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>{submitting ? t("workspace.composer.submitting") : t("workspace.composer.submit")}</span>
                {!submitting && text.trim().length > 0 && (
                  <kbd className="font-mono-num hidden rounded bg-white/20 px-1 py-0.2 text-[10px] text-white/95 sm:inline">
                    {formatModShortcut("↵")}
                  </kbd>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
