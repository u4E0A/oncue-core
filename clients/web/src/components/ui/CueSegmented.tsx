import type { ReactNode } from "react";

export interface CueSegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface CueSegmentedProps<T extends string = string> {
  value: T;
  onValueChange: (val: T) => void;
  options: CueSegmentedOption<T>[];
  ariaLabel?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
}

export function CueSegmented<T extends string = string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  size = "md",
  disabled = false,
  className = "",
}: CueSegmentedProps<T>) {
  const itemPad = size === "sm" ? "px-2 py-1 text-[11px]" : "px-2.5 py-1.5 text-xs";

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-0.5 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-0.5 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => !disabled && onValueChange(opt.value)}
            className={`inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md transition-all disabled:cursor-not-allowed disabled:opacity-50 ${itemPad} ${
              active
                ? "bg-white font-medium text-[#0F172A] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                : "text-[#64748B] hover:text-[#0F172A]"
            }`}
          >
            {opt.icon && <span className="shrink-0">{opt.icon}</span>}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
