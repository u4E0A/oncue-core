import "@testing-library/jest-dom/vitest";
import { setCatalogSync } from "../src/i18n/registry";
import { useI18nStore } from "../src/i18n/store";
import commonEn from "../src/i18n/locales/en/common";
import authEn from "../src/i18n/locales/en/auth";
import workspaceEn from "../src/i18n/locales/en/workspace";
import inspectorEn from "../src/i18n/locales/en/inspector";
import notificationsEn from "../src/i18n/locales/en/notifications";
import settingsEn from "../src/i18n/locales/en/settings";
import adminEn from "../src/i18n/locales/en/admin";
import billingEn from "../src/i18n/locales/en/billing";
import commonZh from "../src/i18n/locales/zh-CN/common";
import authZh from "../src/i18n/locales/zh-CN/auth";
import workspaceZh from "../src/i18n/locales/zh-CN/workspace";
import inspectorZh from "../src/i18n/locales/zh-CN/inspector";
import notificationsZh from "../src/i18n/locales/zh-CN/notifications";
import settingsZh from "../src/i18n/locales/zh-CN/settings";
import adminZh from "../src/i18n/locales/zh-CN/admin";
import billingZh from "../src/i18n/locales/zh-CN/billing";

setCatalogSync("en", "common", commonEn);
setCatalogSync("en", "auth", authEn);
setCatalogSync("en", "workspace", workspaceEn);
setCatalogSync("en", "inspector", inspectorEn);
setCatalogSync("en", "notifications", notificationsEn);
setCatalogSync("en", "settings", settingsEn);
setCatalogSync("en", "admin", adminEn);
setCatalogSync("en", "billing", billingEn);

setCatalogSync("zh-CN", "common", commonZh);
setCatalogSync("zh-CN", "auth", authZh);
setCatalogSync("zh-CN", "workspace", workspaceZh);
setCatalogSync("zh-CN", "inspector", inspectorZh);
setCatalogSync("zh-CN", "notifications", notificationsZh);
setCatalogSync("zh-CN", "settings", settingsZh);
setCatalogSync("zh-CN", "admin", adminZh);
setCatalogSync("zh-CN", "billing", billingZh);

// Keep existing legacy test suites pinned to zh-CN baseline; i18n tests override explicitly.
useI18nStore.setState({ preference: "zh-CN", locale: "zh-CN", initialized: true, version: 1 });
document.documentElement.lang = "zh-CN";

if (typeof window.ResizeObserver === "undefined") {
  window.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
