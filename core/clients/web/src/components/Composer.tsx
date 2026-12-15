import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import {
  AlertCircle,
  Loader2,
  Paperclip,
  PlusCircle,
  Sparkles,
  X,
} from "lucide-react";
import { api, ApiProblemError, formatFriendlyError, formatLimitBytes } from "../lib/api";
import { formatShortDateTime, toDatetimeLocalValue } from "../lib/dateUtils";
import { SPRING_GENTLE } from "../lib/motion";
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
import { CueSegmented } from "./ui/CueSegmented";
import { CueSelect } from "./ui/CueSelect";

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

const SLASH_COMMANDS = [
  { id: "assign", en: "/assign", zh: "/安排", label: "安排任务", desc: "指派给成员并检查排期冲突" },
  { id: "private", en: "/private", zh: "/私事", label: "记录私事", desc: "仅自己可见，他人仅见忙碌时段" },
  { id: "notes", en: "/notes", zh: "/纪要", label: "导入纪要", desc: "从聊天或会议纪要提取任务" },
  { id: "plan", en: "/plan", zh: "/规划", label: "目标规划", desc: "按目标拆解分工并避开冲突" },
  { id: "batch", en: "/batch", zh: "/批量", label: "批量导入", desc: "导入长文并批量确认待办" },
];

const STAGE_LABEL: Record<string, string> = {
  starting: "已收到，准备整理…",
  reading_context: "正在对照已有安排与资料…",
  extracting: "正在逐条整理待办事项…",
  planning: "正在安排任务顺序…",
  verifying: "正在检查排期冲突…",
  checking_conflicts: "正在核对日程冲突…",
};

const SPEAKER_HEADER_RE =
  /(^|\n)\s*[\w\u4e00-\u9fff\u3040-\u30ff]+(?:\s+(?!\d{1,2}:\d{2})[\w\u4e00-\u9fff\u3040-\u30ff]+)?(?:\s+\d{1,2}:\d{2})?\s*[:：]/m;

function clipToVisualWidth(input: string, maxUnits: number): string {
  let out = "";
  for (const ch of input) {
    const candidate = out + ch;
    if (visualWidth(candidate) > maxUnits) break;
    out = candidate;
  }
  return out.trim();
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

  // Quick structured deterministic creation Popover (works 100% zero-LLM)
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

  // Auto-grow 2..8 lines
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = 22;
    const clamped = Math.min(8 * lineHeight + 8, Math.max(2 * lineHeight, el.scrollHeight));
    el.style.height = `${clamped}px`;
  }, [text, textareaRef]);

  // Ensure targetScope points to a valid existing scope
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

  // Perspective capsule: ONLY when no speaker headers, contains 2nd-person pronoun, no "@", <=300 chars
  const showPerspectiveBar = useMemo(() => {
    if (!text || text.length > 300) return false;
    if (text.includes("@")) return false;
    if (SPEAKER_HEADER_RE.test(text)) return false;
    return /(?:你|你们|您|\b(?:you|your|yours)\b|あなた|君|そちら)/i.test(text);
  }, [text]);

  // Slash or @ autocomplete items (cursor-aware)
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

  // 150ms debounced sanitized Radar check when @member appears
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
    // Strictly protect CJK IME composition!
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
    const rawLines = qChecklist
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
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
      if (quickPrefilledFromDraftRef.current && text.trim()) {
        setText("");
      }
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
  const qChecklistLines = qChecklist.split("\n").map((s) => s.trim()).filter(Boolean);
  const qHasChecklistErr =
    qChecklistLines.length > maxChecklistItems ||
    qChecklistLines.some((l) => l.length > maxChecklistItemChars);

  useEffect(() => {
    if (!isWaitingStage) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isWaitingStage]);
  const hardConflict = radarData?.snapshot.blocks.find((b) => b.rigidity === "HARD_LOCK");
  const nextFreeSlot = radarData?.snapshot.suggested_slots[0];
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
        {/* Perspective Disambiguation Capsule (Scenario 3) */}
        <AnimatePresence initial={false}>
          {showPerspectiveBar && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={SPRING_GENTLE}
              className="overflow-hidden border-b border-[#A5F3FC] bg-[#ECFEFF]/80 px-4 py-2 text-xs text-[#164E63] first:rounded-t-[15px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">这条消息是谁发给谁的？</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPerspectiveMode("to_me")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      perspectiveMode === "to_me"
                        ? "bg-[#0E7490] text-white"
                        : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                    }`}
                  >
                    别人发给我（「你」指我）
                  </button>
                  <button
                    type="button"
                    onClick={() => setPerspectiveMode("from_me")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      perspectiveMode === "from_me"
                        ? "bg-[#0E7490] text-white"
                        : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                    }`}
                  >
                    我发给他人
                  </button>
                  {perspectiveMode === "from_me" && scopeMembers.length > 0 && (
                    <CueSelect
                      ariaLabel="选择接收对象"
                      size="sm"
                      value={fromMeTarget}
                      onValueChange={setFromMeTarget}
                      placeholder="选择对象…"
                      options={scopeMembers.map((m) => ({
                        value: m.user_id,
                        label: m.display_name,
                        avatarText: m.display_name.slice(0, 1),
                      }))}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => setPerspectiveMode("group")}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      perspectiveMode === "group"
                        ? "bg-[#0E7490] text-white"
                        : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                    }`}
                  >
                    群聊
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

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

            {/* Slash / @ Autocomplete Popover anchored cleanly under textarea */}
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
                        idx === acIndex
                          ? "bg-[#ECFEFF] text-[#164E63]"
                          : "hover:bg-[#F4F7FA]"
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

          {/* Sanitized Live Radar Strip */}
          <AnimatePresence initial={false}>
            {radarData && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={SPRING_GENTLE}
                className="overflow-hidden"
              >
                <div
                  className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    hardConflict
                      ? "border-[#FCD34D] bg-[#FFFBEB] text-[#78350F]"
                      : radarData.snapshot.blocks.length > 0
                        ? "border-[#A5F3FC] bg-[#ECFEFF]/75 text-[#164E63]"
                        : "border-[#E2E8F0] bg-[#F4F7FA] text-[#475569]"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: hardConflict
                          ? "#D97706"
                          : radarData.snapshot.blocks.length > 0
                            ? "#0E7490"
                            : "#157347",
                      }}
                    />
                    <strong className="text-[#0F172A]">{radarData.member.display_name}</strong>
                    <span>进行中 {radarData.snapshot.active_task_count} 项</span>
                    {radarData.snapshot.blocks.slice(0, 2).map((b, i) => (
                      <span key={i} className="font-mono-num text-[11px] opacity-85">
                        · {formatShortDateTime(b.start_at)}（{b.rigidity === "HARD_LOCK" ? "已锁定" : "可协商"}）
                      </span>
                    ))}
                    {radarData.snapshot.blocks.length === 0 && (
                      <span className="text-[#157347]">· 近期空闲</span>
                    )}
                  </div>
                  {nextFreeSlot && (
                    <button
                      type="button"
                      onClick={() => {
                        const label = formatShortDateTime(nextFreeSlot.start_at);
                        setText((prev) => `${prev.trim()} ${label} `);
                        pushToast({ message: `已填入最近空闲时段 ${label}`, tone: "success" });
                      }}
                      className="rounded-md bg-[#0F172A] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#1E293B]"
                    >
                      排到 {formatShortDateTime(nextFreeSlot.start_at)}
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Streaming Stage Indicator */}
          <AnimatePresence>
            {activeStage && (
              <motion.div
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="mt-2 overflow-hidden rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/80 text-xs text-[#164E63]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0E7490]" />
                    <span className="font-medium">
                      {activeStage === "extracting" && liveStage?.total_chunks && liveStage.total_chunks > 1
                        ? `正在分段提取待办（${liveStage.completed_chunks ?? 0}/${liveStage.total_chunks} 段）…`
                        : STAGE_LABEL[activeStage] || "正在整理…"}
                    </span>
                    {elapsedSec >= 3 && (
                      <span className="font-mono-num rounded bg-white/80 px-1.5 py-0.5 text-[11px] text-[#0E7490]">
                        已等待 {elapsedSec} 秒
                      </span>
                    )}
                    {elapsedSec >= 6 && (
                      <span className="text-[11px] text-[#155E75]">
                        内容较长，正在处理请稍候
                      </span>
                    )}
                  </span>
                  {(submitting || activeRunId) && (
                    <button
                      type="button"
                      onClick={() => {
                        cancelledByUserRef.current = true;
                        ingestAbortRef.current?.abort();
                        if (activeRunId) {
                          void api.cancelRun(activeRunId).catch(() => {});
                        }
                        setSubmitting(false);
                        setRunningId(null);
                        pushToast({ message: "已取消本次分析", tone: "info" });
                      }}
                      className="text-[11px] text-[#475569] underline hover:text-[#0F172A]"
                    >
                      取消
                    </button>
                  )}
                </div>
                <div className="h-[2px] w-full overflow-hidden bg-[#CFFAFE]">
                  <motion.div
                    className="h-full w-1/3 rounded-full bg-[#0E7490]/75"
                    animate={{ x: ["-100%", "320%"] }}
                    transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Unconfigured LLM Honest Guidance (Zero Mock) */}
          <AnimatePresence>
            {llmPromptVisible && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#78350F]"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                  <span>
                    {isInstanceAdmin
                      ? "当前站点尚未启用 AI 模型，请前往管理后台配置，或使用「快速新建」。"
                      : capabilities?.allow_user_byok
                        ? "尚未配置 AI 模型，可在设置中配置或使用「快速新建」。"
                        : "当前站点尚未启用 AI 服务，可使用「快速新建」创建任务。"}
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      openQuickCreateFromDraft();
                    }}
                    className="rounded-md bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] shadow-xs hover:bg-[#F4F7FA]"
                  >
                    快速新建
                  </button>
                  {isInstanceAdmin && onOpenAdmin ? (
                    <button
                      type="button"
                      onClick={onOpenAdmin}
                      className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75]"
                    >
                      前往管理后台
                    </button>
                  ) : capabilities?.allow_user_byok ? (
                    <button
                      type="button"
                      onClick={() => openSettings("llm")}
                      className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75]"
                    >
                      去设置配置
                    </button>
                  ) : null}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Minimal Footer */}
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

              {/* Zero-LLM Deterministic Quick Create Popover */}
              <Popover.Root open={quickOpen} onOpenChange={setQuickOpen}>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    title="手动新建任务"
                    onClick={() => openQuickCreateFromDraft()}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      llmDisabledUpfront
                        ? "border-[#0F172A] bg-[#0F172A] text-white hover:bg-[#1E293B]"
                        : "border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                    }`}
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    <span>快速新建</span>
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={8}
                    className="z-50 w-80 max-h-[80vh] overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_14px_34px_rgba(15,23,42,0.14)]"
                  >
                    <div className="mb-3 flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0F172A]">新建任务</span>
                      <button
                        type="button"
                        onClick={() => setQuickOpen(false)}
                        className="rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-col gap-2.5 text-xs">
                      {((scopeSuggestions?.task_suggestions?.length ?? 0) > 0 ||
                        aiTaskSuggestions.length > 0 ||
                        Boolean(capabilities?.llm_configured)) && (
                        <div className="flex flex-col gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-[#475569]">
                              推荐任务
                            </span>
                            {capabilities?.llm_configured && (
                              <button
                                type="button"
                                disabled={loadingAiTasks}
                                onClick={() => void handleGenerateAiTasks()}
                                className="rounded-md border border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3B5BDB] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] disabled:opacity-50"
                              >
                                {loadingAiTasks ? "生成中…" : "AI 推荐"}
                              </button>
                            )}
                          </div>
                          {((scopeSuggestions?.task_suggestions?.length ?? 0) > 0 ||
                            aiTaskSuggestions.length > 0) && (
                            <div className="flex flex-wrap gap-1.5">
                              {[
                                ...(scopeSuggestions?.task_suggestions ?? []),
                                ...aiTaskSuggestions,
                              ].map((sug) => (
                                <button
                                  key={sug.suggestion_id}
                                  type="button"
                                  title={sug.description}
                                  onClick={() => applyTaskSuggestion(sug)}
                                  className="inline-flex items-center gap-1 rounded-full border border-[#CBD5E1] bg-white px-2.5 py-0.5 text-[11px] text-[#334155] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] hover:text-[#3B5BDB]"
                                >
                                  {sug.source === "llm" && (
                                    <span className="rounded bg-[#EEF2FF] px-1 text-[10px] font-semibold text-[#3B5BDB]">
                                      AI
                                    </span>
                                  )}
                                  <span>{sug.title}</span>
                                  {sug.assignee_name && !targetScope.startsWith("personal/") && (
                                    <span className="text-[10px] text-[#64748B]">
                                      · {sug.assignee_name}
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <div>
                        <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                          <span>任务标题</span>
                          <span
                            className={`font-mono-num ${
                              visualWidth(qTitle) > MAX_TITLE_VISUAL_UNITS ? "font-semibold text-[#E11D48]" : ""
                            }`}
                          >
                            {visualWidth(qTitle)}/{MAX_TITLE_VISUAL_UNITS}
                          </span>
                        </div>
                        <input
                          ref={quickTitleRef}
                          type="text"
                          maxLength={30}
                          value={qTitle}
                          onChange={(e) => setQTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              !e.nativeEvent.isComposing &&
                              qTitle.trim() &&
                              visualWidth(qTitle.trim()) <= MAX_TITLE_VISUAL_UNITS
                            ) {
                              e.preventDefault();
                              void handleQuickCreate();
                            }
                          }}
                          placeholder="例如：调试会议室投影仪"
                          className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                          <span>执行步骤（每行 ≤{maxChecklistItemChars} 字）</span>
                          <span
                            className={`font-mono-num ${
                              qHasChecklistErr ? "font-semibold text-[#E11D48]" : ""
                            }`}
                          >
                            {qChecklistLines.length}/{maxChecklistItems} 项
                          </span>
                        </div>
                        <textarea
                          rows={2}
                          value={qChecklist}
                          onChange={(e) => setQChecklist(e.target.value)}
                          placeholder={`执行步骤（最多 ${maxChecklistItems} 行，选填）`}
                          className="cue-field w-full resize-none rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <CueSegmented
                          ariaLabel="时间模式"
                          size="sm"
                          value={qTimeMode}
                          onValueChange={(nextMode) => {
                            setQTimeMode(nextMode);
                            if (nextMode === "EXACT" && !qDueLocal) {
                              const d = new Date();
                              d.setDate(d.getDate() + 1);
                              const p = (n: number) => String(n).padStart(2, "0");
                              setQDueLocal(
                                `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`
                              );
                            }
                          }}
                          options={[
                            { value: "EXACT", label: "指定时间" },
                            { value: "FLEXIBLE", label: "本周弹性" },
                            { value: "TBD", label: "待定" },
                          ]}
                        />
                        {qTimeMode === "EXACT" && (
                          <div className="flex flex-col gap-1.5">
                            <div className="flex gap-1.5">
                              <input
                                type="datetime-local"
                                aria-label="开始时间"
                                value={qDueLocal}
                                onChange={(e) => setQDueLocal(e.target.value)}
                                className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                              />
                              <CueSelect
                                ariaLabel="预计时长"
                                size="sm"
                                value={String(qDuration)}
                                onValueChange={(v) => setQDuration(Number(v))}
                                options={[
                                  { value: "15", label: "15分钟" },
                                  { value: "30", label: "30分钟" },
                                  { value: "45", label: "45分钟" },
                                  { value: "60", label: "1小时" },
                                  { value: "90", label: "1.5小时" },
                                  { value: "120", label: "2小时" },
                                ]}
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748B]">
                              <span>快捷填充：</span>
                              {(scopeSuggestions?.assignee_free_slots ?? []).map((slot) => (
                                <button
                                  key={slot.start_at}
                                  type="button"
                                  onClick={() => setQDueLocal(toDatetimeLocalValue(slot.start_at))}
                                  className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                                >
                                  {slot.label}
                                </button>
                              ))}
                              <button
                                type="button"
                                onClick={() => {
                                  const d = new Date();
                                  const p = (n: number) => String(n).padStart(2, "0");
                                  setQDueLocal(
                                    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T18:00`
                                  );
                                }}
                                className="text-[#0E7490] hover:underline"
                              >
                                今天 18:00
                              </button>
                              <span className="text-[#CBD5E1]">·</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const d = new Date();
                                  d.setDate(d.getDate() + 1);
                                  const p = (n: number) => String(n).padStart(2, "0");
                                  setQDueLocal(
                                    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`
                                  );
                                }}
                                className="text-[#0E7490] hover:underline"
                              >
                                明天 10:00
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {scopeMembers.length > 0 ? (
                          <CueSelect
                            ariaLabel="负责人"
                            size="sm"
                            value={qAssignee}
                            onValueChange={setQAssignee}
                            options={scopeMembers.map((m) => ({
                              value: m.user_id,
                              label: m.display_name,
                              avatarText: m.display_name.slice(0, 1),
                            }))}
                          />
                        ) : (
                          <div className="flex items-center px-1 text-[11px] text-[#64748B]">指派给自己</div>
                        )}
                        <CueSelect
                          ariaLabel="排期弹性"
                          size="sm"
                          value={qRigidity}
                          onValueChange={(v) => setQRigidity(v as "NEGOTIABLE" | "HARD_LOCK")}
                          options={[
                            { value: "NEGOTIABLE", label: "可协商" },
                            { value: "HARD_LOCK", label: "已锁定" },
                          ]}
                        />
                      </div>
                      <input
                        type="text"
                        value={qDeliverable}
                        onChange={(e) => setQDeliverable(e.target.value)}
                        placeholder="交付物（选填）"
                        className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={!qTitle.trim()}
                        onClick={() => void handleQuickCreate()}
                        className="mt-1 rounded-lg bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
                      >
                        创建任务
                      </button>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>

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
