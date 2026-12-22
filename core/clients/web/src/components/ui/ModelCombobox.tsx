import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown } from "lucide-react";
import { useT } from "../../i18n";

interface ModelComboboxProps {
  value: string;
  onChange: (nextValue: string) => void;
  models: string[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  inputClassName?: string;
}

export function ModelCombobox({
  value,
  onChange,
  models,
  placeholder,
  ariaLabel,
  disabled = false,
  inputClassName = "w-full rounded-md border border-[#D1D5DB] px-3 py-1.5 font-mono-num",
}: ModelComboboxProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState("");

  const filteredModels = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => m.toLowerCase().includes(q));
  }, [models, filterText]);

  return (
    <div className="relative mt-1 flex items-center">
      <input
        type="text"
        aria-label={ariaLabel}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${inputClassName} ${models.length > 0 ? "pr-8" : ""}`}
      />
      {models.length > 0 && (
        <Popover.Root
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) setFilterText("");
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label={
                ariaLabel
                  ? t("common.llm.modelSelectAria", { label: ariaLabel })
                  : t("common.llm.modelSelectFallbackAria")
              }
              disabled={disabled}
              className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A] disabled:opacity-40"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={6}
              className="z-[80] w-72 rounded-xl border border-[#E2E8F0] bg-white p-1.5 shadow-[0_12px_32px_rgba(15,23,42,0.12)]"
            >
              <div className="mb-1 px-1 pt-0.5">
                <input
                  type="text"
                  autoFocus
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder={t("common.llm.modelFilterPlaceholder")}
                  className="font-mono-num w-full rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] text-[#0F172A] outline-none focus:border-[#0E7490]"
                />
              </div>
              <div role="listbox" className="max-h-52 overflow-y-auto py-0.5">
                {filteredModels.length === 0 ? (
                  <div className="px-2.5 py-3 text-center text-[11px] text-[#94A3B8]">
                    {t("common.llm.modelNoMatch")}
                  </div>
                ) : (
                  filteredModels.map((m) => {
                    const selected = m === value;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onChange(m);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono-num text-[11px] transition-colors ${
                          selected
                            ? "bg-[#ECFEFF] font-medium text-[#0E7490]"
                            : "text-[#0F172A] hover:bg-[#F1F5F9]"
                        }`}
                      >
                        <span className="truncate">{m}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#0E7490]" />}
                      </button>
                    );
                  })
                )}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}
