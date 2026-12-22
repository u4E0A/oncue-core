import { getActiveLocale } from "./store";
import type { SupportedLocale } from "./types";

function resolveLocale(explicit?: SupportedLocale): SupportedLocale {
  return explicit ?? getActiveLocale();
}

export function formatIntlDate(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  explicitLocale?: SupportedLocale
): string {
  const locale = resolveLocale(explicitLocale);
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatIntlNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  explicitLocale?: SupportedLocale
): string {
  const locale = resolveLocale(explicitLocale);
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
}

export function formatIntlCurrency(
  amountMajor: number,
  currencyCode: string,
  explicitLocale?: SupportedLocale
): string {
  const locale = resolveLocale(explicitLocale);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currencyCode.toUpperCase(),
    }).format(amountMajor);
  } catch {
    return `${currencyCode.toUpperCase()} ${amountMajor.toFixed(2)}`;
  }
}

export function formatIntlList(
  items: readonly string[],
  explicitLocale?: SupportedLocale,
  type: "conjunction" | "disjunction" | "unit" = "conjunction"
): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  const locale = resolveLocale(explicitLocale);
  if (typeof Intl !== "undefined" && typeof Intl.ListFormat === "function") {
    try {
      return new Intl.ListFormat(locale, { style: "short", type }).format(items);
    } catch {
      // fall through
    }
  }
  return items.join(locale === "zh-CN" ? "、" : ", ");
}

export function formatRelativeTime(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  explicitLocale?: SupportedLocale
): string {
  const locale = resolveLocale(explicitLocale);
  if (typeof Intl !== "undefined" && typeof Intl.RelativeTimeFormat === "function") {
    try {
      return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(value, unit);
    } catch {
      // fall through
    }
  }
  return `${value} ${unit}`;
}

export function pluralSelect(
  count: number,
  explicitLocale?: SupportedLocale
): Intl.LDMLPluralRule {
  const locale = resolveLocale(explicitLocale);
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return count === 1 && locale === "en" ? "one" : "other";
  }
}

export function formatLocaleDateTime(
  iso: string | null | undefined,
  options?: Intl.DateTimeFormatOptions,
  explicitLocale?: SupportedLocale
): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatIntlDate(
    d,
    options ?? {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
    explicitLocale
  );
}
