import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, CheckCircle2, MessageSquare, Sparkles, X } from "lucide-react";
import { formatIntlList, useT } from "../i18n";
import { useEndTimeDraft } from "../hooks/useEndTimeDraft";
import { api, formatFriendlyError } from "../lib/api";
import {
  buildDurationOptions,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  MAX_TASK_DURATION_MINUTES,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { getTaskLimits, normalizeChecklistLines } from "../lib/taskValidation";
import { visualWidth } from "../lib/textWidth";
import type {
  RippleImpact,
  ScopeMember,
  TaskCard,
  TaskNegotiationImpactSummary,
  TaskNegotiationProposedChanges,
  TaskNegotiationStance,
  NegotiationSuggestionItem,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";

interface TaskNegotiateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: TaskCard | null;
  members: ScopeMember[];
  llmConfigured: boolean;
  onSubmitted: () => void;
}

type BargainStance = Exclude<TaskNegotiationStance, "DIRECT_DECLINE">;

const STANCE_KEYS: readonly BargainStance[] = [
  "COUNTER_TERMS",
  "PROPOSE_CHANGES",
  "REQUEST_REASSIGN",
  "SUGGEST_CANCEL",
];

export function TaskNegotiateDialog({
  open,
  onOpenChange,
  task,
  members,
  llmConfigured,
  onSubmitted,
}: TaskNegotiateDialogProps) {
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const stanceOptions = STANCE_KEYS.map((value) => ({
    value,
    label: t(`inspector.dialog.stance.${value}`),
  }));

  const [rawMessage, setRawMessage] = useState("");
  const [parseSource, setParseSource] = useState<"llm" | "manual">("manual");
  const [hasParsedWithAi, setHasParsedWithAi] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [presets, setPresets] = useState<NegotiationSuggestionItem[]>([]);
  const [aiPresets, setAiPresets] = useState<NegotiationSuggestionItem[]>([]);
  const [loadingAiPresets, setLoadingAiPresets] = useState(false);
  const [activeSuggestionId, setActiveSuggestionId] = useState<string | null>(null);

  const [stance, setStance] = useState<BargainStance>("COUNTER_TERMS");
  const [summaryForRecipient, setSummaryForRecipient] = useState("");
  const [dueLocal, setDueLocal] = useState("");
  const [durationMin, setDurationMin] = useState<string>("");
  const parsedNegDur = Math.max(
    1,
    Math.min(MAX_TASK_DURATION_MINUTES, Math.round(Number(durationMin) || task?.duration_minutes || 60))
  );
  const negEndDraft = useEndTimeDraft({
    dueLocal,
    durationMin: parsedNegDur,
    active: open && Boolean(dueLocal),
    onDurationChange: (m) => setDurationMin(String(m)),
    rangeErrorText: t("workspace.composer.endTimeRangeErr"),
    resetKey: `${task?.task_id ?? ""}:${open ? "open" : "closed"}`,
  });
  const negDueIso = fromDatetimeLocalValue(dueLocal);
  const negIsOvernight = Boolean(negDueIso) && taskCrossesLocalMidnight(negDueIso, parsedNegDur);
  const negEndObj = negEndDraft.derived ? new Date(negEndDraft.derived) : null;
  const negEndClock =
    negEndObj && !Number.isNaN(negEndObj.getTime())
      ? formatMinutesHHMM(negEndObj.getHours() * 60 + negEndObj.getMinutes())
      : "";
  const [deliverable, setDeliverable] = useState("");
  const [checklistText, setChecklistText] = useState("");
  const [suggestedAssigneeId, setSuggestedAssigneeId] = useState("");
  const [impact, setImpact] = useState<TaskNegotiationImpactSummary | null>(null);

  useEffect(() => {
    if (!open || !task) return;
    setRawMessage("");
    setParseSource("manual");
    setHasParsedWithAi(false);
    setPreviewReady(!llmConfigured);
    setParseNotice(llmConfigured ? null : t("inspector.dialog.manualNotice"));
    setStance("COUNTER_TERMS");
    setSummaryForRecipient("");
    setDueLocal(toDatetimeLocalValue(task.due_at));
    setDurationMin(String(task.duration_minutes));
    setDeliverable(task.deliverable || "");
    setChecklistText(task.checklist.join("\n"));
    setSuggestedAssigneeId("");
    setImpact(null);
    setPresets([]);
    setAiPresets([]);
    setLoadingAiPresets(false);
    setActiveSuggestionId(null);

    let cancelled = false;
    Promise.resolve(api.getTaskNegotiationSuggestions?.(task.task_id))
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res?.negotiation_presets)) {
          setPresets(res.negotiation_presets);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, task, llmConfigured, t]);

  const applySuggestion = (sug: NegotiationSuggestionItem) => {
    setActiveSuggestionId(sug.suggestion_id);
    setRawMessage(sug.raw_message);
    setParseSource(sug.source === "llm" ? "llm" : "manual");
    setStance(sug.stance);
    setSummaryForRecipient(sug.summary_for_recipient);
    const ch = sug.proposed_changes || {};
    setDueLocal(ch.due_at ? toDatetimeLocalValue(ch.due_at) : toDatetimeLocalValue(task?.due_at ?? null));
    if (typeof ch.duration_minutes === "number") {
      setDurationMin(String(ch.duration_minutes));
    } else if (task) {
      setDurationMin(String(task.duration_minutes));
    }
    setDeliverable(ch.deliverable ?? task?.deliverable ?? "");
    setChecklistText(ch.checklist ? ch.checklist.join("\n") : (task?.checklist ?? []).join("\n"));
    setSuggestedAssigneeId(ch.suggested_assignee_id ?? "");
    setImpact(sug.impact_summary ?? null);
    setPreviewReady(true);
    setParseNotice(t("inspector.dialog.appliedPreset", { label: sug.label }));
  };

  const handleGenerateAiSuggestions = async () => {
    if (!task) return;
    setLoadingAiPresets(true);
    try {
      const res = await api.generateAINegotiationSuggestions(task.task_id);
      if (Array.isArray(res?.items) && res.items.length > 0) {
        setAiPresets(res.items);
      }
    } catch {
      setParseNotice(t("inspector.dialog.aiGenFailed"));
    } finally {
      setLoadingAiPresets(false);
    }
  };

  // Live deterministic ripple re-check whenever user tweets due time / duration inside preview
  useEffect(() => {
    if (!open || !task || !previewReady || !dueLocal) return;
    const iso = fromDatetimeLocalValue(dueLocal);
    if (!iso) return;
    const parsedDur = Number(durationMin) || task.duration_minutes;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .ripplePreview(task.task_id, iso, parsedDur)
        .then((r: RippleImpact) => {
          if (cancelled) return;
          setImpact({
            has_hard_conflict: r.has_hard_conflict,
            has_negotiable_conflict: r.has_negotiable_conflict,
            causes_cascade: r.causes_cascade,
            downstream_shift_count: r.downstream_impacts.filter((d) => d.requires_shift).length,
            downstream_titles: r.downstream_impacts
              .filter((d) => d.requires_shift)
              .map((d) => d.title)
              .slice(0, 5),
          });
        })
        .catch(() => {});
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, task, previewReady, dueLocal, durationMin]);

  if (!task) return null;

  const handleParseWithAI = async () => {
    const cleanRaw = rawMessage.trim();
    if (!cleanRaw) {
      pushToast({ message: t("inspector.dialog.errEmpty"), tone: "warn" });
      return;
    }
    if (cleanRaw.length > 800) {
      pushToast({ message: t("inspector.dialog.errRawLen"), tone: "warn" });
      return;
    }
    setParsing(true);
    setParseNotice(null);
    try {
      const res = await api.parseTaskNegotiation(task.task_id, cleanRaw);
      setParseSource(res.parse_source);
      setHasParsedWithAi(true);
      setStance(res.stance);
      setSummaryForRecipient(res.summary_for_recipient);
      const ch = res.proposed_changes;
      if (ch.due_at) setDueLocal(toDatetimeLocalValue(ch.due_at));
      if (ch.duration_minutes !== undefined) setDurationMin(String(ch.duration_minutes));
      if (ch.deliverable !== undefined) setDeliverable(ch.deliverable);
      if (ch.checklist !== undefined) setChecklistText(ch.checklist.join("\n"));
      if (ch.suggested_assignee_id !== undefined) setSuggestedAssigneeId(ch.suggested_assignee_id);
      setImpact(res.impact_summary);
      setPreviewReady(true);
    } catch (err) {
      const msg = formatFriendlyError(err, t("inspector.dialog.parseUnavailable"));
      setParseNotice(t("inspector.dialog.parseFailedFallback", { msg }));
      setParseSource("manual");
      if (!summaryForRecipient.trim()) {
        setSummaryForRecipient(cleanRaw.slice(0, 160));
      }
      setPreviewReady(true);
    } finally {
      setParsing(false);
    }
  };

  const handleSubmit = async () => {
    const cleanRaw = rawMessage.trim();
    const cleanSummary = summaryForRecipient.trim() || cleanRaw.slice(0, 160);
    if (!cleanRaw && !cleanSummary) {
      pushToast({ message: t("inspector.dialog.errSummaryOrRaw"), tone: "warn" });
      return;
    }
    if (cleanRaw.length > 800) {
      pushToast({ message: t("inspector.dialog.errRawLen"), tone: "warn" });
      return;
    }
    if (cleanSummary.length > 240) {
      pushToast({ message: t("inspector.dialog.errSummaryLen"), tone: "warn" });
      return;
    }

    const changes: TaskNegotiationProposedChanges = {};
    if (stance !== "SUGGEST_CANCEL") {
      const dueIso = dueLocal ? fromDatetimeLocalValue(dueLocal) : null;
      if (dueIso && dueLocal !== toDatetimeLocalValue(task.due_at)) {
        changes.due_at = dueIso;
        changes.time_mode = "EXACT";
      }
      const parsedDur = Number(durationMin);
      if (durationMin && !Number.isNaN(parsedDur) && parsedDur !== task.duration_minutes) {
        changes.duration_minutes = Math.max(1, Math.min(MAX_TASK_DURATION_MINUTES, Math.round(parsedDur)));
      }
      if (negEndDraft.error) {
        pushToast({ message: negEndDraft.error, tone: "warn" });
        return;
      }
      const limits = getTaskLimits();
      const cleanDeliv = deliverable.trim();
      if (cleanDeliv.length > limits.maxDeliverableChars) {
        pushToast({
          message: t("common.validate.deliverableTooLong", { maxChars: limits.maxDeliverableChars }),
          tone: "warn",
        });
        return;
      }
      if (cleanDeliv && cleanDeliv !== (task.deliverable || "")) {
        changes.deliverable = cleanDeliv;
      }
      const rawChecklistLines = normalizeChecklistLines(checklistText);
      if (rawChecklistLines.length > limits.maxChecklistItems) {
        pushToast({
          message: t("common.validate.checklistMaxItems", { maxItems: limits.maxChecklistItems }),
          tone: "warn",
        });
        return;
      }
      if (rawChecklistLines.some((line) => visualWidth(line) > limits.maxChecklistItemVisualUnits)) {
        pushToast({
          message: t("common.validate.checklistItemTooLong", {
            maxChars: limits.maxChecklistItemChars,
            maxUnits: limits.maxChecklistItemVisualUnits,
          }),
          tone: "warn",
        });
        return;
      }
      const cleanChecklist = rawChecklistLines;
      if (
        cleanChecklist.length > 0 &&
        JSON.stringify(cleanChecklist) !== JSON.stringify(task.checklist)
      ) {
        changes.checklist = cleanChecklist;
      }
      if (suggestedAssigneeId) {
        changes.suggested_assignee_id = suggestedAssigneeId;
      }
    }

    setSubmitting(true);
    try {
      await api.submitTaskNegotiation(task.task_id, {
        raw_message: cleanRaw,
        stance,
        summary_for_recipient: cleanSummary,
        proposed_changes: changes,
        parse_source: parseSource,
      });
      pushToast({ message: t("inspector.dialog.sent"), tone: "success" });
      onSubmitted();
      onOpenChange(false);
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("inspector.dialog.sendFailed")),
        tone: "warn",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/35 backdrop-blur-[1.5px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[94vw] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl outline-none">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[#0E7490]" />
              <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
                {t("inspector.dialog.title", { title: task.title })}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={t("inspector.dialog.closeAria")}
                className="rounded-lg p-1 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
            {(presets.length > 0 || aiPresets.length > 0 || llmConfigured) && (
              <div className="flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#334155]">
                    {t("inspector.dialog.presetsHeading")}
                  </span>
                  {llmConfigured && (
                    <button
                      type="button"
                      disabled={loadingAiPresets}
                      onClick={() => void handleGenerateAiSuggestions()}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3B5BDB] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] disabled:opacity-50"
                    >
                      {loadingAiPresets
                        ? t("inspector.dialog.aiSuggesting")
                        : t("inspector.dialog.aiSuggest")}
                    </button>
                  )}
                </div>
                {(presets.length > 0 || aiPresets.length > 0) && (
                  <div className="flex flex-wrap gap-1.5">
                    {[...presets, ...aiPresets].map((sug) => {
                      const active = activeSuggestionId === sug.suggestion_id;
                      return (
                        <button
                          key={sug.suggestion_id}
                          type="button"
                          title={sug.description}
                          onClick={() => applySuggestion(sug)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                            active
                              ? "border-[#3B5BDB] bg-[#EEF2FF] font-medium text-[#3B5BDB]"
                              : "border-[#CBD5E1] bg-white text-[#334155] hover:border-[#94A3B8] hover:bg-[#F1F5F9]"
                          }`}
                        >
                          {sug.source === "llm" && (
                            <span className="rounded bg-[#EEF2FF] px-1 text-[10px] font-semibold text-[#3B5BDB]">
                              AI
                            </span>
                          )}
                          <span>{sug.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-[#0F172A]">
                {t("inspector.dialog.reasonLabel")}
              </label>
              <textarea
                rows={3}
                value={rawMessage}
                onChange={(e) => setRawMessage(e.target.value)}
                placeholder={t("inspector.dialog.reasonPlaceholder")}
                className="cue-field w-full rounded-xl px-3 py-2 text-xs"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {llmConfigured && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!previewReady) {
                        setParseSource("manual");
                        if (!summaryForRecipient.trim() && rawMessage.trim()) {
                          setSummaryForRecipient(rawMessage.trim().slice(0, 160));
                        }
                        setPreviewReady(true);
                      } else {
                        setPreviewReady(false);
                      }
                    }}
                    className="text-[11px] font-medium text-[#64748B] underline hover:text-[#0F172A]"
                  >
                    {previewReady
                      ? t("inspector.dialog.hideDetails")
                      : t("inspector.dialog.showDetails")}
                  </button>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {llmConfigured && (
                    <button
                      type="button"
                      disabled={parsing || !rawMessage.trim()}
                      onClick={() => void handleParseWithAI()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0E7490] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {parsing
                        ? t("inspector.dialog.parsing")
                        : hasParsedWithAi
                          ? t("inspector.dialog.reparse")
                          : t("inspector.dialog.parseWithAi")}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {parseNotice && (
              <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E]">
                {parseNotice}
              </div>
            )}

            {previewReady && (
              <div className="flex flex-col gap-3 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A]">
                    {t("inspector.dialog.previewTitle")}
                  </span>
                  <CueSelect
                    ariaLabel={t("inspector.dialog.stanceAria")}
                    size="sm"
                    value={stance}
                    onValueChange={(v) => setStance(v as BargainStance)}
                    options={stanceOptions}
                  />
                </div>

                {stance !== "SUGGEST_CANCEL" &&
                  ((impact?.has_hard_conflict || impact?.causes_cascade) ? (
                    <div className="flex items-start gap-2 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-[11px] text-[#991B1B]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div>
                        <div className="font-medium">{t("inspector.dialog.impactHeading")}</div>
                        {impact.has_hard_conflict && <div>{t("inspector.dialog.impactHard")}</div>}
                        {impact.causes_cascade && (
                          <div>
                            {tPlural(
                              "inspector.dialog.impactCascade",
                              impact.downstream_shift_count || impact.downstream_titles?.length || 1,
                              {
                                targets:
                                  impact.downstream_titles && impact.downstream_titles.length > 0
                                    ? ` (${formatIntlList(impact.downstream_titles)})`
                                    : "",
                              }
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : impact && dueLocal ? (
                    <div className="flex items-center gap-1.5 rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-1.5 text-[11px] text-[#047857]">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{t("inspector.dialog.impactOk")}</span>
                    </div>
                  ) : null)}

                <div className="flex flex-col gap-1">
                  <span className="text-[11px] text-[#64748B]">
                    {t("inspector.dialog.summaryLabel")}
                  </span>
                  <input
                    type="text"
                    maxLength={240}
                    value={summaryForRecipient}
                    onChange={(e) => setSummaryForRecipient(e.target.value)}
                    placeholder={t("inspector.dialog.summaryPlaceholder")}
                    className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>

                {stance === "REQUEST_REASSIGN" && (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-[#0F172A]">
                      {t("inspector.dialog.assigneeLabel")}
                    </span>
                    <CueSelect
                      ariaLabel={t("inspector.dialog.assigneeLabel")}
                      value={suggestedAssigneeId}
                      onValueChange={setSuggestedAssigneeId}
                      options={[
                        { value: "", label: t("inspector.dialog.keepAssignee") },
                        { value: "UNASSIGNED", label: t("inspector.neg.unassigned") },
                        ...members.map((m) => ({
                          value: m.user_id,
                          label: m.display_name,
                          avatarText: m.display_name.slice(0, 1),
                        })),
                      ]}
                    />
                  </div>
                )}

                {stance !== "SUGGEST_CANCEL" && (
                  <>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[#64748B]">
                          {t("inspector.dialog.timeLabel")}
                        </span>
                        <input
                          type="datetime-local"
                          value={dueLocal}
                          onChange={(e) => {
                            negEndDraft.reset();
                            setDueLocal(e.target.value);
                          }}
                          className="cue-field font-mono-num rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[#64748B]">
                          {t("inspector.dialog.durationLabel")}
                        </span>
                        <div className="flex gap-1.5">
                          <input
                            type="number"
                            min={1}
                            max={MAX_TASK_DURATION_MINUTES}
                            step={15}
                            value={durationMin}
                            onChange={(e) => {
                              negEndDraft.reset();
                              setDurationMin(e.target.value);
                            }}
                            className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                          />
                          <CueSelect
                            ariaLabel={t("workspace.composer.durationAria")}
                            size="sm"
                            value={String(parsedNegDur)}
                            onValueChange={(v) => {
                              negEndDraft.reset();
                              setDurationMin(v);
                            }}
                            options={buildDurationOptions(parsedNegDur)}
                          />
                        </div>
                      </label>
                    </div>
                    {dueLocal && (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="cue-field flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5">
                          <span className="shrink-0 text-[11px] text-[#64748B]">
                            {t("workspace.composer.endTimeLabel")}
                          </span>
                          <input
                            type="datetime-local"
                            aria-label={t("workspace.composer.endTimeAria")}
                            value={negEndDraft.value}
                            onChange={(e) => negEndDraft.onChange(e.target.value)}
                            className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
                          />
                        </div>
                        {negIsOvernight && negEndClock && (
                          <span className="rounded-md border border-[#A5F3FC] bg-[#ECFEFF] px-2 py-1 text-[11px] font-medium text-[#0E7490]">
                            {t("workspace.composer.overnightBadge", { time: negEndClock })}
                          </span>
                        )}
                      </div>
                    )}
                    {negEndDraft.error && (
                      <p className="text-[11px] text-[#BE123C]">{negEndDraft.error}</p>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-[#64748B]">
                          {t("inspector.dialog.deliverableLabel")}
                        </span>
                        <input
                          type="text"
                          maxLength={500}
                          value={deliverable}
                          onChange={(e) => setDeliverable(e.target.value)}
                          placeholder={t("inspector.dialog.deliverablePlaceholder")}
                          className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </label>
                      {stance !== "REQUEST_REASSIGN" && (
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-[#64748B]">
                            {t("inspector.dialog.assigneeOptional")}
                          </span>
                          <CueSelect
                            ariaLabel={t("inspector.dialog.assigneeLabel")}
                            value={suggestedAssigneeId}
                            onValueChange={setSuggestedAssigneeId}
                            options={[
                              { value: "", label: t("inspector.dialog.keepAssignee") },
                              { value: "UNASSIGNED", label: t("inspector.neg.unassigned") },
                              ...members.map((m) => ({
                                value: m.user_id,
                                label: m.display_name,
                                avatarText: m.display_name.slice(0, 1),
                              })),
                            ]}
                          />
                        </div>
                      )}
                    </div>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[#64748B]">
                        {t("inspector.dialog.stepsLabel")}
                      </span>
                      <textarea
                        rows={2}
                        value={checklistText}
                        onChange={(e) => setChecklistText(e.target.value)}
                        placeholder={t("inspector.dialog.stepsPlaceholder")}
                        className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[#E2E8F0] px-5 py-3">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9]"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={submitting || (!rawMessage.trim() && !summaryForRecipient.trim())}
              onClick={() => void handleSubmit()}
              className="rounded-lg bg-[#0F172A] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
            >
              {submitting ? t("inspector.dialog.sending") : t("inspector.dialog.send")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
