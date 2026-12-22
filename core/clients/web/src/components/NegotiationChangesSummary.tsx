import { formatIntlList, useT } from "../i18n";
import { formatShortDateTime } from "../lib/dateUtils";
import type {
  TaskNegotiationImpactSummary,
  TaskNegotiationProposedChanges,
} from "../lib/types";

interface NegotiationChangesSummaryProps {
  proposedChanges: TaskNegotiationProposedChanges;
  impactSummary?: TaskNegotiationImpactSummary | null;
  suggestedAssigneeName?: string | null;
  compact?: boolean;
  chipsClassName?: string;
  impactClassName?: string;
}

export function NegotiationChangesSummary({
  proposedChanges: ch,
  impactSummary,
  suggestedAssigneeName,
  compact = false,
  chipsClassName = "mt-2.5 flex flex-wrap gap-1.5 text-[11px]",
  impactClassName = "mt-2 rounded-lg bg-[#FEF2F2] px-3 py-1.5 text-[11px] text-[#991B1B]",
}: NegotiationChangesSummaryProps) {
  const { t } = useT();
  const suggestedAssigneeLabel = ch.suggested_assignee_id
    ? ch.suggested_assignee_id === "UNASSIGNED"
      ? t("inspector.neg.unassigned")
      : suggestedAssigneeName ||
        (compact ? t("inspector.neg.fallbackAssignee") : t("common.role.collaborator"))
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
              {t("inspector.neg.chipDue", { value: formatShortDateTime(ch.due_at) })}
            </span>
          )}
          {ch.duration_minutes && (
            <span className="font-mono-num rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              {t(compact ? "inspector.neg.chipDurationCompact" : "inspector.neg.chipDuration", {
                count: ch.duration_minutes,
              })}
            </span>
          )}
          {ch.deliverable && (
            <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              {t("inspector.neg.chipDeliverable", { value: ch.deliverable })}
            </span>
          )}
          {suggestedAssigneeLabel && (
            <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#0F172A]">
              {t(compact ? "inspector.neg.chipAssigneeCompact" : "inspector.neg.chipAssignee", {
                value: suggestedAssigneeLabel,
              })}
            </span>
          )}
          {ch.checklist?.map((step, i) => (
            <span key={i} className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[#334155]">
              {t("inspector.neg.chipStep", { index: i + 1, value: step })}
            </span>
          ))}
        </div>
      )}
      {hasImpact && impactSummary && (
        <div className={impactClassName}>
          {impactSummary.has_hard_conflict && t("inspector.neg.impactHard")}
          {impactSummary.causes_cascade &&
            t("inspector.neg.impactCascade", {
              targets:
                impactSummary.downstream_titles && impactSummary.downstream_titles.length > 0
                  ? formatIntlList(impactSummary.downstream_titles)
                  : t("inspector.neg.impactCascadeFallback"),
            })}
        </div>
      )}
    </>
  );
}
