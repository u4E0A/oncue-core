import { useState, type ReactNode } from "react";
import { useT } from "../../i18n";

type ConfirmTone = "danger" | "amber" | "neutral";
type ConfirmSize = "xs" | "sm";
type ConfirmVariant = "button" | "banner" | "icon";

interface InlineConfirmProps {
  confirming?: boolean;
  onConfirmingChange?: (next: boolean) => void;
  onConfirm: () => Promise<boolean | void> | boolean | void;
  triggerLabel: string;
  confirmLabel: string;
  cancelLabel?: string;
  promptText?: string;
  disabled?: boolean;
  busy?: boolean;
  tone?: ConfirmTone;
  size?: ConfirmSize;
  variant?: ConfirmVariant;
  triggerIcon?: ReactNode;
  confirmIcon?: ReactNode;
  triggerAriaLabel?: string;
  triggerTitle?: string;
  triggerClassName?: string;
  confirmClassName?: string;
  cancelClassName?: string;
  promptClassName?: string;
  wrapperClassName?: string;
  confirmWrapperClassName?: string;
}

const TRIGGER_PRESETS: Record<ConfirmTone, Record<ConfirmSize, string>> = {
  danger: {
    xs: "rounded border border-[#FECACA] bg-white px-2 py-0.5 text-[11px] font-medium text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45",
    sm: "rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45",
  },
  amber: {
    xs: "rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-45",
    sm: "inline-flex items-center gap-1 rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 text-xs font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-45",
  },
  neutral: {
    xs: "rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#111827] hover:bg-[#F3F4F6] disabled:opacity-45",
    sm: "inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-45",
  },
};

const CONFIRM_PRESETS: Record<ConfirmTone, Record<ConfirmSize, string>> = {
  danger: {
    xs: "rounded bg-[#DC2626] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45",
    sm: "rounded-lg bg-[#DC2626] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45",
  },
  amber: {
    xs: "rounded bg-[#B45309] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#92400E] disabled:opacity-45",
    sm: "rounded-md bg-[#B45309] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#92400E] disabled:opacity-45",
  },
  neutral: {
    xs: "rounded bg-[#111827] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#1F2937] disabled:opacity-45",
    sm: "rounded-md bg-[#111827] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1F2937] disabled:opacity-45",
  },
};

const CANCEL_PRESETS: Record<ConfirmTone, Record<ConfirmSize, string>> = {
  danger: {
    xs: "rounded px-1.5 py-0.5 text-[10px] text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-45",
    sm: "rounded-lg px-2 py-1 text-xs text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-45",
  },
  amber: {
    xs: "rounded px-1.5 py-0.5 text-[11px] text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-45",
    sm: "rounded-md px-2 py-1 text-xs text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-45",
  },
  neutral: {
    xs: "rounded px-1.5 py-1 text-[11px] text-[#6B7280] hover:bg-white disabled:opacity-45",
    sm: "rounded-md px-2 py-1 text-xs text-[#6B7280] hover:bg-[#F3F4F6] disabled:opacity-45",
  },
};

const PROMPT_PRESETS: Record<ConfirmTone, string> = {
  danger: "text-[11px] text-[#991B1B]",
  amber: "text-[11px] text-[#78350F]",
  neutral: "text-[11px] text-[#374151]",
};

const BANNER_WRAPPERS: Record<ConfirmTone, string> = {
  danger:
    "inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1",
  amber:
    "inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1",
  neutral:
    "inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-2.5 py-1",
};

export function InlineConfirm({
  confirming: controlledConfirming,
  onConfirmingChange,
  onConfirm,
  triggerLabel,
  confirmLabel,
  cancelLabel,
  promptText,
  disabled = false,
  busy = false,
  tone = "danger",
  size = "sm",
  variant = "button",
  triggerIcon,
  confirmIcon,
  triggerAriaLabel,
  triggerTitle,
  triggerClassName,
  confirmClassName,
  cancelClassName,
  promptClassName,
  wrapperClassName = "",
  confirmWrapperClassName,
}: InlineConfirmProps) {
  const { t } = useT();
  const [internalConfirming, setInternalConfirming] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const isConfirming = controlledConfirming ?? internalConfirming;
  const isBusy = busy || localBusy;

  const resolvedTriggerClass =
    triggerClassName ??
    (variant === "icon"
      ? "rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-40"
      : TRIGGER_PRESETS[tone][size]);
  const resolvedConfirmClass = confirmClassName ?? CONFIRM_PRESETS[tone][size];
  const resolvedCancelClass = cancelClassName ?? CANCEL_PRESETS[tone][size];
  const resolvedPromptClass = promptClassName ?? PROMPT_PRESETS[tone];
  const resolvedConfirmWrapper =
    confirmWrapperClassName ??
    (variant === "banner" ? BANNER_WRAPPERS[tone] : "inline-flex items-center gap-1.5");

  const setConfirming = (next: boolean) => {
    if (controlledConfirming === undefined) {
      setInternalConfirming(next);
    }
    onConfirmingChange?.(next);
  };

  const handleConfirm = async () => {
    if (isBusy || disabled) return;
    setLocalBusy(true);
    try {
      const result = await onConfirm();
      if (result !== false) {
        setConfirming(false);
      }
    } finally {
      setLocalBusy(false);
    }
  };

  if (isConfirming) {
    return (
      <div className={`${wrapperClassName} ${resolvedConfirmWrapper}`.trim()}>
        {promptText && <span className={resolvedPromptClass}>{promptText}</span>}
        <button
          type="button"
          disabled={disabled || isBusy}
          onClick={() => void handleConfirm()}
          className={resolvedConfirmClass}
        >
          {confirmIcon}
          {confirmLabel}
        </button>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => setConfirming(false)}
          className={resolvedCancelClass}
        >
          {cancelLabel ?? t("common.action.cancel")}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      aria-label={triggerAriaLabel}
      title={triggerTitle}
      disabled={disabled || isBusy}
      onClick={() => setConfirming(true)}
      className={`${wrapperClassName} ${resolvedTriggerClass}`.trim()}
    >
      {triggerIcon}
      {triggerLabel}
    </button>
  );
}
