import { useState, type ReactNode } from "react";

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

export function InlineConfirm({
  confirming: controlledConfirming,
  onConfirmingChange,
  onConfirm,
  triggerLabel,
  confirmLabel,
  cancelLabel = "取消",
  promptText,
  disabled = false,
  busy = false,
  triggerIcon,
  confirmIcon,
  triggerAriaLabel,
  triggerTitle,
  triggerClassName = "rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#DC2626] hover:bg-[#FEF2F2] disabled:opacity-45",
  confirmClassName = "rounded-lg bg-[#DC2626] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#B91C1C] disabled:opacity-45",
  cancelClassName = "rounded-lg px-2 py-1 text-xs text-[#64748B] hover:bg-[#F1F5F9] disabled:opacity-45",
  promptClassName = "text-[11px] text-[#991B1B]",
  wrapperClassName = "",
  confirmWrapperClassName = "inline-flex items-center gap-1.5",
}: InlineConfirmProps) {
  const [internalConfirming, setInternalConfirming] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const isConfirming = controlledConfirming ?? internalConfirming;
  const isBusy = busy || localBusy;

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
      <div className={`${wrapperClassName} ${confirmWrapperClassName}`.trim()}>
        {promptText && <span className={promptClassName}>{promptText}</span>}
        <button
          type="button"
          disabled={disabled || isBusy}
          onClick={() => void handleConfirm()}
          className={confirmClassName}
        >
          {confirmIcon}
          {confirmLabel}
        </button>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => setConfirming(false)}
          className={cancelClassName}
        >
          {cancelLabel}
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
      className={`${wrapperClassName} ${triggerClassName}`.trim()}
    >
      {triggerIcon}
      {triggerLabel}
    </button>
  );
}
