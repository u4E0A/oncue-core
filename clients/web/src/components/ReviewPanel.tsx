import { useRef, useState } from "react";
import { motion } from "motion/react";
import { Plus } from "lucide-react";
import { useGestureCoach } from "../lib/gestureCoach";
import { SPRING_GENTLE } from "../lib/motion";
import type { DraftProposal, RunRecord, ScopeMember } from "../lib/types";
import { CoachReplayButton, GestureCoachPopover } from "./GestureCoach";

interface ReviewPanelProps {
  run: RunRecord;
  members: ScopeMember[];
  onConfirm: (drafts: DraftProposal[]) => Promise<void>;
  onCancel: () => Promise<void>;
}

export function ReviewPanel({ run, members, onConfirm, onCancel }: ReviewPanelProps) {
  const payload = run.interrupt_payload;
  const [drafts, setDrafts] = useState<DraftProposal[]>(() => payload?.drafts || []);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const spanRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const reviewCoach = useGestureCoach("review_bidirectional_link");

  if (!payload) return null;

  const spans = payload.source_spans || [];

  const handleHoverCard = (draftId: string | null) => {
    setHoveredId(draftId);
    if (draftId) {
      reviewCoach.recordSuccess();
      const span = spans.find((s) => s.draft_id === draftId);
      if (span && spanRefs.current[span.span_id]) {
        spanRefs.current[span.span_id]?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
      }
    }
  };

  const addDraftFromExcerpt = (excerpt: string) => {
    const newId = `manual_${Date.now()}`;
    reviewCoach.recordSuccess();
    setDrafts((prev) => [
      ...prev,
      {
        draft_id: newId,
        title: excerpt.slice(0, 15) || "补录任务",
        checklist: ["从原文补录"],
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
        source_span_id: null,
        source_excerpt: excerpt,
      },
    ]);
  };

  const updateDraft = (draftId: string, patch: Partial<DraftProposal>) => {
    reviewCoach.recordSuccess();
    setDrafts((prev) => prev.map((d) => (d.draft_id === draftId ? { ...d, ...patch } : d)));
  };

  const formatMemberOption = (m: ScopeMember) => {
    const aliasText = m.unique_aliases.length > 0 ? `（${m.unique_aliases[0]}）` : "";
    const shadowText = m.status === "SHADOW" ? " · 未关联账号" : "";
    return `${m.display_name}${aliasText}${shadowText}`;
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={SPRING_GENTLE}
      className="relative rounded-xl border border-[#C7D2FE] bg-white"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-xl border-b border-[#C7D2FE] bg-[#EEF2FF]/65 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <strong className="text-[#1E1B4B]">核对拆解结果</strong>
          <CoachReplayButton
            active={reviewCoach.open}
            onClick={() => reviewCoach.replay("manual")}
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onCancel()}
            className="rounded-lg border border-[#EAEAEF] bg-white px-3 py-1 text-xs text-[#52525B] hover:bg-[#F7F7F8]"
          >
            放弃
          </button>
          <button
            type="button"
            disabled={committing || drafts.length === 0}
            onClick={async () => {
              setCommitting(true);
              try {
                await onConfirm(drafts);
              } finally {
                setCommitting(false);
              }
            }}
            className="rounded-lg bg-[#4F46E5] px-3 py-1 text-xs font-medium text-white hover:bg-[#4338CA] disabled:opacity-50"
          >
            确认添加 ({drafts.length})
          </button>
        </div>
      </div>

      <GestureCoachPopover
        coach={reviewCoach}
        className="absolute right-3 top-12 z-40"
      />

      <div className="grid grid-cols-1 md:grid-cols-2">
        <div className="max-h-96 overflow-y-auto p-4">
          <div className="mb-2 text-[11px] font-medium text-[#A1A1AA]">原文分段</div>
          <div className="flex flex-col gap-2 text-sm leading-relaxed">
            {spans.map((sp) => {
              const linked = drafts.find((d) => d.draft_id === sp.draft_id);
              const active = hoveredId === sp.draft_id;
              return (
                <span
                  key={sp.span_id}
                  ref={(el) => {
                    spanRefs.current[sp.span_id] = el;
                  }}
                  onMouseEnter={() => linked && setHoveredId(linked.draft_id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (!linked) {
                      reviewCoach.recordFailure();
                    }
                  }}
                  className={`rounded px-1.5 py-1 transition-colors duration-150 ${
                    linked
                      ? active
                        ? "bg-[#E0E7FF] text-[#18181B]"
                        : "bg-[#EEF2FF]/75 text-[#18181B]"
                      : "cursor-pointer text-[#A1A1AA] hover:border hover:border-dashed hover:border-[#D4D4D8] hover:text-[#52525B]"
                  }`}
                >
                  {sp.excerpt}
                  {!linked && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        addDraftFromExcerpt(sp.excerpt);
                      }}
                      className="ml-2 inline-flex items-center gap-0.5 text-[11px] text-[#4F46E5]"
                    >
                      <Plus className="h-3 w-3" />
                      补录
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto border-t border-[#EAEAEF] bg-[#FAFAFB] p-4 md:border-l md:border-t-0">
          <div className="mb-2 text-[11px] font-medium text-[#A1A1AA]">
            拆出 {drafts.length} 张微卡片
          </div>
          <div className="flex flex-col gap-2.5">
            {drafts.map((d) => {
              const active = hoveredId === d.draft_id;
              return (
                <div
                  key={d.draft_id}
                  onMouseEnter={() => handleHoverCard(d.draft_id)}
                  onMouseLeave={() => handleHoverCard(null)}
                  className={`rounded-lg border p-3 transition-colors duration-150 ${
                    active
                      ? "border-[#4F46E5] bg-[#F5F7FF]"
                      : "border-[#EAEAEF] bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <input
                      type="text"
                      maxLength={15}
                      value={d.title}
                      onChange={(e) => updateDraft(d.draft_id, { title: e.target.value })}
                      className="w-full bg-transparent text-[13px] font-semibold text-[#18181B] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((prev) => prev.filter((x) => x.draft_id !== d.draft_id))
                      }
                      className="shrink-0 text-xs text-[#A1A1AA] hover:text-[#18181B]"
                    >
                      移除
                    </button>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <select
                      aria-label="选择负责人"
                      value={d.assignee_id}
                      onChange={(e) => updateDraft(d.draft_id, { assignee_id: e.target.value })}
                      className={`rounded-md border px-2 py-0.5 text-xs ${
                        d.assignee_id === "UNASSIGNED"
                          ? "border-dashed border-[#F59E0B] bg-[#FFFBEB] text-[#B45309]"
                          : "border-[#EAEAEF] bg-[#F7F7F8] text-[#18181B]"
                      }`}
                    >
                      <option value="UNASSIGNED">待指定 ▾</option>
                      {members.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {formatMemberOption(m)}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="快速选定时间"
                      value={d.time_mode}
                      onChange={(e) => {
                        const mode = e.target.value as "EXACT" | "FLEXIBLE" | "TBD";
                        let dt = d.exact_datetime;
                        if (mode === "EXACT" && !dt) {
                          const tmr = new Date();
                          tmr.setDate(tmr.getDate() + 1);
                          tmr.setHours(10, 0, 0, 0);
                          dt = tmr.toISOString();
                        }
                        updateDraft(d.draft_id, { time_mode: mode, exact_datetime: dt });
                      }}
                      className="rounded-md border border-[#EAEAEF] bg-[#F7F7F8] px-2 py-0.5 text-xs text-[#52525B]"
                    >
                      <option value="EXACT">
                        {d.exact_datetime
                          ? new Date(d.exact_datetime).toLocaleString("zh-CN", {
                              month: "numeric",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "明天 10:00"}
                      </option>
                      <option value="FLEXIBLE">本周弹性待办</option>
                      <option value="TBD">待定时间</option>
                    </select>
                  </div>

                  {d.missing_slots.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {d.missing_slots.map((ms) => (
                        <span
                          key={ms}
                          className="rounded border border-dashed border-[#D4D4D8] bg-[#FAFAFA] px-2 py-0.5 text-[11px] text-[#71717A]"
                        >
                          + 补{ms}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </motion.section>
  );
}
