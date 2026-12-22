export type SupportedLocale = "en" | "zh-CN";
export type LocalePreference = "system" | SupportedLocale;

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = ["en", "zh-CN"] as const;
export const DEFAULT_LOCALE: SupportedLocale = "en";

export const LOCALE_ENDONYMS: Record<SupportedLocale, string> = {
  en: "English",
  "zh-CN": "简体中文",
};

export type I18nNamespace =
  | "common"
  | "auth"
  | "workspace"
  | "inspector"
  | "notifications"
  | "settings"
  | "admin"
  | "billing";

export const CORE_NAMESPACES: readonly I18nNamespace[] = [
  "common",
  "auth",
  "workspace",
  "inspector",
  "notifications",
  "settings",
] as const;

export const OPTIONAL_NAMESPACES: readonly I18nNamespace[] = [
  "admin",
  "billing",
] as const;

export type NamespaceCatalog = Record<string, string>;

/** Extract `{param}` placeholder names from a message template literal. */
type ExtractParams<S extends string> =
  S extends `${string}{${infer Param}}${infer Rest}`
    ? Param | ExtractParams<Rest>
    : never;

/**
 * Compile-time guard verifying that a translated catalog has the exact same keys
 * and `{param}` placeholders as the canonical English catalog.
 */
export type AssertCatalogMatch<
  Base extends Record<string, string>,
  Target extends Record<keyof Base, string>,
> = {
  [K in keyof Base]: [ExtractParams<Base[K]>] extends [ExtractParams<Target[K]>]
    ? [ExtractParams<Target[K]>] extends [ExtractParams<Base[K]>]
      ? Target[K]
      : `Mismatched placeholders for key "${K & string}"`
    : `Mismatched placeholders for key "${K & string}"`;
};

export type ExactCatalogKeys<
  Base extends Record<string, string>,
  Target extends Record<string, string>,
> = Exclude<keyof Target, keyof Base> extends never ? Target : never;

export type TranslationParams = Record<string, string | number | boolean | null | undefined>;
export type ErrorLocalizer = (
  code: string,
  meta: Record<string, unknown>,
  locale: SupportedLocale
) => string | null;
