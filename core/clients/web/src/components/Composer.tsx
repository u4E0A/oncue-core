import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Loader2, Paperclip, Sparkles } from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes } from "../lib/api";
import { toDatetimeLocalValue } from "../lib/dateUtils";
import { formatModShortcut } from "../lib/platform";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../lib/textWidth";
import type {
  Capabilities,
  LiveStageInfo,
  RadarSnapshot,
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
  const {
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
  } = useUIStore();

  const text = composerDraft;
  const setText = (next: string | ((prev: string) => string)) => {
    if (typeof next === "function") {
      const current = useUIStore.getState().composerDraft;
      setComposerDraft(next(current));
    } else {
      setComposerDraft(next);
    }
  };

  const [cursorPos, setCursorPos] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const [perspectiveMode, setPerspectiveMode] = useState<"to_me" | "from_me" | "group">("to_me");
  const [fromMeTarget, setFromMeTarget] = useState<string>("");
  const [draggingFile, setDraggingFile] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [radarData, setRadarData] = useState<{
    member: ScopeMember;
    snapshot: RadarSnapshot;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [llmPromptVisible, setLlmPromptVisible] = useState(false);

  const [quickOpen, setQuickOpen] = useState(false);
  const [qTitle, setQTitle] = useState("");
  const [qChecklist, setQChecklist] = useState("");
  const [qDueLocal, setQDueLocal] = useState("");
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
    if (item.time_mode === "EXACT" && item.due_at) {
      setQDueLocal(toDatetimeLocalValue(item.due_at));
    } else if (item.time_mode !== "EXACT") {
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
      pushToast({ message: formatFriendlyError(err, "AI 推荐生成失败"), tone: "warn" });
    } finally {
      setLoadingAiTasks(false);
    }
  };

  const composingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const quickTitleRef = useRef<HTMLInputElement | null>(null);
  const ingestAbortRef = useRef<AbortController | null>(null);
  const quickPrefilledFromDraftRef = useRef(false);
  const cancelledByUserRef = useRef(false);

  const trimmedInput = text.trim();
  const isPlanInput = /^\/(plan|规划)\b/i.test(trimmedInput);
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
    !isPlanInput && (/^\/(batch|批量)\b/i.test(trimmedInput) || cleanCharCount > batchThreshold);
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
        label: s.effective_tier === "PERSONAL" ? "个人空间" : s.name,
        dotColor: s.accent_color || "#0E7490",
      })),
    [scopes]
  );

  useEffect(() => {
    if (selectableScopes.length > 0 && !selectableScopes.some((s) => s.id === targetScope)) {
      const def = selectableScopes.find((s) => s.id === "default") ?? selectableScopes[0];
      setTargetScope(def.id);
    }
  }, [selectableScopes, targetScope, setTargetScope]);

  const scopeMembers = useMemo(() => {
    const list = membersByScope[targetScope] || [];
    return targetScope.startsWith("personal/") ? [] : list;
  }, [membersByScope, targetScope]);

  const showPerspectiveBar = useMemo(() => {
    if (!text || text.length > 300) return false;
    if (text.includes("@")) return false;
    if (SPEAKER_HEADER_RE.test(text)) return false;
    return /(?:你|你们|您|\b(?:you|your|yours)\b|あなた|君|そちら)/i.test(text);
  }, [text]);

  const effectiveCursor = Math.min(text.length, Math.max(0, cursorPos || text.length));
  const textBeforeCursor = text.slice(0, effectiveCursor);
  const acItems = useMemo(() => {
    if (acDismissed) return [];
    const slashMatch = text.match(/^\/([^\s]*)$/);
    if (slashMatch) {
      const q = slashMatch[1].toLowerCase();
      return SLASH_COMMANDS.filter(
        (c) =>
          c.en.slice(1).includes(q) ||
          c.zh.slice(1).includes(q) ||
          c.label.includes(q)
      ).map((c) => ({ kind: "slash" as const, ...c }));
    }
    const atMatch = textBeforeCursor.match(/@([^\s@]*)$/);
    if (atMatch && scopeMembers.length > 0) {
      const q = atMatch[1].toLowerCase();
      return scopeMembers
        .filter(
          (m) =>
            m.display_name.toLowerCase().includes(q) ||
            (m.username && m.username.toLowerCase().includes(q)) ||
            m.unique_aliases.some((a) => a.toLowerCase().includes(q))
        )
        .map((m) => ({
          kind: "member" as const,
          user_id: m.user_id,
          name: m.display_name,
          handle: m.username || null,
          meta: m.status === "SHADOW" ? "未加入" : "成员",
        }));
    }
    return [];
  }, [acDismissed, text, textBeforeCursor, scopeMembers]);

  useEffect(() => {
    setAcIndex(0);
  }, [acItems.length]);

  useEffect(() => {
    const mentionMatch = text.match(/@([^\s@，。,.:：;；!！?？]+)/);
    if (!mentionMatch || targetScope.startsWith("personal/")) {
      setRadarData(null);
      return;
    }
    const token = mentionMatch[1].toLowerCase();
    const matched = scopeMembers.find(
      (m) =>
        m.display_name.toLowerCase() === token ||
        (m.username && m.username.toLowerCase() === token) ||
        m.unique_aliases.some((a) => a.toLowerCase() === token)
    );
    if (!matched) {
      setRadarData(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const snap = await api.radar(targetScope, matched.user_id);
        setRadarData({ member: matched, snapshot: snap });
      } catch {
        setRadarData(null);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [text, targetScope, scopeMembers]);

  const applyAcItem = (idx: number) => {
    const item = acItems[idx];
    if (!item) return;
    if (item.kind === "slash") {
      let nextVal = `/${item.id} `;
      if (item.id === "private") {
        const personal = scopes.find((s) => s.effective_tier === "PERSONAL");
        if (personal) setTargetScope(personal.scope_id);
        nextVal = "/private ";
      }
      setText(nextVal);
      setCursorPos(nextVal.length);
      setAcDismissed(false);
    } else {
      const prefix = textBeforeCursor.replace(/@[^\s@]*$/, `@${item.name} `);
      const suffix = text.slice(effectiveCursor);
      const nextVal = `${prefix}${suffix}`;
      setText(nextVal);
      setCursorPos(prefix.length);
      setAcDismissed(false);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange?.(prefix.length, prefix.length);
        }
      }, 0);
      return;
    }
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (acItems.length > 0) {
      if (e.key === "Escape") {
        e.preventDefault();
        setAcDismissed(true);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAcIndex((i) => (i + 1) % acItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAcIndex((i) => (i - 1 + acItems.length) % acItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyAcItem(acIndex);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleSubmit = async () => {
    const raw = text.trim();
    if (!raw || submitting) return;

    let mode: "auto" | "parse" | "plan" | "batch" = "auto";
    if (/^\/(plan|规划)\b/i.test(raw)) mode = "plan";
    else if (/^\/(batch|批量)\b/i.test(raw) || raw.length > 2000) mode = "batch";
    else if (/^\/(notes|纪要)\b/i.test(raw)) mode = "parse";

    const cleanText = raw.replace(/^\/(assign|private|notes|batch|plan|安排|私事|纪要|批量|规划)\s*/i, "");
    if (!cleanText) return;

    const maxChars =
      mode === "plan"
        ? (capabilities?.limits?.max_plan_chars ?? 4000)
        : (capabilities?.limits?.max_ingest_chars ?? 30000);
    if (cleanText.length > maxChars) {
      pushToast({
        message: `输入内容过长（${cleanText.length}/${maxChars} 字），请精简或拆分后再提交。`,
        tone: "warn",
      });
      return;
    }

    let effectiveScope = targetScope;
    if (/^\/(private|私事)\b/i.test(raw)) {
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
        pushToast({ message: "已添加并更新排期", tone: "success" });
      }
    } catch (err) {
      if (cancelledByUserRef.current || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      if (err instanceof ApiProblemError && err.code === "LLM_NOT_CONFIGURED") {
        setLlmPromptVisible(true);
      } else if (
        err instanceof ApiProblemError &&
        (err.code === "AI_QUOTA_EXCEEDED" || err.code === "PLAN_LIMIT_EXCEEDED") &&
        Boolean(capabilities?.commercial?.billing_enabled)
      ) {
        pushToast({
          message: err.userMessage,
          tone: "warn",
          actionLabel: "查看套餐",
          onAction: () => openSettings("billing"),
        });
      } else {
        pushToast({ message: formatFriendlyError(err, "提交失败，请稍后重试"), tone: "warn" });
      }
    } finally {
      if (ingestAbortRef.current === controller) {
        ingestAbortRef.current = null;
      }
      setSubmitting(false);
      setRunningId(null);
    }
  };

  const openQuickCreateFromDraft = () => {
    const raw = text.trim();
    if (!raw) {
      quickPrefilledFromDraftRef.current = false;
      setQAssignee(currentUserId);
      setQuickOpen(true);
      return;
    }
    quickPrefilledFromDraftRef.current = true;
    const isPrivate = /^\/(private|私事)\b/i.test(raw);
    if (isPrivate) {
      const personal = scopes.find((s) => s.effective_tier === "PERSONAL");
      if (personal) setTargetScope(personal.scope_id);
    }
    let cleaned = raw.replace(/^\/(assign|private|notes|batch|plan|安排|私事|纪要|批量|规划)\s*/i, "");
    let matchedMemberId = currentUserId;
    const mention = cleaned.match(/@([^\s@]+)/);
    if (mention && !targetScope.startsWith("personal/")) {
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
    const maxTitleUnits = capabilities?.limits?.max_task_title_chars ?? MAX_TITLE_VISUAL_UNITS;
    setQTitle(clipToVisualWidth(cleaned, maxTitleUnits));
    setQAssignee(matchedMemberId);
    setQuickOpen(true);
  };

  const handleQuickCreate = async () => {
    const title = qTitle.trim();
    const maxTitleUnits = capabilities?.limits?.max_task_title_chars ?? MAX_TITLE_VISUAL_UNITS;
    const maxChecklistItems = capabilities?.limits?.max_checklist_items ?? 3;
    const maxChecklistItemChars = capabilities?.limits?.max_checklist_item_chars ?? 25;
    if (!title) {
      pushToast({ message: "请输入任务标题", tone: "warn" });
      return;
    }
    if (visualWidth(title) > maxTitleUnits) {
      pushToast({
        message: `标题过长，请精简至 ${Math.floor(maxTitleUnits / 2)} 个汉字或 ${maxTitleUnits} 个英文字符以内`,
        tone: "warn",
      });
      return;
    }
    const rawLines = qChecklist.split("\n").map((s) => s.trim()).filter(Boolean);
    if (rawLines.length > maxChecklistItems) {
      pushToast({ message: `执行步骤最多 ${maxChecklistItems} 项`, tone: "warn" });
      return;
    }
    if (rawLines.some((line) => line.length > maxChecklistItemChars)) {
      pushToast({ message: `每项执行步骤不能超过 ${maxChecklistItemChars} 个字`, tone: "warn" });
      return;
    }
    const cleanDeliverable = qDeliverable.trim();
    if (cleanDeliverable.length > 500) {
      pushToast({ message: "交付物说明不可超过 500 字", tone: "warn" });
      return;
    }
    try {
      await api.createTask(targetScope, {
        title,
        checklist: rawLines,
        deliverable: cleanDeliverable || null,
        assignee_id: targetScope.startsWith("personal/") ? currentUserId : qAssignee || currentUserId,
        due_at: qTimeMode === "EXACT" && qDueLocal ? new Date(qDueLocal).toISOString() : null,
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
      setQTimeMode("TBD");
      setQDuration(60);
      setQRigidity("NEGOTIABLE");
      setLlmPromptVisible(false);
      if (quickPrefilledFromDraftRef.current && text.trim()) setText("");
      quickPrefilledFromDraftRef.current = false;
      onCreatedTask();
      pushToast({ message: `已创建「${title}」`, tone: "success" });
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "创建任务失败，请稍后重试"), tone: "warn" });
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const maxBytes = capabilities?.limits?.max_parser_upload_bytes ?? 2 * 1024 * 1024;
    const maxIngestChars = capabilities?.limits?.max_ingest_chars ?? 30000;
    const chunks: string[] = [];
    for (const file of Array.from(files)) {
      if (file.size === 0) {
        pushToast({ message: `文件「${file.name}」为空，无法解析。`, tone: "warn" });
        continue;
      }
      if (file.size > maxBytes) {
        pushToast({
          message: `文件「${file.name}」超出解析上限（最大 ${formatLimitBytes(maxBytes)}）。`,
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
            pushToast({ message: `文件「${file.name}」内容为空`, tone: "warn" });
            continue;
          }
          if (fallback.length > maxIngestChars) {
            pushToast({
              message: `文件「${file.name}」内容过长（${fallback.length}/${maxIngestChars} 字），请拆分后再试。`,
              tone: "warn",
            });
            continue;
          }
          chunks.push(fallback);
        } catch {
          pushToast({ message: `读取文件「${file.name}」失败`, tone: "warn" });
        }
      }
    }
    if (chunks.length === 0) return;
    const merged = chunks.join("\n\n---\n\n");
    setText((prev) => (prev ? `${prev}\n\n${merged}` : merged));
    pushToast({ message: `已载入 ${chunks.length} 份文件`, tone: "info" });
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
  const maxChecklistItems = capabilities?.limits?.max_checklist_items ?? 3;
  const maxChecklistItemChars = capabilities?.limits?.max_checklist_item_chars ?? 25;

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
    const m = text.trimStart().match(/^\/(assign|private|notes|plan|batch|安排|私事|纪要|规划|批量)\b/i);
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
                  ? "输入安排，或直接粘贴内容（当前未启用 AI，点右侧「快速新建」）"
                  : "输入安排，或直接粘贴聊天与纪要…"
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
                    <span>{acItems[0].kind === "slash" ? "命令" : "成员"}</span>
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
                            <span className="font-mono-num text-[#0E7490]">{it.en}</span>{" "}
                            <span className="font-normal text-[#64748B]">· {it.zh}</span>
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
              pushToast({ message: `已填入最近空闲时段 ${label}`, tone: "success" });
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
              pushToast({ message: "已取消本次分析", tone: "info" });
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
                ariaLabel="目标工作区"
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
                  长文分段：约 {estimatedChunks} 段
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
                <span>导入文件</span>
              </button>

              <span className="hidden text-[11px] text-[#94A3B8] sm:inline">
                <code className="font-mono-num">/</code> 命令 ·{" "}
                <code className="font-mono-num">@</code> 成员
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
                  {cleanCharCount}/{activeMaxChars} 字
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
                  清空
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
                maxChecklistItems={maxChecklistItems}
                maxChecklistItemChars={maxChecklistItemChars}
                qTimeMode={qTimeMode}
                setQTimeMode={setQTimeMode}
                qDueLocal={qDueLocal}
                setQDueLocal={setQDueLocal}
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
                    ? `AI 解析并排期 (${formatModShortcut("↵")})`
                    : `提交 (${formatModShortcut("↵")})`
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
                <span>{submitting ? "整理中…" : "添加"}</span>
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
