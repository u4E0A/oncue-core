import { useRef, useState } from "react";
import { motion } from "motion/react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { formatIntlDate, useT } from "../i18n";
import {
  buildDurationOptions,
  computeDurationFromLocalRange,
  computeEndDatetimeLocal,
  formatMinutesHHMM,
  fromDatetimeLocalValue,
  getTomorrowAtHourDate,
  taskCrossesLocalMidnight,
  toDatetimeLocalValue,
} from "../lib/dateUtils";
import { useGestureCoach } from "../lib/gestureCoach";
import { SPRING_GENTLE } from "../lib/motion";
import { validateTaskFields } from "../lib/taskValidation";
import { clipToVisualWidth, MAX_TITLE_VISUAL_UNITS, visualWidth } from "../lib/textWidth";
import type { Capabilities, DraftProposal, RunRecord, ScopeMember } from "../lib/types";
import { useAsyncRunner } from "../hooks/useAsyncRunner";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";
import { CueSelect } from "./ui/CueSelect";
import { FactCandidateList } from "./drafts/FactCandidateList";

interface ReviewPanelProps {
  run: RunRecord;
  members: ScopeMember[];
  capabilities?: Capabilities;
  onConfirm: (
    drafts: DraftProposal[],
    approvedFacts?: Array<{ label: string; definition: string; value: string }>
  ) => Promise<void>;
  onCancel: () => Promise<void>;
}

export function ReviewPanel({ run, members, capabilities, onConfirm, onCancel }: ReviewPanelProps) {
  const { t, tPlural } = useT();
  const payload = run.interrupt_payload;
  const pushToast = useUIStore((s) => s.pushToast);
  const [drafts, setDrafts] = useState<DraftProposal[]>(() => payload?.drafts || []);
  const [checklistTexts, setChecklistTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries((payload?.drafts || []).map((d) => [d.draft_id, d.checklist.join("\n")]))
  );
  const facts = payload?.fact_candidates || [];
  const [selectedFactIdx, setSelectedFactIdx] = useState<Set<number>>(
    () => new Set(facts.map((_, i) => i))
  );
  const [expandedDetailIds, setExpandedDetailIds] = useState<Set<string>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [endDrafts, setEndDrafts] = useState<Record<string, { value: string; error: string | null }>>({});
  const { busy: committing, run: runCommit } = useAsyncRunner(t("workspace.review.commitFailed"));
  const spanRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const reviewCoach = useGestureCoach("review_bidirectional_link");

  if (!payload) return null;

  const spans = payload.source_spans || [];

  const handleHoverCard = (draftId: string | null) => {
    setHoveredId(draftId);
    if (draftId) {
      reviewCoach.recordSuccess();
      const target = drafts.find((d) => d.draft_id === draftId);
      const span = spans.find(
        (s) => s.draft_id === draftId || (target?.source_span_id && s.span_id === target.source_span_id)
      );
      if (span && spanRefs.current[span.span_id]) {
        spanRefs.current[span.span_id]?.scrollIntoView?.({
          block: "center",
          behavior: "smooth",
        });
      }
    }
  };

  const focusCardFromSpan = (draftId: string) => {
    setHoveredId(draftId);
    reviewCoach.recordSuccess();
    cardRefs.current[draftId]?.scrollIntoView?.({
      block: "center",
      behavior: "smooth",
    });
  };

  const addDraftFromExcerpt = (spanId: string, excerpt: string) => {
    const newId = `manual_${Date.now()}`;
    reviewCoach.recordSuccess();
    setDrafts((prev) => [
      ...prev,
      {
        draft_id: newId,
        title: clipToVisualWidth(excerpt, MAX_TITLE_VISUAL_UNITS) || t("workspace.review.manualFallbackTitle"),
        checklist: [],
        deliverable: null,
        assignee_id: "UNASSIGNED",
        time_mode: "TBD",
        exact_datetime: null,
        anchor_date: null,
        anchor: null,
        duration_minutes: 60,
        depends_on_draft_ids: [],
        fact_refs: [],
        missing_slots: [],
        source_span_id: spanId,
        source_excerpt: excerpt,
      },
    ]);
    setHoveredId(newId);
  };

  const updateDraft = (draftId: string, patch: Partial<DraftProposal>) => {
    reviewCoach.recordSuccess();
    setDrafts((prev) => prev.map((d) => (d.draft_id === draftId ? { ...d, ...patch } : d)));
  };

  const toggleDetails = (draftId: string) => {
    setExpandedDetailIds((prev) => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  };

  const formatMemberOption = (m: ScopeMember) => {
    const handleText = m.username ? ` (@${m.username})` : "";
    const aliasText = m.unique_aliases.length > 0 ? ` · ${m.unique_aliases[0]}` : "";
    const shadowText = m.status === "SHADOW" ? ` · ${t("workspace.task.unclaimed")}` : "";
    return `${m.display_name}${handleText}${aliasText}${shadowText}`;
  };

  const hasInvalidDraft = drafts.some(
    (d) =>
      validateTaskFields({ title: d.title, checklist: d.checklist }, capabilities) !== null ||
      (d.time_mode === "EXACT" && Boolean(endDrafts[d.draft_id]?.error))
  );

  const handleConfirmSubmit = async () => {
    for (const d of drafts) {
      const err = validateTaskFields({ title: d.title, checklist: d.checklist }, capabilities);
      if (err) {
        pushToast({
          message: t("workspace.review.invalidPrefix", {
            title: d.title.trim() || t("workspace.review.untitled"),
            error: err,
          }),
          tone: "warn",
        });
        return;
      }
    }
    await runCommit(
      async () => {
        const approvedFacts = facts.filter((_, idx) => selectedFactIdx.has(idx));
        await onConfirm(drafts, approvedFacts);
      },
      { rethrow: true }
    );
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={SPRING_GENTLE}
      className="relative rounded-xl border border-[#A5F3FC] bg-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-xl border-b border-[#A5F3FC] bg-[#ECFEFF]/75 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <strong className="text-[#164E63]">{t("workspace.review.heading")}</strong>
          {facts.length > 0 && (
            <span className="rounded-full bg-white/80 px-2 py-0.5 text-[11px] text-[#0E7490]">
              {t("workspace.review.factsChip", {
                selected: selectedFactIdx.size,
                total: facts.length,
              })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onCancel()}
            className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs text-[#475569] hover:bg-[#F1F5F9]"
          >
            {t("workspace.review.discard")}
          </button>
          <button
            type="button"
            disabled={committing || (drafts.length === 0 && selectedFactIdx.size === 0) || hasInvalidDraft}
            onClick={() => void handleConfirmSubmit()}
            className="rounded-lg bg-[#0E7490] px-3 py-1 text-xs font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
          >
            {committing
              ? t("workspace.review.adding")
              : t("workspace.review.confirmAdd", { count: drafts.length })}
          </button>
        </div>
      </div>

      <GestureCoachPopover
        coach={reviewCoach}
        className="absolute right-3 top-12 z-40"
      />

      <div className="grid grid-cols-1 md:grid-cols-2">
        <div className="max-h-96 overflow-y-auto p-4">
          <div className="mb-2 text-[11px] font-medium text-[#94A3B8]">
            {t("workspace.review.sourceHeading")}
          </div>
          <div className="flex flex-col gap-2 text-sm leading-relaxed">
            {spans.map((sp) => {
              const linked = drafts.find(
                (d) => d.draft_id === sp.draft_id || d.source_span_id === sp.span_id
              );
              const active = Boolean(linked && hoveredId === linked.draft_id);
              return (
                <span
                  key={sp.span_id}
                  ref={(el) => {
                    spanRefs.current[sp.span_id] = el;
                  }}
                  onMouseEnter={() => linked && setHoveredId(linked.draft_id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (linked) {
                      focusCardFromSpan(linked.draft_id);
                    } else {
                      reviewCoach.recordFailure();
                    }
                  }}
                  className={`rounded px-1.5 py-1 transition-colors duration-150 ${
                    linked
                      ? active
                        ? "cursor-pointer bg-[#CFFAFE] text-[#0F172A]"
                        : "cursor-pointer bg-[#ECFEFF]/80 text-[#0F172A]"
                      : "cursor-pointer text-[#94A3B8] hover:border hover:border-dashed hover:border-[#CBD5E1] hover:text-[#475569]"
                  }`}
                >
                  {sp.excerpt}
                  {!linked && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        addDraftFromExcerpt(sp.span_id, sp.excerpt);
                      }}
                      className="ml-2 inline-flex items-center gap-0.5 text-[11px] text-[#0E7490]"
                    >
                      <Plus className="h-3 w-3" />
                      {t("workspace.review.addMissing")}
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto border-t border-[#E2E8F0] bg-[#F4F7FA] p-4 md:border-l md:border-t-0">
          <div className="mb-2 text-[11px] font-medium text-[#94A3B8]">
            {tPlural("workspace.review.extractedCount", drafts.length)}
          </div>
          <div className="flex flex-col gap-2.5">
            {drafts.map((d) => {
              const active = hoveredId === d.draft_id;
              const titleUnits = visualWidth(d.title.trim());
              const titleErr = !d.title.trim() || titleUnits > MAX_TITLE_VISUAL_UNITS;
              const detailsExpanded = expandedDetailIds.has(d.draft_id);
              return (
                <div
                  key={d.draft_id}
                  ref={(el) => {
                    cardRefs.current[d.draft_id] = el;
                  }}
                  onMouseEnter={() => handleHoverCard(d.draft_id)}
                  onMouseLeave={() => handleHoverCard(null)}
                  className={`rounded-lg border p-3 transition-colors duration-150 ${
                    active
                      ? "border-[#0E7490] bg-[#ECFEFF]/60"
                      : "border-[#E2E8F0] bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="cue-inline-title flex flex-1 items-center gap-1.5 rounded px-1.5 py-0.5">
                      <input
                        type="text"
                        maxLength={30}
                        value={d.title}
                        onChange={(e) => updateDraft(d.draft_id, { title: e.target.value })}
                        className="w-full bg-transparent text-[13px] font-semibold text-[#0F172A] outline-none"
                      />
                      {titleErr && (
                        <span className="shrink-0 font-mono-num text-[10px] text-[#E11D48]">
                          {titleUnits}/{MAX_TITLE_VISUAL_UNITS}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDrafts((prev) => prev.filter((x) => x.draft_id !== d.draft_id));
                        setEndDrafts((prev) => {
                          if (!(d.draft_id in prev)) return prev;
                          const next = { ...prev };
                          delete next[d.draft_id];
                          return next;
                        });
                        setChecklistTexts((prev) => {
                          if (!(d.draft_id in prev)) return prev;
                          const next = { ...prev };
                          delete next[d.draft_id];
                          return next;
                        });
                      }}
                      className="shrink-0 text-xs text-[#94A3B8] hover:text-[#0F172A]"
                    >
                      {t("common.action.remove")}
                    </button>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <CueSelect
                      ariaLabel={t("workspace.review.assigneeAria")}
                      size="sm"
                      variant={d.assignee_id === "UNASSIGNED" ? "warning" : "subtle"}
                      value={d.assignee_id}
                      onValueChange={(val) => updateDraft(d.draft_id, { assignee_id: val })}
                      options={[
                        { value: "UNASSIGNED", label: t("common.role.unassigned") },
                        ...members.map((m) => ({
                          value: m.user_id,
                          label: formatMemberOption(m),
                          avatarText: m.display_name.slice(0, 1),
                        })),
                      ]}
                    />

                    <CueSelect
                      ariaLabel={t("workspace.review.timeAria")}
                      size="sm"
                      variant="subtle"
                      value={d.time_mode}
                      onValueChange={(mode) => {
                        let dt = d.exact_datetime;
                        if (mode === "EXACT" && !dt) {
                          dt = getTomorrowAtHourDate(10, 0).toISOString();
                        }
                        if (mode !== "EXACT") {
                          setEndDrafts((prev) => {
                            if (!(d.draft_id in prev)) return prev;
                            const next = { ...prev };
                            delete next[d.draft_id];
                            return next;
                          });
                        }
                        updateDraft(d.draft_id, { time_mode: mode, exact_datetime: dt });
                      }}
                      options={[
                        {
                          value: "EXACT",
                          label: d.exact_datetime
                            ? formatIntlDate(new Date(d.exact_datetime), {
                                month: "numeric",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })
                            : t("workspace.task.tomorrow10"),
                        },
                        {
                          value: "FLEXIBLE",
                          label: d.flex_window_end
                            ? t("workspace.review.flexUntil", { date: d.flex_window_end })
                            : t("common.timeMode.FLEXIBLE"),
                        },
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
                            aria-label={t("workspace.review.editTimeAria", { title: d.title })}
                            value={dueLocal}
                            onChange={(e) => {
                              setEndDrafts((prev) => {
                                const next = { ...prev };
                                delete next[d.draft_id];
                                return next;
                              });
                              updateDraft(d.draft_id, {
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
                              updateDraft(d.draft_id, { duration_minutes: Number(v) });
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
                                updateDraft(d.draft_id, { duration_minutes: nextDur });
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
                          updateDraft(d.draft_id, {
                            flex_window_end: fromDatetimeLocalValue(e.target.value),
                          })
                        }
                        className="cue-field font-mono-num rounded px-2 py-0.5 text-[11px]"
                      />
                    )}
                  </div>

                  {!detailsExpanded && (d.checklist.length > 0 || d.deliverable) && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-[#64748B]">
                      {d.checklist.length > 0 && (
                        <span>{tPlural("workspace.review.stepCount", d.checklist.length)}</span>
                      )}
                      {d.deliverable && (
                        <span className="truncate">
                          {t("workspace.review.deliverablePrefix", { text: d.deliverable })}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={() => toggleDetails(d.draft_id)}
                      className="inline-flex items-center gap-1 text-[11px] text-[#64748B] hover:text-[#0F172A]"
                    >
                      {detailsExpanded ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                      <span>
                        {detailsExpanded
                          ? t("workspace.review.hideDetails")
                          : t("workspace.review.editDetails")}
                      </span>
                    </button>
                  </div>

                  {detailsExpanded && (
                    <div className="mt-2 flex flex-col gap-2 border-t border-[#F1F5F9] pt-2 text-[11px]">
                      <textarea
                        rows={2}
                        aria-label={t("workspace.review.stepsAria", { title: d.title })}
                        value={checklistTexts[d.draft_id] ?? d.checklist.join("\n")}
                        onChange={(e) => {
                          const rawText = e.target.value;
                          setChecklistTexts((prev) => ({ ...prev, [d.draft_id]: rawText }));
                          updateDraft(d.draft_id, {
                            checklist: rawText
                              .split("\n")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          });
                        }}
                        placeholder={t("workspace.review.stepsPlaceholder")}
                        className="cue-field w-full resize-none rounded px-2 py-1 text-[11px]"
                      />
                      {(() => {
                        const clErr = validateTaskFields(
                          { title: d.title.trim() || "ok", checklist: d.checklist },
                          capabilities
                        );
                        return clErr ? (
                          <span className="text-[10px] text-[#BE123C]">{clErr}</span>
                        ) : null;
                      })()}
                      <input
                        type="text"
                        maxLength={500}
                        aria-label={t("workspace.review.deliverableAria", { title: d.title })}
                        value={d.deliverable || ""}
                        onChange={(e) =>
                          updateDraft(d.draft_id, { deliverable: e.target.value || null })
                        }
                        placeholder={t("workspace.review.deliverablePlaceholder")}
                        className="cue-field w-full rounded px-2 py-1 text-[11px]"
                      />
                    </div>
                  )}

                  {d.missing_slots.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {d.missing_slots.map((ms) => (
                        <span
                          key={ms}
                          className="rounded border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-2 py-0.5 text-[11px] text-[#64748B]"
                        >
                          {t("workspace.review.missingPrefix", { label: ms })}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <FactCandidateList
            variant="review"
            heading={t("workspace.review.factsHeading")}
            facts={facts}
            selectedIndices={selectedFactIdx}
            onToggle={(idx) =>
              setSelectedFactIdx((prev) => {
                const next = new Set(prev);
                if (next.has(idx)) next.delete(idx);
                else next.add(idx);
                return next;
              })
            }
          />
        </div>
      </div>
    </motion.section>
  );
}
