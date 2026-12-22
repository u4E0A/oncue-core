import { useT } from "../i18n";

const QUICK_DECLINE_REASON_KEYS = [
  "common.declineReason.conflict",
  "common.declineReason.deps",
  "common.declineReason.capacity",
] as const;

interface QuickDeclineFormProps {
  reason: string;
  onReasonChange: (value: string) => void;
  onSubmit: () => Promise<void> | void;
  onCancel?: () => void;
  busy?: boolean;
  title?: string;
  className?: string;
}

export function QuickDeclineForm({
  reason,
  onReasonChange,
  onSubmit,
  onCancel,
  busy = false,
  title,
  className = "flex flex-col gap-2 rounded-lg bg-[#FFF1F2]/75 px-3 py-2 text-xs",
}: QuickDeclineFormProps) {
  const { t } = useT();
  const quickReasons = QUICK_DECLINE_REASON_KEYS.map((key) => t(key));
  return (
    <div className={className}>
      {title && <div className="font-semibold text-[#9F1239]">{title}</div>}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-[#9F1239]">
          {t("inspector.neg.quickReasonLabel")}
        </span>
        {quickReasons.map((preset) => {
          const selected = reason === preset;
          return (
            <button
              key={preset}
              type="button"
              disabled={busy}
              onClick={() => onReasonChange(preset)}
              className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-45 ${
                selected
                  ? "border-[#BE123C] bg-[#FFE4E6] font-medium text-[#9F1239]"
                  : "border-[#FECACA] bg-white text-[#9F1239]/85 hover:bg-[#FFE4E6]/60"
              }`}
            >
              {preset}
            </button>
          );
        })}
      </div>
      {onCancel ? (
        <>
          <input
            type="text"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder={t("inspector.neg.reasonPlaceholder")}
            className="cue-field rounded-lg px-2.5 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="rounded-md px-2.5 py-1 text-[#64748B] hover:bg-white disabled:opacity-45"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onSubmit()}
              className="rounded-lg bg-[#BE123C] px-3 py-1 font-medium text-white hover:bg-[#9F1239] disabled:opacity-45"
            >
              {t("inspector.neg.confirmDecline")}
            </button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder={t("inspector.neg.reasonPlaceholder")}
            className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1 text-xs"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void onSubmit()}
            className="rounded-lg bg-[#BE123C] px-3 py-1 font-medium text-white hover:bg-[#9F1239] disabled:opacity-45"
          >
            {t("inspector.neg.confirmDecline")}
          </button>
        </div>
      )}
    </div>
  );
}
