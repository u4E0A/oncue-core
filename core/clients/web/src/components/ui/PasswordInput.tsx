import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useT } from "../../i18n";

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  showLabel?: string;
  hideLabel?: string;
  error?: boolean;
}

export function PasswordInput({
  showLabel,
  hideLabel,
  error = false,
  className,
  ...inputProps
}: PasswordInputProps) {
  const { t } = useT();
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative mt-1">
      <input
        {...inputProps}
        type={visible ? "text" : "password"}
        className={
          className ??
          `w-full rounded-lg border py-2 pl-3 pr-9 text-sm text-[#0F172A] outline-none ${
            error
              ? "border-[#DC2626] focus:border-[#DC2626]"
              : "border-[#E2E8F0] focus:border-[#0E7490]"
          }`
        }
      />
      <button
        type="button"
        aria-label={visible ? (hideLabel ?? t("common.password.hide")) : (showLabel ?? t("common.password.show"))}
        onClick={() => setVisible((v) => !v)}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#0F172A]"
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}
