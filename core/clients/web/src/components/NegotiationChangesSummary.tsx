import { formatShortDateTime } from "../lib/dateUtils";
import type {
  TaskNegotiationImpactSummary,
  TaskNegotiationProposedChanges,
} from "../lib/types";

interface NegotiationChangesSummaryProps {
  proposedChanges: TaskNegotiationProposedChanges;
  impactSummary?: TaskNegotiationImpactSummary | null;
  suggestedAssigneeName?: string | null;
  assigneeChipPrefix?: string;
  durationChipPrefix?: string;
  fallbackAssigneeLabel?: string;
  cascadeFallbackText?: string;
  chipsClassName?: string;
  impactClassName?: string;
}

export function NegotiationChangesSummary({
  proposedChanges: ch,
  impactSummary,
  suggestedAssigneeName,
  assigneeChipPrefix = "建议转派：",
  durationChipPrefix = "时长：",
  fallbackAssigneeLabel = "协作者",
  cascadeFallbackText = "将顺延排期",
  chipsClassName = "mt-2.5 flex flex-wrap gap-1.5 text-[11px]",
  impactClassName = "mt-2 rounded-lg bg-[#FEF2F2] px-3 py-1.5 text-[11px] text-[#991B1B]",
}: NegotiationChangesSummaryProps) {
  const suggestedAssigneeLabel = ch.suggested_assignee_id
    ? ch.suggested_assignee_id === "UNASSIGNED"
      ? "转为待指派"
      : suggestedAssigneeName || fallbackAssigneeLabel
    : null;

  const hasChanges = Boolean(
    ch.due_at ||
      ch.duration_minutes ||
      ch.deliverable ||
      suggestedAssigneeLabel ||
      (ch.checklist && ch.checklist.length > 0)
  );
  const hasImpact = Boolean(impactSummary?.has_hard_conflict || impactSummary?.causes_cascade);

  return (
    <>
      {hasChanges && (
        <div className={chipsClassName}>
          {ch.due_at && (
            <span className="font-mono-num rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              建议时间：{formatShortDateTime(ch.due_at)}
            </span>
          )}
          {ch.duration_minutes && (
            <span className="font-mono-num rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              {durationChipPrefix}
              {ch.duration_minutes} 分钟
            </span>
          )}
          {ch.deliverable && (
            <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              交付物：{ch.deliverable}
            </span>
          )}
          {suggestedAssigneeLabel && (
            <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              {assigneeChipPrefix}
              {suggestedAssigneeLabel}
            </span>
          )}
          {ch.checklist?.map((step, i) => (
            <span key={i} className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#334155]">
              步骤 {i + 1}：{step}
            </span>
          ))}
        </div>
      )}
      {hasImpact && impactSummary && (
        <div className={impactClassName}>
          {impactSummary.has_hard_conflict && "目标时段与已锁定日程冲突。"}
          {impactSummary.causes_cascade &&
            `可能影响后续任务（${
              (impactSummary.downstream_titles || []).join("、") || cascadeFallbackText
            }）。`}
        </div>
      )}
    </>
  );
}
