import { useCallback } from "react";
import {
  bumpI18nVersion,
  getAcceptLanguage,
  getActiveLocale,
  getLocalePreference,
  initI18n,
  normalizeLocale,
  setLocalePreference,
  syncLocaleFromUserPreference,
  translate,
  translatePlural,
  useI18nStore,
} from "./store";
import {
  loadNamespace,
  loadNamespaces,
  registerErrorLocalizer,
  runErrorLocalizers,
  setCatalogSync,
} from "./registry";
import type { I18nNamespace, LocalePreference, SupportedLocale, TranslationParams } from "./types";

export {
  DEFAULT_LOCALE,
  LOCALE_ENDONYMS,
  SUPPORTED_LOCALES,
  type I18nNamespace,
  type LocalePreference,
  type SupportedLocale,
  type TranslationParams,
} from "./types";
export {
  formatIntlCurrency,
  formatIntlDate,
  formatIntlList,
  formatIntlNumber,
  formatLocaleDateTime,
  formatRelativeTime,
  pluralSelect,
} from "./format";
export {
  bumpI18nVersion,
  getAcceptLanguage,
  getActiveLocale,
  getLocalePreference,
  initI18n,
  loadNamespace,
  loadNamespaces,
  normalizeLocale,
  registerErrorLocalizer,
  runErrorLocalizers,
  setCatalogSync,
  setLocalePreference,
  syncLocaleFromUserPreference,
  translate as t,
  translatePlural as tPlural,
};

export function useLocale(): {
  locale: SupportedLocale;
  preference: LocalePreference;
  setPreference: (
    pref: LocalePreference,
    options?: { syncServer?: (effectiveLocale: SupportedLocale) => Promise<void> | void }
  ) => Promise<SupportedLocale>;
} {
  const locale = useI18nStore((s) => s.locale);
  const preference = useI18nStore((s) => s.preference);
  return {
    locale,
    preference,
    setPreference: setLocalePreference,
  };
}

export function useT(): {
  t: (key: string, params?: TranslationParams) => string;
  tPlural: (key: string, count: number, params?: TranslationParams) => string;
  locale: SupportedLocale;
} {
  const locale = useI18nStore((s) => s.locale);
  useI18nStore((s) => s.version);
  const tFn = useCallback(
    (key: string, params?: TranslationParams) => translate(key, params, locale),
    [locale]
  );
  const tPluralFn = useCallback(
    (key: string, count: number, params?: TranslationParams) =>
      translatePlural(key, count, params, locale),
    [locale]
  );
  return { t: tFn, tPlural: tPluralFn, locale };
}

export async function ensureOptionalNamespace(namespace: I18nNamespace): Promise<void> {
  const locale = getActiveLocale();
  await loadNamespace(locale, namespace, { optional: true });
  bumpI18nVersion();
}
