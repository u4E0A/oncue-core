import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useT } from "../i18n";
import { api, formatFriendlyError } from "../lib/api";
import { buildDurationOptions, fromDatetimeLocalValue, toDatetimeLocalValue } from "../lib/dateUtils";
import { normalizeChecklistLines, validateTaskFields } from "../lib/taskValidation";
import type { ScopeMember } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";

interface RebalanceInitiateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopeId: string;
  scopeName: string;
  members: ScopeMember[];
  currentUserId: string;
  onCreated: () => void;
}

export function RebalanceInitiateDialog({
  open,
  onOpenChange,
  scopeId,
  scopeName,
  members,
  currentUserId,
  onCreated,
}: RebalanceInitiateDialogProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const candidates = members.filter(
    (m) => m.status === "ACTIVE" && m.user_id !== currentUserId
  );
  const defaultStart = toDatetimeLocalValue(new Date(Date.now() + 2 * 3600_000).toISOString());

  const [targetUserId, setTargetUserId] = useState(candidates[0]?.user_id || "");
  const [title, setTitle] = useState("");
  const [startLocal, setStartLocal] = useState(defaultStart);
  const [duration, setDuration] = useState(60);
  const [checklistText, setChecklistText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const effectiveTarget = candidates.some((m) => m.user_id === targetUserId)
    ? targetUserId
    : candidates[0]?.user_id || "";

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    const checklist = normalizeChecklistLines(checklistText);
    const valErr = validateTaskFields({ title: cleanTitle, checklist });
    if (valErr) {
      pushToast({ message: valErr, tone: "warn" });
      return;
    }
    const startIso = fromDatetimeLocalValue(startLocal);
    if (!effectiveTarget || !startIso) {
      pushToast({ message: t("workspace.rebalance.missingFields"), tone: "warn" });
      return;
    }
    setSubmitting(true);
    try {
      await api.initiateRebalance({
        target_user_id: effectiveTarget,
        team_b_scope_id: scopeId,
        team_b_title: cleanTitle,
        team_b_checklist: checklist,
        team_b_start_at: startIso,
        team_b_duration_minutes: duration,
      });
      pushToast({ message: t("workspace.rebalance.sentToast"), tone: "success" });
      setTitle("");
      setChecklistText("");
      onCreated();
      onOpenChange(false);
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, t("workspace.rebalance.sendFailed")),
        tone: "warn",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0F172A]/35 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-xl outline-none">
          <div className="flex items-start justify-between gap-2">
            <div>
              <Dialog.Title className="text-sm font-semibold text-[#0F172A]">
                {t("workspace.rebalance.dialogTitle")}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-[#64748B]">
                {t("workspace.rebalance.dialogDesc", { scope: scopeName })}
              </Dialog.Description>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-1 text-[#94A3B8] hover:text-[#0F172A]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 flex flex-col gap-3 text-xs">
            <label className="flex flex-col gap-1 text-[#475569]">
              <span>{t("workspace.rebalance.memberLabel")}</span>
              <CueSelect
                ariaLabel={t("workspace.rebalance.memberLabel")}
                value={effectiveTarget}
                onValueChange={setTargetUserId}
                options={candidates.map((m) => ({ value: m.user_id, label: m.display_name }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-[#475569]">
              <span>{t("workspace.rebalance.titleLabel")}</span>
              <input
                type="text"
                maxLength={30}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("workspace.rebalance.titlePlaceholder")}
                className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
              />
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[#475569]">
                <span>{t("workspace.rebalance.startLabel")}</span>
                <input
                  type="datetime-local"
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                  className="cue-field font-mono-num rounded-lg px-2.5 py-1.5 text-xs"
                />
              </label>
              <label className="flex flex-col gap-1 text-[#475569]">
                <span>{t("inspector.dialog.durationLabel")}</span>
                <CueSelect
                  ariaLabel={t("inspector.dialog.durationLabel")}
                  value={String(duration)}
                  onValueChange={(v) => setDuration(Number(v))}
                  options={buildDurationOptions(duration)}
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-[#475569]">
              <span>{t("inspector.checklist.heading")}</span>
              <textarea
                rows={2}
                value={checklistText}
                onChange={(e) => setChecklistText(e.target.value)}
                placeholder={t("workspace.review.stepsPlaceholder")}
                className="cue-field resize-none rounded-lg px-2.5 py-1.5 text-xs"
              />
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-lg border border-[#CBD5E1] px-3 py-1.5 text-[#475569]"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={submitting || !effectiveTarget || !title.trim()}
              onClick={() => void handleSubmit()}
              className="rounded-lg bg-[#0E7490] px-3 py-1.5 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
            >
              {t("workspace.rebalance.submitBtn")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
