import type { RefObject } from "react";
import { AlertTriangle } from "lucide-react";
import { useT } from "../../i18n";
import type { TaskAction, TaskCard } from "../../lib/types";
import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "../../lib/textWidth";
import { QuickDeclineForm } from "../QuickDeclineForm";
import { CueSelect, type CueSelectOption } from "../ui/CueSelect";
import type { InspectorSubFormKind } from "./useInspectorForm";

interface InspectorSubFormsProps {
  task: TaskCard;
  subFormsRef: RefObject<HTMLDivElement | null>;
  busyAction: string | null;
  memberOptions: CueSelectOption[];
  activeSubForm: InspectorSubFormKind;
  onCloseSubForm: () => void;
  declineReason: string;
  onDeclineReasonChange: (v: string) => void;
  relayAssignee: string;
  onRelayAssigneeChange: (v: string) => void;
  relayTitle: string;
  onRelayTitleChange: (v: string) => void;
  rescheduleReason: string;
  onRescheduleReasonChange: (v: string) => void;
  onRunTaskAction: (
    action: TaskAction,
    payload?: Record<string, unknown>,
    key?: string
  ) => Promise<boolean>;
  onCloseInspector: () => void;
}

export function InspectorSubForms({
  task,
  subFormsRef,
  busyAction,
  memberOptions,
  activeSubForm,
  onCloseSubForm,
  declineReason,
  onDeclineReasonChange,
  relayAssignee,
  onRelayAssigneeChange,
  relayTitle,
  onRelayTitleChange,
  rescheduleReason,
  onRescheduleReasonChange,
  onRunTaskAction,
  onCloseInspector,
}: InspectorSubFormsProps) {
  const { t } = useT();
  return (
    <div ref={subFormsRef} className="flex flex-col gap-3">
      {activeSubForm === "decline" && (
        <QuickDeclineForm
          title={t("inspector.sub.declineTitle")}
          reason={declineReason}
          onReasonChange={onDeclineReasonChange}
          busy={busyAction !== null}
          onCancel={onCloseSubForm}
          onSubmit={async () => {
            const ok = await onRunTaskAction("decline", { reason: declineReason });
            if (ok) {
              onCloseSubForm();
              onDeclineReasonChange("");
            }
          }}
          className="flex flex-col gap-2.5 rounded-xl border border-[#FECACA] bg-[#FFF1F2]/75 p-3.5 text-xs"
        />
      )}

      {activeSubForm === "relay" && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-xs shadow-2xs">
          <div className="font-semibold text-[#0F172A]">{t("inspector.sub.relayTitle")}</div>
          <CueSelect
            ariaLabel={t("inspector.sub.relayMemberAria")}
            value={relayAssignee}
            onValueChange={onRelayAssigneeChange}
            options={memberOptions}
            placeholder={t("inspector.sub.relayMemberPlaceholder")}
          />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              maxLength={30}
              value={relayTitle}
              onChange={(e) => onRelayTitleChange(e.target.value)}
              placeholder={t("inspector.sub.relayTitlePlaceholder")}
              className="cue-field min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
            />
            {visualWidth(relayTitle.trim()) > MAX_TITLE_VISUAL_UNITS && (
              <span className="shrink-0 font-mono-num text-[10px] text-[#E11D48]">
                {visualWidth(relayTitle.trim())}/{MAX_TITLE_VISUAL_UNITS}
              </span>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCloseSubForm}
              className="rounded-md px-2.5 py-1 text-[#64748B] hover:bg-[#F1F5F9]"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={
              busyAction !== null ||
              !relayTitle.trim() ||
              visualWidth(relayTitle.trim()) > MAX_TITLE_VISUAL_UNITS ||
              !relayAssignee
            }
              onClick={async () => {
                const ok = await onRunTaskAction("complete_and_relay", {
                  next_assignee_id: relayAssignee,
                  next_title: relayTitle.trim(),
                });
                if (ok) onCloseInspector();
              }}
              className="rounded-lg bg-[#0E7490] px-3 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
            >
              {t("inspector.sub.relayConfirm")}
            </button>
          </div>
        </div>
      )}

      {activeSubForm === "reschedule" && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3.5 text-xs">
          <div className="font-semibold text-[#78350F]">{t("inspector.sub.rescheduleTitle")}</div>
          <input
            type="text"
            value={rescheduleReason}
            onChange={(e) => onRescheduleReasonChange(e.target.value)}
            placeholder={t("inspector.sub.reschedulePlaceholder")}
            className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCloseSubForm}
              className="rounded-md px-2.5 py-1 text-[#78350F] hover:bg-[#FEF3C7]"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={async () => {
                const ok = await onRunTaskAction("request_reschedule", {
                  reason: rescheduleReason.trim() || t("inspector.sub.rescheduleDefault"),
                });
                if (ok) {
                  onCloseSubForm();
                  onRescheduleReasonChange("");
                }
              }}
              className="rounded-lg bg-[#B45309] px-3 py-1 font-medium text-white disabled:opacity-45"
            >
              {t("inspector.sub.rescheduleConfirm")}
            </button>
          </div>
        </div>
      )}

      {activeSubForm === "cancel" &&
        task.state !== "DONE" &&
        task.state !== "CANCELLED_NOTICE" && (
          <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[#991B1B]">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>
                {task.state === "READY"
                  ? t("inspector.sub.cancelReadyPrompt")
                  : t("inspector.sub.cancelPrompt")}
              </span>
            </div>
            <div className="mt-2.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseSubForm}
                className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white/70"
              >
                {t("inspector.sub.keepTask")}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={async () => {
                  const ok = await onRunTaskAction("cancel");
                  if (ok) onCloseInspector();
                }}
                className="rounded-lg bg-[#DC2626] px-3 py-1 font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45"
              >
                {t("inspector.sub.confirmCancel")}
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
