import * as Switch from "@radix-ui/react-switch";

interface CueSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  size?: "sm" | "md";
  tone?: "brand" | "ink";
  className?: string;
}

export function CueSwitch({
  checked,
  onCheckedChange,
  disabled = false,
  ariaLabel,
  id,
  size = "md",
  tone = "brand",
  className = "",
}: CueSwitchProps) {
  const trackSize = size === "sm" ? "h-4 w-7" : "h-5 w-9";
  const thumbSize = size === "sm" ? "h-3 w-3" : "h-4 w-4";
  const thumbOffset =
    size === "sm"
      ? "translate-x-0.5 data-[state=checked]:translate-x-3.5"
      : "translate-x-0.5 data-[state=checked]:translate-x-4.5";
  const trackColor =
    tone === "ink"
      ? "bg-[#D1D5DB] data-[state=checked]:bg-[#111827] dark:bg-[#334155] dark:data-[state=checked]:bg-[#0E7490]"
      : "bg-[#CBD5E1] data-[state=checked]:bg-[#0E7490] dark:bg-[#334155]";

  return (
    <Switch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0E7490] disabled:cursor-not-allowed disabled:opacity-45 ${trackSize} ${trackColor} ${className}`}
    >
      <Switch.Thumb
        className={`pointer-events-none block rounded-full bg-white shadow-2xs transition-transform ${thumbSize} ${thumbOffset}`}
      />
    </Switch.Root>
  );
}
