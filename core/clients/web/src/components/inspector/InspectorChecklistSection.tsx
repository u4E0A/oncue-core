import type { Dispatch, RefObject, SetStateAction } from "react";
import { FileText, Plus, X } from "lucide-react";
import { useT } from "../../i18n";
import { visualWidth } from "../../lib/textWidth";
import type { Capabilities, ScopeMember, TaskCard } from "../../lib/types";
import { TaskAttachments } from "./TaskAttachments";

interface InspectorChecklistSectionProps {
  task: TaskCard;
  capabilities?: Capabilities;
  scopeMembers?: ScopeMember[];
  organizationId?: string | null;
  currentUserId?: string;
  isScopeAdmin?: boolean;
  checklist: string[];
  setChecklist: Dispatch<SetStateAction<string[]>>;
  draftStep: string;
  setDraftStep: (v: string) => void;
  effectiveChecklistCount: number;
  maxChecklistItems: number;
  maxChecklistItemVisualUnits: number;
  ghostInputRef: RefObject<HTMLInputElement | null>;
  onCommitDraftStep: () => void;
  deliverable: string;
  setDeliverable: (v: string) => void;
  onAttachmentsChanged: () => void;
}

export function InspectorChecklistSection({
  task,
  capabilities,
  scopeMembers = [],
  organizationId,
  currentUserId,
  isScopeAdmin = false,
  checklist,
  setChecklist,
  draftStep,
  setDraftStep,
  effectiveChecklistCount,
  maxChecklistItems,
  maxChecklistItemVisualUnits,
  ghostInputRef,
  onCommitDraftStep,
  deliverable,
  setDeliverable,
  onAttachmentsChanged,
}: InspectorChecklistSectionProps) {
  const { t } = useT();
  const closed = task.state === "DONE" || task.state === "CANCELLED_NOTICE";
  return (
    <div className="flex flex-col gap-3 border-t border-[#E2E8F0] pt-3.5 text-xs">
      <div className="flex items-center justify-between text-[#475569]">
        <span className="font-medium">{t("inspector.checklist.heading")}</span>
        <span className="font-mono-num text-[11px] text-[#64748B]">
          {effectiveChecklistCount}/{maxChecklistItems}
        </span>
      </div>

      <div className="divide-y divide-[#F1F5F9] overflow-hidden rounded-xl border border-[#CBD5E1] bg-white shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)]">
        {checklist.map((item, idx) => {
          const itemUnits = visualWidth(item.trim());
          const itemOver = itemUnits > maxChecklistItemVisualUnits;
          return (
          <div
            key={idx}
            className="group/step flex items-center gap-2.5 px-3 py-2 transition-colors focus-within:bg-[#F8FAFC]/80 hover:bg-[#F8FAFC]/60"
          >
            <span className="font-mono-num flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[10px] font-semibold text-[#475569]">
              {idx + 1}
            </span>
            <input
              disabled={closed}
              type="text"
              aria-label={t("inspector.checklist.itemAria", { index: idx + 1 })}
              maxLength={maxChecklistItemVisualUnits}
              value={item}
              placeholder={t("inspector.checklist.itemPlaceholder")}
              onChange={(e) => {
                const val = e.target.value;
                setChecklist((prev) => prev.map((x, i) => (i === idx ? val : x)));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ghostInputRef.current?.focus();
                } else if (e.key === "Backspace" && item === "" && checklist.length > 0) {
                  e.preventDefault();
                  setChecklist((prev) => prev.filter((_, i) => i !== idx));
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
            />
            {itemOver && (
              <span className="shrink-0 font-mono-num text-[10px] text-[#E11D48]">
                {itemUnits}/{maxChecklistItemVisualUnits}
              </span>
            )}
            <button
              disabled={closed}
              type="button"
              aria-label={t("inspector.checklist.removeAria", { index: idx + 1 })}
              onClick={() => setChecklist((prev) => prev.filter((_, i) => i !== idx))}
              className="rounded p-0.5 text-[#94A3B8] opacity-60 transition-opacity hover:bg-[#F1F5F9] hover:text-[#DC2626] group-hover/step:opacity-100 sm:opacity-0 sm:focus:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          );
        })}

        {checklist.length < maxChecklistItems && (
          <div className="flex items-center gap-2.5 bg-[#F8FAFC]/60 px-3 py-2 focus-within:bg-white">
            <span
              aria-hidden="true"
              className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border border-dashed border-[#94A3B8] text-[#64748B]"
            >
              <Plus className="h-2.5 w-2.5" />
            </span>
            <input
              ref={ghostInputRef}
              disabled={closed}
              type="text"
              aria-label={t("inspector.checklist.addAria")}
              maxLength={maxChecklistItemVisualUnits}
              value={draftStep}
              onChange={(e) => setDraftStep(e.target.value)}
              onBlur={onCommitDraftStep}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onCommitDraftStep();
                }
              }}
              placeholder={t("inspector.checklist.addPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
            />
            {visualWidth(draftStep.trim()) > maxChecklistItemVisualUnits && (
              <span className="shrink-0 font-mono-num text-[10px] text-[#E11D48]">
                {visualWidth(draftStep.trim())}/{maxChecklistItemVisualUnits}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="inspector-deliverable" className="font-medium text-[#475569]">
          {t("inspector.checklist.deliverableLabel")}
        </label>
        <div className="cue-field flex items-center gap-2 rounded-xl px-3 py-2">
          <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
          <input
            id="inspector-deliverable"
            disabled={closed}
            type="text"
            value={deliverable}
            onChange={(e) => setDeliverable(e.target.value)}
            placeholder={t("inspector.checklist.deliverablePlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
          />
          {deliverable.trim().length > 0 && (
            <button
              disabled={closed}
              type="button"
              aria-label={t("inspector.checklist.clearDeliverable")}
              onClick={() => setDeliverable("")}
              className="rounded p-0.5 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <TaskAttachments
        key={task.task_id}
        task={task}
        capabilities={capabilities}
        scopeMembers={scopeMembers}
        organizationId={organizationId}
        currentUserId={currentUserId}
        isScopeAdmin={isScopeAdmin}
        onChanged={onAttachmentsChanged}
      />
    </div>
  );
}
