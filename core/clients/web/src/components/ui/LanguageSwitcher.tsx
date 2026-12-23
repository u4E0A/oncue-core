import { Globe } from "lucide-react";
import {
  LOCALE_ENDONYMS,
  SUPPORTED_LOCALES,
  type LocalePreference,
  type SupportedLocale,
  useLocale,
  useT,
} from "../../i18n";
import { CueSelect, type CueSelectOption } from "./CueSelect";

interface LanguageSwitcherProps {
  variant?: "compact" | "segmented" | "select";
  align?: "start" | "end";
  onLocaleSynced?: (effectiveLocale: SupportedLocale) => Promise<void> | void;
  className?: string;
}

export function LanguageSwitcher({
  variant = "compact",
  align = "end",
  onLocaleSynced,
  className = "",
}: LanguageSwitcherProps) {
  const { preference, locale, setPreference } = useLocale();
  const { t } = useT();

  const handleChange = (next: LocalePreference) => {
    void setPreference(next, onLocaleSynced ? { syncServer: onLocaleSynced } : undefined);
  };

  if (variant === "select") {
    const options: CueSelectOption<LocalePreference>[] = [
      {
        value: "system",
        label: `${t("common.language.system")} (${LOCALE_ENDONYMS[locale]})`,
      },
      ...SUPPORTED_LOCALES.map((code) => ({
        value: code,
        label: LOCALE_ENDONYMS[code],
      })),
    ];
    return (
      <CueSelect<LocalePreference>
        ariaLabel={t("common.language.label")}
        value={preference}
        onValueChange={handleChange}
        leadingIcon={<Globe className="h-3.5 w-3.5" aria-hidden="true" />}
        size="md"
        variant="field"
        align={align}
        className={`min-w-[180px] ${className}`.trim()}
        options={options}
      />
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

  const options: CueSelectOption<LocalePreference>[] = [
    {
      value: "system",
      label: t("common.language.systemShort"),
      description: `${t("common.language.system")} (${LOCALE_ENDONYMS[locale]})`,
    },
    ...SUPPORTED_LOCALES.map((code) => ({
      value: code,
      label: LOCALE_ENDONYMS[code],
    })),
  ];

  return (
    <CueSelect<LocalePreference>
      ariaLabel={t("common.language.label")}
      value={preference}
      onValueChange={handleChange}
      leadingIcon={<Globe className="h-3.5 w-3.5" aria-hidden="true" />}
      size="sm"
      variant="field"
      align={align}
      className={className}
      options={options}
    />
  );
}
