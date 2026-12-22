import { useT } from "../../i18n";

interface FactCandidate {
  label: string;
  definition?: string;
  value: string;
}

interface FactCandidateListProps {
  facts: FactCandidate[];
  selectedIndices: Set<number>;
  onToggle: (idx: number) => void;
  onToggleAll?: () => void;
  allSelected?: boolean;
  heading: string;
  showDefinition?: boolean;
  variant?: "review" | "staging";
}

export function FactCandidateList({
  facts,
  selectedIndices,
  onToggle,
  onToggleAll,
  allSelected = false,
  heading,
  showDefinition = false,
  variant = "staging",
}: FactCandidateListProps) {
  const { t } = useT();
  if (facts.length === 0) return null;

  return (
    <div className={variant === "review" ? "mt-4 border-t border-[#E2E8F0] pt-3" : ""}>
      <div className="mb-2 flex items-center justify-between">
        <span
          className={
            variant === "review"
              ? "text-[11px] font-medium text-[#64748B]"
              : "font-medium text-[#64748B]"
          }
        >
          {heading}
        </span>
        {onToggleAll && (
          <button
            type="button"
            onClick={onToggleAll}
            className="text-[11px] font-medium text-[#0E7490] hover:underline"
          >
            {allSelected ? t("workspace.draft.deselectAll") : t("workspace.draft.selectAll")}
          </button>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        {facts.map((f, idx) => (
          <label
            key={`${f.label}-${idx}`}
            className={
              variant === "review"
                ? "flex cursor-pointer items-start gap-2 rounded-lg border border-[#E2E8F0] bg-white p-2 text-xs"
                : "flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#CBD5E1] bg-white p-2.5"
            }
          >
            <input
              type="checkbox"
              checked={selectedIndices.has(idx)}
              onChange={() => onToggle(idx)}
              className="mt-0.5 accent-[#0E7490]"
            />
            <div className="min-w-0">
              <div className="font-medium text-[#0F172A]">{f.label}</div>
              {showDefinition && f.definition && f.definition !== f.label && (
                <div className="text-[11px] text-[#64748B]">{f.definition}</div>
              )}
              <div className="font-mono-num text-[11px] text-[#475569]">{f.value}</div>
            </div>
          </label>
        ))}
      </div>
    </div>
  );
}
