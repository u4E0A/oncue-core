import { Globe } from "lucide-react";
import {
  LOCALE_ENDONYMS,
  SUPPORTED_LOCALES,
  type LocalePreference,
  type SupportedLocale,
  useLocale,
  useT,
} from "../../i18n";

interface LanguageSwitcherProps {
  variant?: "compact" | "segmented" | "select";
  onLocaleSynced?: (effectiveLocale: SupportedLocale) => Promise<void> | void;
  className?: string;
}

export function LanguageSwitcher({
  variant = "compact",
  onLocaleSynced,
  className = "",
}: LanguageSwitcherProps) {
  const { preference, locale, setPreference } = useLocale();
  const { t } = useT();

  const handleChange = (next: LocalePreference) => {
    void setPreference(next, onLocaleSynced ? { syncServer: onLocaleSynced } : undefined);
  };

  if (variant === "select") {
    return (
      <select
        aria-label={t("common.language.label")}
        value={preference}
        onChange={(e) => handleChange(e.target.value as LocalePreference)}
        className={`rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs text-[#0F172A] outline-none focus:border-[#0E7490] ${className}`}
      >
        <option value="system">
          {t("common.language.system")} ({LOCALE_ENDONYMS[locale]})
        </option>
        {SUPPORTED_LOCALES.map((code) => (
          <option key={code} value={code}>
            {LOCALE_ENDONYMS[code]}
          </option>
        ))}
      </select>
    );
  }

  if (variant === "segmented") {
    const items: Array<{ id: LocalePreference; label: string }> = [
      { id: "system", label: t("common.language.systemShort") },
      ...SUPPORTED_LOCALES.map((code) => ({ id: code, label: LOCALE_ENDONYMS[code] })),
    ];
    return (
      <div
        role="group"
        aria-label={t("common.language.label")}
        className={`grid grid-cols-3 gap-1 rounded-lg bg-[#F1F5F9] p-0.5 text-[11px] ${className}`}
      >
        {items.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => handleChange(opt.id)}
            className={`truncate rounded-md px-1 py-1 font-medium transition-colors ${
              preference === opt.id
                ? "bg-white text-[#0F172A] shadow-2xs"
                : "text-[#64748B] hover:text-[#0F172A]"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <label
      className={`inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] text-[#475569] transition-colors hover:border-[#CBD5E1] hover:text-[#0F172A] ${className}`}
    >
      <Globe className="h-3.5 w-3.5 shrink-0 text-[#64748B]" aria-hidden="true" />
      <select
        aria-label={t("common.language.label")}
        value={preference}
        onChange={(e) => handleChange(e.target.value as LocalePreference)}
        className="cursor-pointer bg-transparent text-[11px] font-medium outline-none"
      >
        <option value="system">{t("common.language.systemShort")}</option>
        {SUPPORTED_LOCALES.map((code) => (
          <option key={code} value={code}>
            {LOCALE_ENDONYMS[code]}
          </option>
        ))}
      </select>
    </label>
  );
}
