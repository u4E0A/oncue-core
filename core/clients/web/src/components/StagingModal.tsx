import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "../lib/dateUtils";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../lib/textWidth";
import { validateTaskFields } from "../lib/taskValidation";
import type { DraftProposal, RunRecord, ScopeMember, TimeMode } from "../lib/types";
import { useAsyncRunner } from "../hooks/useAsyncRunner";
import { CueSelect } from "./ui/CueSelect";
import { InlineConfirm } from "./ui/InlineConfirm";

interface StagingModalProps {
  run: RunRecord;
  membersMap?: Record<string, ScopeMember>;
  onCommit: (payload: {
    approved_tasks: DraftProposal[];
    approved_facts: Array<{ label: string; definition: string; value: string }>;
  }) => Promise<void>;
  onCancel: () => Promise<void>;
}

const TIME_MODE_LABELS: Record<TimeMode, string> = {
  EXACT: "指定时间",
  FLEXIBLE: "本周弹性",
  TBD: "待定",
};

export function StagingModal({ run, membersMap = {}, onCommit, onCancel }: StagingModalProps) {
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const { busy: submitting, run: runCommit } = useAsyncRunner("提交导入失败");

  const memberOptions = [
    { value: "UNASSIGNED", label: "待指定" },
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
    (d) => validateTaskFields({ title: d.title }) !== null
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
                批量导入确认
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-[#64748B]">
                勾选并微调需要导入的任务和项目资料
              </Dialog.Description>
            </div>
            <button
              type="button"
              aria-label="关闭导入确认"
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
                  待导入任务（{draftItems.length}）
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
                    {allDraftsSelected ? "取消全选" : "全选"}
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
                          aria-label={`勾选任务 ${d.title}`}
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
                              aria-label="待导入任务标题"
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
                              ariaLabel={`负责人 ${d.title}`}
                              size="sm"
                              variant={d.assignee_id === "UNASSIGNED" ? "warning" : "subtle"}
                              value={d.assignee_id}
                              onValueChange={(val) => updateDraftItem(d.draft_id, { assignee_id: val })}
                              options={memberOptions}
                            />
                            <CueSelect
                              ariaLabel={`时间模式 ${d.title}`}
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
                                updateDraftItem(d.draft_id, { time_mode: mode, exact_datetime: dt });
                              }}
                              options={[
                                { value: "EXACT", label: TIME_MODE_LABELS.EXACT },
                                { value: "FLEXIBLE", label: TIME_MODE_LABELS.FLEXIBLE },
                                { value: "TBD", label: TIME_MODE_LABELS.TBD },
                              ]}
                            />
                            {d.time_mode === "EXACT" && (
                              <input
                                type="datetime-local"
                                aria-label={`时间 ${d.title}`}
                                value={toDatetimeLocalValue(d.exact_datetime)}
                                onChange={(e) =>
                                  updateDraftItem(d.draft_id, {
                                    exact_datetime: fromDatetimeLocalValue(e.target.value),
                                  })
                                }
                                className="cue-field font-mono-num rounded px-2 py-0.5 text-[11px]"
                              />
                            )}
                            {d.time_mode === "FLEXIBLE" && d.flex_window_end && (
                              <span className="font-mono-num text-[11px] text-[#64748B]">
                                截止 {d.flex_window_end}
                              </span>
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
                              交付物：{d.deliverable}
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
                                {excerptExpanded ? "收起原文片段" : "查看原文片段"}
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

            {facts.length > 0 && (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-medium text-[#64748B]">
                    项目资料（{facts.length}）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (allFactsSelected) {
                        setSelectedFactIdx(new Set());
                      } else {
                        setSelectedFactIdx(new Set(facts.map((_, i) => i)));
                      }
                    }}
                    className="text-[11px] font-medium text-[#0E7490] hover:underline"
                  >
                    {allFactsSelected ? "取消全选" : "全选"}
                  </button>
                </div>
                <div className="flex flex-col gap-1.5">
                  {facts.map((f, idx) => {
                    const checked = selectedFactIdx.has(idx);
                    return (
                      <label
                        key={idx}
                        className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#CBD5E1] bg-white p-2.5"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFact(idx)}
                          className="mt-0.5 accent-[#0E7490]"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-[#0F172A]">{f.label}</div>
                          {f.definition && f.definition !== f.label && (
                            <div className="text-[11px] text-[#64748B]">{f.definition}</div>
                          )}
                          <div className="font-mono-num text-[11px] text-[#475569]">{f.value}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {obsolete.length > 0 && (
              <div>
                <div className="mb-2 font-medium text-[#64748B]">已过时或被覆盖（跳过）</div>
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
              已勾选 {selectedDraftIds.size} 项任务 · {selectedFactIdx.size} 条资料
            </span>
            {confirmDiscard ? (
              <InlineConfirm
                confirming
                onConfirmingChange={setConfirmDiscard}
                busy={submitting}
                tone="danger"
                size="xs"
                promptText="放弃本次导入结果？"
                promptClassName="text-[11px] font-medium text-[#B45309]"
                triggerLabel="取消"
                confirmLabel="确认放弃"
                cancelLabel="继续确认"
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
                  取消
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
                  {submitting ? "导入中…" : "确认导入"}
                </button>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
