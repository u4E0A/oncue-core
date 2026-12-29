import { type RefObject } from "react";
import * as Popover from "@radix-ui/react-popover";
import { PlusCircle, X } from "lucide-react";
import { useT } from "../../i18n";
import { useEndTimeDraft } from "../../hooks/useEndTimeDraft";
import {
  buildDurationOptions,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  getTodayAtHourLocal,
  getTomorrowAtHourLocal,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../../lib/dateUtils";
import { normalizeChecklistLines } from "../../lib/taskValidation";
import { visualWidth } from "../../lib/textWidth";
import type {
  ScopeMember,
  ScopeSuggestionsResponse,
  TaskAssignSuggestionItem,
} from "../../lib/types";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";

interface QuickCreatePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFromDraft: () => void;
  llmDisabledUpfront: boolean;
  llmConfigured: boolean;
  quickTitleRef: RefObject<HTMLInputElement | null>;
  targetScope: string;
  scopeMembers: ScopeMember[];
  scopeSuggestions: ScopeSuggestionsResponse | null;
  aiTaskSuggestions: TaskAssignSuggestionItem[];
  loadingAiTasks: boolean;
  onGenerateAiTasks: () => Promise<void>;
  onApplySuggestion: (item: TaskAssignSuggestionItem) => void;
  qTitle: string;
  setQTitle: (v: string) => void;
  qChecklist: string;
  setQChecklist: (v: string) => void;
  maxTitleUnits: number;
  maxChecklistItems: number;
  maxChecklistItemChars: number;
  maxChecklistItemVisualUnits: number;
  qTimeMode: "EXACT" | "FLEXIBLE" | "TBD";
  setQTimeMode: (m: "EXACT" | "FLEXIBLE" | "TBD") => void;
  qDueLocal: string;
  setQDueLocal: (v: string) => void;
  qFlexEndLocal: string;
  setQFlexEndLocal: (v: string) => void;
  qDuration: number;
  setQDuration: (n: number) => void;
  qAssignee: string;
  setQAssignee: (uid: string) => void;
  qRigidity: "NEGOTIABLE" | "HARD_LOCK";
  setQRigidity: (r: "NEGOTIABLE" | "HARD_LOCK") => void;
  qDeliverable: string;
  setQDeliverable: (v: string) => void;
  onSubmit: () => Promise<void>;
}

export function QuickCreatePopover({
  open,
  onOpenChange,
  onOpenFromDraft,
  llmDisabledUpfront,
  llmConfigured,
  quickTitleRef,
  targetScope,
  scopeMembers,
  scopeSuggestions,
  aiTaskSuggestions,
  loadingAiTasks,
  onGenerateAiTasks,
  onApplySuggestion,
  qTitle,
  setQTitle,
  qChecklist,
  setQChecklist,
  maxTitleUnits,
  maxChecklistItems,
  maxChecklistItemChars,
  maxChecklistItemVisualUnits,
  qTimeMode,
  setQTimeMode,
  qDueLocal,
  setQDueLocal,
  qFlexEndLocal,
  setQFlexEndLocal,
  qDuration,
  setQDuration,
  qAssignee,
  setQAssignee,
  qRigidity,
  setQRigidity,
  qDeliverable,
  setQDeliverable,
  onSubmit,
}: QuickCreatePopoverProps) {
  const { t } = useT();
  const endDraft = useEndTimeDraft({
    dueLocal: qDueLocal,
    durationMin: qDuration,
    active: qTimeMode === "EXACT",
    onDurationChange: setQDuration,
    rangeErrorText: t("workspace.composer.endTimeRangeErr"),
    resetKey: open ? "open" : "closed",
  });
  const qEndLocal = endDraft.derived;
  const qDueIso = fromDatetimeLocalValue(qDueLocal);
  const qIsOvernight = qTimeMode === "EXACT" && taskCrossesLocalMidnight(qDueIso, qDuration);
  const qEndDate = qEndLocal ? new Date(qEndLocal) : null;
  const qEndClock =
    qEndDate && !Number.isNaN(qEndDate.getTime())
      ? formatMinutesHHMM(qEndDate.getHours() * 60 + qEndDate.getMinutes())
      : "";
  const qChecklistLines = normalizeChecklistLines(qChecklist);
  const qHasChecklistErr =
    qChecklistLines.length > maxChecklistItems ||
    qChecklistLines.some((l) => visualWidth(l) > maxChecklistItemVisualUnits);

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={t("workspace.composer.quickAddTitle")}
          onClick={onOpenFromDraft}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
            llmDisabledUpfront
              ? "border-[#0F172A] bg-[#0F172A] text-white hover:bg-[#1E293B]"
              : "border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
          }`}
        >
          <PlusCircle className="h-3.5 w-3.5" />
          <span>{t("workspace.composer.quickAdd")}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 max-h-[80vh] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_14px_34px_rgba(15,23,42,0.14)]"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#0F172A]">{t("workspace.composer.newTaskHeading")}</span>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-col gap-2.5 text-xs">
            {((scopeSuggestions?.task_suggestions?.length ?? 0) > 0 ||
              aiTaskSuggestions.length > 0 ||
              llmConfigured) && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#475569]">{t("workspace.composer.suggestedTasks")}</span>
                  {llmConfigured && (
                    <button
                      type="button"
                      disabled={loadingAiTasks}
                      onClick={() => void onGenerateAiTasks()}
                      className="rounded-md border border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3B5BDB] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] disabled:opacity-50"
                    >
                      {loadingAiTasks ? t("workspace.composer.aiSuggesting") : t("workspace.composer.aiSuggest")}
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
                        onClick={() => {
                          endDraft.reset();
                          onApplySuggestion(sug);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-[#CBD5E1] bg-white px-2.5 py-0.5 text-[11px] text-[#334155] transition-colors hover:border-[#3B5BDB] hover:bg-[#EEF2FF] hover:text-[#3B5BDB]"
                      >
                        {sug.source === "llm" && (
                          <span className="rounded bg-[#EEF2FF] px-1 text-[10px] font-semibold text-[#3B5BDB]">
                            AI
                          </span>
                        )}
                        <span>{sug.title}</span>
                        {sug.assignee_name && !targetScope.startsWith("personal/") && (
                          <span className="text-[10px] text-[#64748B]">· {sug.assignee_name}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                <span>{t("workspace.composer.titleLabel")}</span>
                <span
                  className={`font-mono-num ${
                    visualWidth(qTitle) > maxTitleUnits ? "font-semibold text-[#E11D48]" : ""
                  }`}
                >
                  {visualWidth(qTitle)}/{maxTitleUnits}
                </span>
              </div>
              <input
                ref={quickTitleRef}
                type="text"
                maxLength={maxTitleUnits}
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    qTitle.trim() &&
                    visualWidth(qTitle.trim()) <= maxTitleUnits &&
                    !endDraft.error
                  ) {
                    e.preventDefault();
                    void onSubmit();
                  }
                }}
                placeholder={t("workspace.composer.titlePlaceholder")}
                className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-[#64748B]">
                <span>{t("workspace.composer.stepsLabel", { max: maxChecklistItemChars })}</span>
                <span
                  className={`font-mono-num ${
                    qHasChecklistErr ? "font-semibold text-[#E11D48]" : ""
                  }`}
                >
                  {t("workspace.composer.stepsCount", {
                    count: qChecklistLines.length,
                    max: maxChecklistItems,
                  })}
                </span>
              </div>
              <textarea
                rows={2}
                value={qChecklist}
                onChange={(e) => setQChecklist(e.target.value)}
                placeholder={t("workspace.composer.stepsPlaceholder", { max: maxChecklistItems })}
                className="cue-field w-full resize-none rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div className="flex flex-col gap-2">
              <CueSegmented
                ariaLabel={t("workspace.composer.timeModeAria")}
                size="sm"
                value={qTimeMode}
                onValueChange={(nextMode) => {
                  setQTimeMode(nextMode);
                  endDraft.reset();
                  if (nextMode === "EXACT" && !qDueLocal) {
                    setQDueLocal(getTomorrowAtHourLocal(10, 0));
                  }
                }}
                options={[
                  { value: "EXACT", label: t("common.timeMode.EXACT") },
                  { value: "FLEXIBLE", label: t("common.day.flexibleShort") },
                  { value: "TBD", label: t("common.timeMode.TBD") },
                ]}
              />
              {qTimeMode === "FLEXIBLE" && (
                <div className="flex items-center gap-1.5">
                  <div className="cue-field flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2.5 py-1.5">
                    <span className="shrink-0 text-[11px] text-[#64748B]">
                      {t("workspace.composer.endTimeLabel")}
                    </span>
                    <input
                      type="datetime-local"
                      aria-label={t("workspace.composer.endTimeAria")}
                      value={qFlexEndLocal}
                      onChange={(e) => setQFlexEndLocal(e.target.value)}
                      className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
                    />
                  </div>
                  {qFlexEndLocal && (
                    <button
                      type="button"
                      onClick={() => setQFlexEndLocal("")}
                      className="rounded px-1.5 py-1 text-[11px] text-[#64748B] hover:bg-[#F1F5F9]"
                    >
                      {t("common.action.clear")}
                    </button>
                  )}
                </div>
              )}
              {qTimeMode === "EXACT" && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-1.5">
                    <input
                      type="datetime-local"
                      aria-label={t("workspace.composer.startTimeAria")}
                      value={qDueLocal}
                      onChange={(e) => {
                        endDraft.reset();
                        setQDueLocal(e.target.value);
                      }}
                      className="cue-field font-mono-num min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    <CueSelect
                      ariaLabel={t("workspace.composer.durationAria")}
                      size="sm"
                      value={String(qDuration)}
                      onValueChange={(v) => {
                        endDraft.reset();
                        setQDuration(Number(v));
                      }}
                      options={buildDurationOptions(qDuration)}
                    />
                  </div>
                  {qDueLocal && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="cue-field flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2.5 py-1.5">
                        <span className="shrink-0 text-[11px] text-[#64748B]">
                          {t("workspace.composer.endTimeLabel")}
                        </span>
                        <input
                          type="datetime-local"
                          aria-label={t("workspace.composer.endTimeAria")}
                          value={endDraft.value}
                          onChange={(e) => endDraft.onChange(e.target.value)}
                          className="font-mono-num min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] outline-none"
                        />
                      </div>
                      {qIsOvernight && qEndClock && (
                        <span className="rounded-md border border-[#A5F3FC] bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                          {t("workspace.composer.overnightBadge", { time: qEndClock })}
                        </span>
                      )}
                    </div>
                  )}
                  {endDraft.error && (
                    <p className="text-[10px] text-[#BE123C]">{endDraft.error}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748B]">
                    <span>{t("workspace.composer.quickSlots")}</span>
                    {(scopeSuggestions?.assignee_free_slots ?? []).map((slot) => (
                      <button
                        key={slot.start_at}
                        type="button"
                        onClick={() => {
                          endDraft.reset();
                          setQDueLocal(toDatetimeLocalValue(slot.start_at));
                        }}
                        className="rounded border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                      >
                        {slot.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        endDraft.reset();
                        setQDueLocal(getTodayAtHourLocal(18, 0));
                      }}
                      className="text-[#0E7490] hover:underline"
                    >
                      {t("workspace.task.today18")}
                    </button>
                    <span className="text-[#CBD5E1]">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        endDraft.reset();
                        setQDueLocal(getTomorrowAtHourLocal(10, 0));
                      }}
                      className="text-[#0E7490] hover:underline"
                    >
                      {t("workspace.task.tomorrow10")}
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {scopeMembers.length > 0 ? (
                <CueSelect
                  ariaLabel={t("workspace.composer.assigneeAria")}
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
                <div className="flex items-center px-1 text-[11px] text-[#64748B]">{t("workspace.composer.assignToSelf")}</div>
              )}
              <CueSelect
                ariaLabel={t("workspace.composer.rigidityAria")}
                size="sm"
                value={qRigidity}
                onValueChange={(v) => setQRigidity(v as "NEGOTIABLE" | "HARD_LOCK")}
                options={[
                  { value: "NEGOTIABLE", label: t("common.rigidity.NEGOTIABLE") },
                  { value: "HARD_LOCK", label: t("common.rigidity.HARD_LOCK") },
                ]}
              />
            </div>
            <input
              type="text"
              value={qDeliverable}
              onChange={(e) => setQDeliverable(e.target.value)}
              placeholder={t("workspace.composer.deliverablePlaceholder")}
              className="cue-field w-full rounded-lg px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={!qTitle.trim() || Boolean(endDraft.error)}
              onClick={() => void onSubmit()}
              className="mt-1 rounded-lg bg-[#0F172A] py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
            >
              {t("workspace.composer.createTaskBtn")}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
