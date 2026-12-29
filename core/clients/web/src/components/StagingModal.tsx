import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useT } from "../i18n";
import {
  buildDurationOptions,
  computeDurationFromLocalRange,
  computeEndDatetimeLocal,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../lib/textWidth";
import { validateTaskFields } from "../lib/taskValidation";
import type { DraftProposal, RunRecord, ScopeMember } from "../lib/types";
import { useAsyncRunner } from "../hooks/useAsyncRunner";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";
import { FactCandidateList } from "./drafts/FactCandidateList";

interface StagingModalProps {
  run: RunRecord;
  membersMap?: Record<string, ScopeMember>;
  onCommit: (payload: {
    approved_tasks: DraftProposal[];
    approved_facts: Array<{ label: string; definition: string; value: string }>;
  }) => Promise<void>;
  onCancel: () => Promise<void>;
}

export function StagingModal({ run, membersMap = {}, onCommit, onCancel }: StagingModalProps) {
  const { t } = useT();
  const [draftItems, setDraftItems] = useState<DraftProposal[]>(
    () => run.interrupt_payload?.drafts || []
  );
  const facts = run.interrupt_payload?.fact_candidates || [];
  const obsolete = run.interrupt_payload?.obsolete_notes || [];

  const [selectedDraftIds, setSelectedDraftIds] = useState<Set<string>>(
    () => new Set((run.interrupt_payload?.drafts || []).map((d) => d.draft_id))
  );
  const [selectedFactIdx, setSelectedFactIdx] = useState<Set<number>>(
    () => new Set(facts.map((_, i) => i))
  );
  const [expandedExcerpts, setExpandedExcerpts] = useState<Set<string>>(() => new Set());
  const [endDrafts, setEndDrafts] = useState<Record<string, { value: string; error: string | null }>>({});
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const { busy: submitting, run: runCommit } = useAsyncRunner(t("workspace.staging.commitFailed"));

  const memberOptions = [
    { value: "UNASSIGNED", label: t("common.role.unassigned") },
    ...Object.values(membersMap).map((m) => ({
      value: m.user_id,
      label: m.display_name,
      avatarText: m.display_name.slice(0, 1),
    })),
  ];

  const updateDraftItem = (draftId: string, patch: Partial<DraftProposal>) => {
    setDraftItems((prev) => prev.map((d) => (d.draft_id === draftId ? { ...d, ...patch } : d)));
  };

  const toggleDraft = (id: string) => {
    setSelectedDraftIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleFact = (idx: number) => {
    setSelectedFactIdx((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const toggleExcerpt = (id: string) => {
    setExpandedExcerpts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedDrafts = draftItems.filter((d) => selectedDraftIds.has(d.draft_id));
  const hasInvalidTitle = selectedDrafts.some(
    (d) =>
      validateTaskFields({ title: d.title, checklist: d.checklist }) !== null ||
      (d.time_mode === "EXACT" && Boolean(endDrafts[d.draft_id]?.error))
  );
  const nothingSelected = selectedDraftIds.size === 0 && selectedFactIdx.size === 0;
  const allDraftsSelected = draftItems.length > 0 && selectedDraftIds.size === draftItems.length;
  const allFactsSelected = facts.length > 0 && selectedFactIdx.size === facts.length;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) setConfirmDiscard(true);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[#0F172A]/35 backdrop-blur-[2px]" />
        <Dialog.Content
          onPointerDownOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            setConfirmDiscard(true);
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[92vw] max-w-[620px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-[0_20px_50px_rgba(15,23,42,0.18)] outline-none"
        >
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
            <div>
              <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
                {t("workspace.staging.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-[#64748B]">
                {t("workspace.staging.desc")}
              </Dialog.Description>
            </div>
            <button
              type="button"
              aria-label={t("workspace.staging.closeAria")}
              onClick={() => setConfirmDiscard(true)}
              className="rounded p-1 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-[#64748B]">
                  {t("workspace.staging.tasksHeading", { count: draftItems.length })}
                </span>
                {draftItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (allDraftsSelected) {
                        setSelectedDraftIds(new Set());
                      } else {
                        setSelectedDraftIds(new Set(draftItems.map((d) => d.draft_id)));
                      }
                    }}
                    className="text-[11px] font-medium text-[#0E7490] hover:underline"
                  >
                    {allDraftsSelected
                      ? t("workspace.draft.deselectAll")
                      : t("workspace.draft.selectAll")}
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-2">
                {draftItems.map((d) => {
                  const checked = selectedDraftIds.has(d.draft_id);
                  const titleUnits = visualWidth(d.title.trim());
                  const titleOver = !d.title.trim() || titleUnits > MAX_TITLE_VISUAL_UNITS;
                  const excerptExpanded = expandedExcerpts.has(d.draft_id);
                  return (
                    <div
                      key={d.draft_id}
                      className={`rounded-lg border p-2.5 transition-colors ${
                        checked
                          ? "border-[#CBD5E1] bg-white"
                          : "border-transparent bg-[#F4F7FA] opacity-70"
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          aria-label={t("workspace.staging.checkTaskAria", { title: d.title })}
                          checked={checked}
                          onChange={() => toggleDraft(d.draft_id)}
                          className="mt-1.5 accent-[#0E7490]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={d.title}
                              maxLength={30}
                              onChange={(e) => updateDraftItem(d.draft_id, { title: e.target.value })}
                              aria-label={t("workspace.staging.titleAria")}
                              className={`min-w-0 flex-1 rounded border bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-[#0F172A] outline-none ${
                                titleOver && checked
                                  ? "border-[#E11D48] bg-[#FFF1F2]/50"
                                  : "border-transparent hover:border-[#E2E8F0] focus:border-[#0E7490] focus:bg-white"
                              }`}
                            />
                            {titleOver && checked && (
                              <span className="shrink-0 font-mono-num text-[10px] text-[#E11D48]">
                                {titleUnits}/{MAX_TITLE_VISUAL_UNITS}
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[#64748B]">
                            <CueSelect
                              ariaLabel={t("workspace.staging.assigneeAria", { title: d.title })}
                              size="sm"
                              variant={d.assignee_id === "UNASSIGNED" ? "warning" : "subtle"}
                              value={d.assignee_id}
                              onValueChange={(val) => updateDraftItem(d.draft_id, { assignee_id: val })}
                              options={memberOptions}
                            />
                            <CueSelect
                              ariaLabel={t("workspace.staging.timeModeAria", { title: d.title })}
                              size="sm"
                              variant="subtle"
                              value={d.time_mode}
                              onValueChange={(mode) => {
                                let dt = d.exact_datetime;
                                if (mode === "EXACT" && !dt) {
                                  const tmr = new Date();
                                  tmr.setDate(tmr.getDate() + 1);
                                  tmr.setHours(10, 0, 0, 0);
                                  dt = tmr.toISOString();
                                }
                                if (mode !== "EXACT") {
                                  setEndDrafts((prev) => {
                                    if (!(d.draft_id in prev)) return prev;
                                    const next = { ...prev };
                                    delete next[d.draft_id];
                                    return next;
                                  });
                                }
                                updateDraftItem(d.draft_id, { time_mode: mode, exact_datetime: dt });
                              }}
                              options={[
                                { value: "EXACT", label: t("common.timeMode.EXACT") },
                                { value: "FLEXIBLE", label: t("common.timeMode.FLEXIBLE") },
                                { value: "TBD", label: t("common.timeMode.TBD") },
                              ]}
                            />
                            {d.time_mode === "EXACT" && (() => {
                              const dueLocal = toDatetimeLocalValue(d.exact_datetime);
                              const dur = d.duration_minutes > 0 ? d.duration_minutes : 60;
                              const derivedEnd = computeEndDatetimeLocal(dueLocal, dur);
                              const endState = endDrafts[d.draft_id];
                              const endValue = endState?.value ?? derivedEnd;
                              const isOvernight = taskCrossesLocalMidnight(d.exact_datetime, dur);
                              const endObj = derivedEnd ? new Date(derivedEnd) : null;
                              const endClock =
                                endObj && !Number.isNaN(endObj.getTime())
                                  ? formatMinutesHHMM(endObj.getHours() * 60 + endObj.getMinutes())
                                  : "";
                              return (
                                <>
                                  <input
                                    type="datetime-local"
                                    aria-label={t("workspace.staging.timeAria", { title: d.title })}
                                    value={dueLocal}
                                    onChange={(e) => {
                                      setEndDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[d.draft_id];
                                        return next;
                                      });
                                      updateDraftItem(d.draft_id, {
                                        exact_datetime: fromDatetimeLocalValue(e.target.value),
                                      });
                                    }}
                                    className="cue-field font-mono-num rounded px-2 py-0.5 text-[11px]"
                                  />
                                  <CueSelect
                                    ariaLabel={t("workspace.composer.durationAria")}
                                    size="sm"
                                    variant="subtle"
                                    value={String(dur)}
                                    onValueChange={(v) => {
                                      setEndDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[d.draft_id];
                                        return next;
                                      });
                                      updateDraftItem(d.draft_id, { duration_minutes: Number(v) });
                                    }}
                                    options={buildDurationOptions(dur)}
                                  />
                                  {dueLocal && (
                                    <input
                                      type="datetime-local"
                                      aria-label={t("workspace.composer.endTimeAria")}
                                      value={endValue}
                                      onChange={(e) => {
                                        const nextVal = e.target.value;
                                        const nextDur = computeDurationFromLocalRange(dueLocal, nextVal);
                                        if (nextDur === null) {
                                          setEndDrafts((prev) => ({
                                            ...prev,
                                            [d.draft_id]: {
                                              value: nextVal,
                                              error: t("workspace.composer.endTimeRangeErr"),
                                            },
                                          }));
                                          return;
                                        }
                                        setEndDrafts((prev) => {
                                          const next = { ...prev };
                                          delete next[d.draft_id];
                                          return next;
                                        });
                                        updateDraftItem(d.draft_id, { duration_minutes: nextDur });
                                      }}
                                      className="cue-field font-mono-num rounded px-2 py-0.5 text-[11px]"
                                    />
                                  )}
                                  {isOvernight && endClock && (
                                    <span className="rounded border border-[#A5F3FC] bg-[#ECFEFF] px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490]">
                                      {t("workspace.composer.overnightBadge", { time: endClock })}
                                    </span>
                                  )}
                                  {endState?.error && (
                                    <span className="text-[10px] text-[#BE123C]">{endState.error}</span>
                                  )}
                                </>
                              );
                            })()}
                            {d.time_mode === "FLEXIBLE" && (
                              <input
                                type="datetime-local"
                                aria-label={t("workspace.composer.endTimeAria")}
                                value={toDatetimeLocalValue(d.flex_window_end ?? null)}
                                onChange={(e) =>
                                  updateDraftItem(d.draft_id, {
                                    flex_window_end: fromDatetimeLocalValue(e.target.value),
                                  })
                                }
                                className="cue-field font-mono-num rounded px-2 py-0.5 text-[11px]"
                              />
                            )}
                          </div>

                          {d.checklist.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {d.checklist.map((step, i) => (
                                <span
                                  key={i}
                                  className="rounded bg-[#F8FAFC] px-1.5 py-0.5 text-[10px] text-[#475569]"
                                >
                                  • {step}
                                </span>
                              ))}
                            </div>
                          )}

                          {d.deliverable && (
                            <div className="mt-1 text-[11px] text-[#475569]">
                              {t("workspace.task.deliverablePrefix", { text: d.deliverable })}
                            </div>
                          )}

                          {d.source_excerpt && (
                            <div className="mt-1">
                              <button
                                type="button"
                                onClick={() => toggleExcerpt(d.draft_id)}
                                className="inline-flex items-center gap-1 text-[10px] text-[#64748B] hover:text-[#0F172A]"
                              >
                                {excerptExpanded ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                                {excerptExpanded
                                  ? t("workspace.staging.hideExcerpt")
                                  : t("workspace.staging.showExcerpt")}
                              </button>
                              {excerptExpanded && (
                                <div className="mt-1 rounded bg-[#F8FAFC] px-2 py-1.5 text-[11px] leading-relaxed text-[#475569]">
                                  {d.source_excerpt}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <FactCandidateList
              variant="staging"
              heading={t("workspace.staging.factsHeading", { count: facts.length })}
              showDefinition
              facts={facts}
              selectedIndices={selectedFactIdx}
              allSelected={allFactsSelected}
              onToggle={toggleFact}
              onToggleAll={() => {
                if (allFactsSelected) {
                  setSelectedFactIdx(new Set());
                } else {
                  setSelectedFactIdx(new Set(facts.map((_, i) => i)));
                }
              }}
            />

            {obsolete.length > 0 && (
              <div>
                <div className="mb-2 font-medium text-[#64748B]">
                  {t("workspace.staging.obsoleteHeading")}
                </div>
                <div className="flex flex-col gap-1 rounded-lg bg-[#F4F7FA] p-2.5 text-[#64748B]">
                  {obsolete.map((note, idx) => (
                    <div key={idx}>• {note}</div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F4F7FA] px-5 py-3 text-xs">
            <span className="text-[#64748B]">
              {t("workspace.staging.selectedSummary", {
                tasks: selectedDraftIds.size,
                facts: selectedFactIdx.size,
              })}
            </span>
            {confirmDiscard ? (
              <InlineConfirm
                confirming
                onConfirmingChange={setConfirmDiscard}
                busy={submitting}
                tone="danger"
                size="xs"
                promptText={t("workspace.staging.confirmDiscard")}
                promptClassName="text-[11px] font-medium text-[#B45309]"
                triggerLabel={t("common.action.cancel")}
                confirmLabel={t("workspace.staging.discardBtn")}
                cancelLabel={t("workspace.staging.keepReviewing")}
                confirmClassName="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B91C1C]"
                cancelClassName="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#475569]"
                onConfirm={onCancel}
              />
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(true)}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[#475569]"
                >
                  {t("common.action.cancel")}
                </button>
                <button
                  type="button"
                  disabled={submitting || nothingSelected || hasInvalidTitle}
                  onClick={() =>
                    void runCommit(
                      () =>
                        onCommit({
                          approved_tasks: selectedDrafts,
                          approved_facts: facts.filter((_, i) => selectedFactIdx.has(i)),
                        }),
                      { rethrow: true }
                    )
                  }
                  className="rounded-lg bg-[#0F172A] px-3.5 py-1.5 font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
                >
                  {submitting
                    ? t("workspace.staging.importing")
                    : t("workspace.staging.importBtn")}
                </button>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
