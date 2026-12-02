import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { DraftProposal, RunRecord, ScopeMember, TimeMode } from "../lib/types";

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
  const drafts = run.interrupt_payload?.drafts || [];
  const facts = run.interrupt_payload?.fact_candidates || [];
  const obsolete = run.interrupt_payload?.obsolete_notes || [];

  const [selectedDraftIds, setSelectedDraftIds] = useState<Set<string>>(
    () => new Set(drafts.map((d) => d.draft_id))
  );
  const [selectedFactIdx, setSelectedFactIdx] = useState<Set<number>>(
    () => new Set(facts.map((_, i) => i))
  );
  const [submitting, setSubmitting] = useState(false);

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

  return (
    <Dialog.Root open onOpenChange={(open) => !open && void onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[#0F172A]/35 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[92vw] max-w-[560px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-[0_20px_50px_rgba(15,23,42,0.18)]">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5">
            <div>
              <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
                批量导入确认
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-[#64748B]">
                勾选需要导入的任务和项目资料
              </Dialog.Description>
            </div>
            <button
              type="button"
              onClick={() => void onCancel()}
              className="rounded p-1 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
            <div>
              <div className="mb-2 font-medium text-[#64748B]">
                待导入任务（{drafts.length}）
              </div>
              <div className="flex flex-col gap-1.5">
                {drafts.map((d) => {
                  const checked = selectedDraftIds.has(d.draft_id);
                  const assigneeName =
                    d.assignee_id === "UNASSIGNED"
                      ? "待指定"
                      : membersMap[d.assignee_id]?.display_name || d.assignee_id;
                  return (
                    <label
                      key={d.draft_id}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 ${
                        checked
                          ? "border-[#CBD5E1] bg-white"
                          : "border-transparent bg-[#F4F7FA] opacity-65"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDraft(d.draft_id)}
                        className="mt-0.5 accent-[#0E7490]"
                      />
                      <div>
                        <div className="text-[13px] font-medium text-[#0F172A]">{d.title}</div>
                        <div className="mt-0.5 text-[11px] text-[#64748B]">
                          负责人：{assigneeName} · {TIME_MODE_LABELS[d.time_mode] || d.time_mode}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {facts.length > 0 && (
              <div>
                <div className="mb-2 font-medium text-[#64748B]">
                  项目资料（{facts.length}）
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
                        <div>
                          <div className="font-medium text-[#0F172A]">{f.label}</div>
                          <div className="font-mono-num text-[11px] text-[#64748B]">{f.value}</div>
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

          <div className="flex items-center justify-between border-t border-[#E2E8F0] bg-[#F4F7FA] px-5 py-3 text-xs">
            <span className="text-[#64748B]">
              已勾选 {selectedDraftIds.size} 项任务 · {selectedFactIdx.size} 条资料
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void onCancel()}
                className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[#475569]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={async () => {
                  setSubmitting(true);
                  try {
                    await onCommit({
                      approved_tasks: drafts.filter((d) => selectedDraftIds.has(d.draft_id)),
                      approved_facts: facts.filter((_, i) => selectedFactIdx.has(i)),
                    });
                  } finally {
                    setSubmitting(false);
                  }
                }}
                className="rounded-lg bg-[#0F172A] px-3.5 py-1.5 font-medium text-white hover:bg-[#1E293B]"
              >
                确认导入
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
