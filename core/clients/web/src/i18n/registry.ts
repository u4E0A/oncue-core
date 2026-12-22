import type {
  ErrorLocalizer,
  I18nNamespace,
  NamespaceCatalog,
  SupportedLocale,
} from "./types";

type Loader = () => Promise<{ default: NamespaceCatalog }>;

const LOADERS: Record<SupportedLocale, Record<I18nNamespace, Loader>> = {
  en: {
    common: () => import("./locales/en/common"),
    auth: () => import("./locales/en/auth"),
    workspace: () => import("./locales/en/workspace"),
    inspector: () => import("./locales/en/inspector"),
    notifications: () => import("./locales/en/notifications"),
    settings: () => import("./locales/en/settings"),
    admin: () => import("./locales/en/admin"),
    billing: () => import("./locales/en/billing"),
  },
  "zh-CN": {
    common: () => import("./locales/zh-CN/common"),
    auth: () => import("./locales/zh-CN/auth"),
    workspace: () => import("./locales/zh-CN/workspace"),
    inspector: () => import("./locales/zh-CN/inspector"),
    notifications: () => import("./locales/zh-CN/notifications"),
    settings: () => import("./locales/zh-CN/settings"),
    admin: () => import("./locales/zh-CN/admin"),
    billing: () => import("./locales/zh-CN/billing"),
  },
};

const loadedCatalogs: Record<SupportedLocale, Partial<Record<I18nNamespace, NamespaceCatalog>>> = {
  en: {},
  "zh-CN": {},
};

const inflight = new Map<string, Promise<NamespaceCatalog>>();
const activeOptionalNamespaces = new Set<I18nNamespace>();
const errorLocalizers = new Set<ErrorLocalizer>();

export function registerErrorLocalizer(fn: ErrorLocalizer): () => void {
  errorLocalizers.add(fn);
  return () => {
    errorLocalizers.delete(fn);
  };
}

export function runErrorLocalizers(
  code: string,
  meta: Record<string, unknown>,
  locale: SupportedLocale
): string | null {
  for (const fn of errorLocalizers) {
    const result = fn(code, meta, locale);
    if (result) return result;
  }
  return null;
}

export function setCatalogSync(
  locale: SupportedLocale,
  namespace: I18nNamespace,
  catalog: NamespaceCatalog
): void {
  loadedCatalogs[locale][namespace] = catalog;
}

export function getLoadedCatalog(
  locale: SupportedLocale,
  namespace: I18nNamespace
): NamespaceCatalog | undefined {
  return loadedCatalogs[locale][namespace];
}

export function isNamespaceLoaded(
  locale: SupportedLocale,
  namespace: I18nNamespace
): boolean {
  return Boolean(loadedCatalogs[locale][namespace]);
}

export function getActiveOptionalNamespaces(): I18nNamespace[] {
  return Array.from(activeOptionalNamespaces);
}

export async function loadNamespace(
  locale: SupportedLocale,
  namespace: I18nNamespace,
  options?: { optional?: boolean }
): Promise<NamespaceCatalog> {
  if (options?.optional) {
    activeOptionalNamespaces.add(namespace);
  }
  const existing = loadedCatalogs[locale][namespace];
  if (existing) return existing;

  const cacheKey = `${locale}:${namespace}`;
  const pending = inflight.get(cacheKey);
  if (pending) return pending;

  const promise = LOADERS[locale][namespace]().then((mod) => {
    loadedCatalogs[locale][namespace] = mod.default;
    inflight.delete(cacheKey);
    return mod.default;
  });
  inflight.set(cacheKey, promise);
  return promise;
}

export async function loadNamespaces(
  locale: SupportedLocale,
  namespaces: readonly I18nNamespace[],
  options?: { optional?: boolean }
): Promise<void> {
  await Promise.all(
    namespaces.map((ns) => loadNamespace(locale, ns, options))
  );
}

export function lookupMessage(
  locale: SupportedLocale,
  key: string,
  fallbackLocale: SupportedLocale = "en"
): string | undefined {
  const dotIdx = key.indexOf(".");
  if (dotIdx > 0) {
    const maybeNs = key.slice(0, dotIdx) as I18nNamespace;
    const nsDict = loadedCatalogs[locale][maybeNs];
    if (nsDict && key in nsDict) return nsDict[key];
    const fbNsDict = loadedCatalogs[fallbackLocale][maybeNs];
    if (fbNsDict && key in fbNsDict) return fbNsDict[key];
  }
  for (const dict of Object.values(loadedCatalogs[locale])) {
    if (dict && key in dict) return dict[key];
  }
  if (fallbackLocale !== locale) {
    for (const dict of Object.values(loadedCatalogs[fallbackLocale])) {
      if (dict && key in dict) return dict[key];
    }
  }
  return undefined;
}
