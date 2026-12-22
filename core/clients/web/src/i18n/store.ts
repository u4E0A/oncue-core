import { create } from "zustand";
import {
  getActiveOptionalNamespaces,
  loadNamespaces,
  lookupMessage,
} from "./registry";
import {
  CORE_NAMESPACES,
  DEFAULT_LOCALE,
  type LocalePreference,
  type SupportedLocale,
  type TranslationParams,
} from "./types";

const LOCALE_STORAGE_KEY = "oncue_locale";

export function normalizeLocale(raw: string | null | undefined): SupportedLocale | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/_/g, "-").toLowerCase();
  if (!cleaned || cleaned === "*" || cleaned === "system" || cleaned === "default") {
    return null;
  }
  if (cleaned === "en" || cleaned.startsWith("en-")) {
    return "en";
  }
  // Map Simplified Chinese and (until zh-TW is added) Traditional Chinese to zh-CN.
  if (cleaned === "zh" || cleaned.startsWith("zh-")) {
    return "zh-CN";
  }
  return null;
}

export function detectSystemLocale(): SupportedLocale {
  if (typeof navigator !== "undefined") {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
    for (const tag of langs) {
      const normalized = normalizeLocale(tag);
      if (normalized) return normalized;
    }
  }
  return DEFAULT_LOCALE;
}

export function getStoredLocalePreference(): LocalePreference {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "system") return "system";
    const normalized = normalizeLocale(raw);
    if (normalized) return normalized;
  } catch {
    // ignore storage errors
  }
  return "system";
}

function saveLocalePreference(pref: LocalePreference): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, pref);
  } catch {
    // ignore storage quota errors
  }
}

export function resolveEffectiveLocale(pref: LocalePreference): SupportedLocale {
  if (pref === "system") return detectSystemLocale();
  return pref;
}

function applyHtmlLang(locale: SupportedLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

interface I18nState {
  preference: LocalePreference;
  locale: SupportedLocale;
  version: number;
  initialized: boolean;
}

const initialPref = getStoredLocalePreference();
const initialLocale = resolveEffectiveLocale(initialPref);

export const useI18nStore = create<I18nState>(() => ({
  preference: initialPref,
  locale: initialLocale,
  version: 0,
  initialized: false,
}));

export function bumpI18nVersion(): void {
  useI18nStore.setState((s) => ({ version: s.version + 1 }));
}

export function getActiveLocale(): SupportedLocale {
  return useI18nStore.getState().locale;
}

export function getLocalePreference(): LocalePreference {
  return useI18nStore.getState().preference;
}

export function getAcceptLanguage(): SupportedLocale {
  return useI18nStore.getState().locale;
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    if (!(key in params) || params[key] === undefined || params[key] === null) {
      return match;
    }
    return String(params[key]);
  });
}

export function translate(
  key: string,
  params?: TranslationParams,
  explicitLocale?: SupportedLocale
): string {
  const locale = explicitLocale ?? useI18nStore.getState().locale;
  const template = lookupMessage(locale, key, DEFAULT_LOCALE);
  if (template === undefined) return key;
  return interpolate(template, params);
}

export function translatePlural(
  key: string,
  count: number,
  params?: TranslationParams,
  explicitLocale?: SupportedLocale
): string {
  const locale = explicitLocale ?? useI18nStore.getState().locale;
  let rule: Intl.LDMLPluralRule = "other";
  try {
    rule = new Intl.PluralRules(locale).select(count);
  } catch {
    rule = count === 1 && locale === "en" ? "one" : "other";
  }
  const template =
    lookupMessage(locale, `${key}_${rule}`, DEFAULT_LOCALE) ??
    lookupMessage(locale, `${key}_other`, DEFAULT_LOCALE) ??
    key;
  return interpolate(template, { count, ...params });
}

export async function initI18n(options?: {
  forceLocale?: SupportedLocale;
}): Promise<SupportedLocale> {
  const pref = options?.forceLocale ?? getStoredLocalePreference();
  const locale = options?.forceLocale ?? resolveEffectiveLocale(pref);
  applyHtmlLang(locale);
  await loadNamespaces(locale, CORE_NAMESPACES);
  const optional = getActiveOptionalNamespaces();
  if (optional.length > 0) {
    await loadNamespaces(locale, optional);
  }
  useI18nStore.setState((s) => ({
    preference: pref,
    locale,
    initialized: true,
    version: s.version + 1,
  }));
  return locale;
}

export async function setLocalePreference(
  pref: LocalePreference,
  options?: { syncServer?: (effectiveLocale: SupportedLocale) => Promise<void> | void }
): Promise<SupportedLocale> {
  saveLocalePreference(pref);
  const nextLocale = resolveEffectiveLocale(pref);
  const optional = getActiveOptionalNamespaces();
  await loadNamespaces(nextLocale, [...CORE_NAMESPACES, ...optional]);
  applyHtmlLang(nextLocale);
  useI18nStore.setState((s) => ({
    preference: pref,
    locale: nextLocale,
    initialized: true,
    version: s.version + 1,
  }));
  if (options?.syncServer) {
    await options.syncServer(nextLocale);
  }
  return nextLocale;
}

export async function syncLocaleFromUserPreference(
  serverLocale: string | null | undefined
): Promise<void> {
  const pref = getStoredLocalePreference();
  if (pref !== "system") return;
  const normalized = normalizeLocale(serverLocale);
  if (!normalized || normalized === getActiveLocale()) return;
  const optional = getActiveOptionalNamespaces();
  await loadNamespaces(normalized, [...CORE_NAMESPACES, ...optional]);
  applyHtmlLang(normalized);
  useI18nStore.setState((s) => ({
    locale: normalized,
    initialized: true,
    version: s.version + 1,
  }));
}
