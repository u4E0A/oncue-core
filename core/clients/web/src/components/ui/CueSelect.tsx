import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown } from "lucide-react";
import { useT } from "../../i18n";

export interface CueSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  dotColor?: string;
  avatarText?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

interface CueSelectProps<T extends string = string> {
  value: T;
  onValueChange: (val: T) => void;
  options: CueSelectOption<T>[];
  placeholder?: string;
  ariaLabel?: string;
  leadingIcon?: ReactNode;
  size?: "sm" | "md";
  variant?: "field" | "subtle" | "warning";
  disabled?: boolean;
  className?: string;
  align?: "start" | "end";
}

export function CueSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  leadingIcon,
  size = "md",
  variant = "field",
  disabled = false,
  className = "",
  align = "start",
}: CueSelectProps<T>) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : undefined;
  const [activeIdx, setActiveIdx] = useState(() => (selectedIdx >= 0 ? selectedIdx : 0));

  useEffect(() => {
    if (open) {
      setActiveIdx(selectedIdx >= 0 ? selectedIdx : 0);
    }
  }, [open, selectedIdx]);

  const moveActive = (delta: 1 | -1) => {
    if (options.length === 0) return;
    let next = activeIdx;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setActiveIdx(next);
        return;
      }
    }
  };

  const commitOption = (opt: CueSelectOption<T> | undefined) => {
    if (!opt || opt.disabled) return;
    onValueChange(opt.value);
    setOpen(false);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveActive(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveActive(-1);
    } else if ((e.key === "Enter" || e.key === " ") && open) {
      e.preventDefault();
      commitOption(options[activeIdx]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const sizeCls =
    size === "sm"
      ? "h-7 gap-1.5 rounded-lg px-2 text-xs"
      : "min-h-9 gap-2 rounded-lg px-2.5 py-1.5 text-xs";

  const variantCls =
    variant === "warning"
      ? "border border-dashed border-[#F59E0B] bg-[#FFFBEB] text-[#B45309] hover:border-[#D97706]"
      : variant === "subtle"
        ? "border border-[#E2E8F0] bg-[#F1F5F9] text-[#0F172A] hover:border-[#CBD5E1] hover:bg-[#E2E8F0]/60"
        : "cue-field";

  return (
    <Popover.Root open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={ariaLabel}
          disabled={disabled}
          onKeyDown={handleKeyDown}
          className={`inline-flex items-center justify-between font-normal outline-none transition-all disabled:cursor-not-allowed disabled:opacity-55 ${sizeCls} ${variantCls} ${className}`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {leadingIcon && <span className="shrink-0 text-[#64748B]">{leadingIcon}</span>}
            {selected?.dotColor && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: selected.dotColor }}
              />
            )}
            {selected?.avatarText && (
              <span
                aria-hidden="true"
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#E2E8F0] text-[9px] font-semibold text-[#0F172A]"
              >
                {selected.avatarText}
              </span>
            )}
            {selected?.icon && <span className="shrink-0 text-[#475569]">{selected.icon}</span>}
            <span className={`truncate ${selected ? "text-[#0F172A]" : "text-[#94A3B8]"}`}>
              {selected ? selected.label : (placeholder ?? t("common.action.selectPlaceholder"))}
            </span>
            {selected?.badge && (
              <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.2 text-[10px] text-[#64748B]">
                {selected.badge}
              </span>
            )}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-[#64748B] transition-transform duration-150 ${
              open ? "rotate-180 text-[#0E7490]" : ""
            }`}
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={5}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="pointer-events-auto z-[90] min-w-[max(var(--radix-popover-trigger-width),168px)] max-w-[320px] max-h-64 overflow-y-auto rounded-xl border border-[#CBD5E1] bg-white p-1.5 shadow-[0_12px_32px_rgba(15,23,42,0.13),0_2px_6px_rgba(15,23,42,0.06)] outline-none"
        >
          <div role="listbox" aria-label={ariaLabel} className="flex flex-col gap-0.5">
            {options.length === 0 ? (
              <div className="px-2.5 py-2 text-center text-[11px] text-[#94A3B8]">{t("common.action.noOptions")}</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === activeIdx;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => commitOption(opt)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      isSelected
                        ? "bg-[#ECFEFF]/90 font-medium text-[#0E7490]"
                        : isHighlighted
                          ? "bg-[#F1F5F9] text-[#0F172A]"
                          : "text-[#0F172A] hover:bg-[#F1F5F9]"
                    }`}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {opt.dotColor && (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: opt.dotColor }}
                        />
                      )}
                      {opt.avatarText && (
                        <span
                          aria-hidden="true"
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[10px] font-semibold text-[#334155]"
                        >
                          {opt.avatarText}
                        </span>
                      )}
                      {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate">{opt.label}</span>
                          {opt.badge && (
                            <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.2 text-[10px] font-normal text-[#64748B]">
                              {opt.badge}
                            </span>
                          )}
                        </span>
                        {opt.description && (
                          <span className="block truncate text-[10px] font-normal text-[#64748B]">
                            {opt.description}
                          </span>
                        )}
                      </span>
                    </span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#0E7490]" />}
                  </button>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
