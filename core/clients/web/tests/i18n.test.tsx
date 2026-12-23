import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen } from "../src/components/AuthScreen";
import { Composer } from "../src/components/Composer";
import { LanguageSwitcher } from "../src/components/ui/LanguageSwitcher";
import {
  DEFAULT_LOCALE,
  ensureOptionalNamespace,
  formatIntlCurrency,
  formatIntlDate,
  formatIntlList,
  getAcceptLanguage,
  getActiveLocale,
  normalizeLocale,
  setLocalePreference,
  t,
  tPlural,
} from "../src/i18n";
import { detectSystemLocale, useI18nStore } from "../src/i18n/store";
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
import { adminApi } from "../src/lib/adminApi";
import { api, ApiProblemError } from "../src/lib/api";
import { billingApi } from "../src/lib/billingApi";
import { validateTaskFields } from "../src/lib/taskValidation";
import type { RunRecord, Scope, ScopeMember } from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

const CATALOG_PAIRS: Array<[string, Record<string, string>, Record<string, string>]> = [
  ["common", commonEn, commonZh],
  ["auth", authEn, authZh],
  ["workspace", workspaceEn, workspaceZh],
  ["inspector", inspectorEn, inspectorZh],
  ["notifications", notificationsEn, notificationsZh],
  ["settings", settingsEn, settingsZh],
  ["admin", adminEn, adminZh],
  ["billing", billingEn, billingZh],
];

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;
const FORBIDDEN_EN_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\u2026]/;

function extractPlaceholders(value: string): string[] {
  return [...new Set([...value.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))].sort();
}

const SCOPES: Scope[] = [
  {
    scope_id: "default",
    name: "Core Team",
    parent_scope_id: null,
    liaison_user_id: "u_me",
    accent_color: "#0E7490",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: "SHARED",
    version: 1,
  },
];

const MEMBERS: Record<string, ScopeMember[]> = {
  default: [
    {
      scope_id: "default",
      user_id: "u_me",
      display_name: "Alex",
      unique_aliases: ["alex"],
      status: "ACTIVE",
      role: "OWNER",
    },
  ],
};

describe("Web i18n architecture and English mode", () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(window.navigator, "languages");

  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ activeNav: "me", targetScope: "default", toasts: [] });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    cleanup();
    if (originalLanguages) {
      Object.defineProperty(window.navigator, "languages", originalLanguages);
    }
    localStorage.clear();
    useI18nStore.setState({ preference: "zh-CN", locale: "zh-CN", initialized: true, version: 1 });
    document.documentElement.lang = "zh-CN";
  });

  it("enforces exact key/placeholder parity and keeps English catalogs free of CJK/fullwidth chars", () => {
    for (const [ns, en, zh] of CATALOG_PAIRS) {
      const enKeys = Object.keys(en).sort();
      const zhKeys = Object.keys(zh).sort();
      expect(zhKeys, `${ns} catalog keys`).toEqual(enKeys);
      for (const key of enKeys) {
        expect(extractPlaceholders(zh[key]), `${ns}:${key} placeholders`).toEqual(
          extractPlaceholders(en[key])
        );
        expect(
          FORBIDDEN_EN_CHAR_RE.test(en[key]),
          `${ns}:${key} contains forbidden CJK/fullwidth char: ${en[key]}`
        ).toBe(false);
      }
    }
  });

  it("normalizes locales, auto-detects ordered navigator.languages, and defaults fallback to en", () => {
    expect(DEFAULT_LOCALE).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("zh_CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("fr-FR")).toBeNull();

    Object.defineProperty(window.navigator, "languages", {
      configurable: true,
      value: ["fr-FR", "de-DE"],
    });
    expect(detectSystemLocale()).toBe("en");

    Object.defineProperty(window.navigator, "languages", {
      configurable: true,
      value: ["ja-JP", "zh-CN", "en-US"],
    });
    expect(detectSystemLocale()).toBe("zh-CN");
  });

  it("switches locale without reload, persists preference, updates html[lang], and triggers sync callback", async () => {
    const syncSpy = vi.fn(async () => {});
    const { unmount } = render(<LanguageSwitcher variant="compact" onLocaleSynced={syncSpy} />);
    const compactTrigger = screen.getByRole("combobox", { name: /语言|Language/ });
    expect(compactTrigger).toHaveAttribute("aria-haspopup", "listbox");
    fireEvent.click(compactTrigger);
    await screen.findByRole("listbox", { name: /语言|Language/ });
    fireEvent.click(screen.getByRole("option", { name: "English" }));
    await waitFor(() => expect(syncSpy).toHaveBeenCalledWith("en"));
    unmount();

    const { unmount: unmountSelect } = render(<LanguageSwitcher variant="select" />);
    const selectTrigger = screen.getByRole("combobox", { name: /语言|Language/ });
    expect(selectTrigger).toHaveAttribute("aria-haspopup", "listbox");
    unmountSelect();

    await setLocalePreference("zh-CN");
    render(<AuthScreen initialized={true} onAuthenticated={vi.fn()} />);

    expect(screen.getByText("团队协作与日程协调系统")).toBeInTheDocument();

    const authTrigger = screen.getByRole("combobox", { name: /语言|Language/ });
    fireEvent.click(authTrigger);
    await screen.findByRole("listbox", { name: /语言|Language/ });
    fireEvent.click(screen.getByRole("option", { name: "English" }));

    await waitFor(() => {
      expect(getActiveLocale()).toBe("en");
      expect(document.documentElement.lang).toBe("en");
      expect(localStorage.getItem("oncue_locale")).toBe("en");
      expect(screen.getByText("Team scheduling and coordination")).toBeInTheDocument();
    });
  });

  it("propagates Accept-Language header across core, admin, and billing API clients", async () => {
    await setLocalePreference("en");
    expect(getAcceptLanguage()).toBe("en");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ items: [], total: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await api.listNotifications();
    await adminApi.listUsers("", "all");
    await billingApi.listOrders();

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    for (const call of fetchSpy.mock.calls) {
      const headers = new Headers(call[1]?.headers);
      expect(headers.get("Accept-Language")).toBe("en");
    }
  });

  it("localizes structured errors code+meta first and validates width limits in English", async () => {
    await setLocalePreference("en");
    await ensureOptionalNamespace("billing");

    expect(
      new ApiProblemError(429, "RATE_LIMITED", "中文服务端文本", { retry_after_seconds: 25 })
        .userMessage
    ).toBe("Too many requests. Try again in 25s.");
    expect(
      new ApiProblemError(413, "INPUT_TOO_LARGE", "", { max_chunks: 10 }).userMessage
    ).toBe("Input exceeds the 10-chunk limit. Split it and try again.");
    expect(
      new ApiProblemError(409, "VERSION_CONFLICT", "中文冲突").userMessage
    ).toBe("This item changed elsewhere. Refresh and try again.");
    expect(
      new ApiProblemError(400, "PAYMENT_CHANNEL_DISABLED", "中文渠道禁用").userMessage
    ).toBe("This payment method is disabled or incomplete. Choose another method.");
    expect(
      new ApiProblemError(418, "UNKNOWN_FUTURE_CODE", "Raw server detail").userMessage
    ).toBe("Raw server detail");

    const widthErr = validateTaskFields({ title: "A".repeat(31) });
    expect(widthErr).toBe("Up to 30 characters.");
    expect(widthErr?.toLowerCase()).not.toContain("chinese");
  });

  it("formats dates, lists, currencies, and singular/plural counts with Intl", async () => {
    await setLocalePreference("en");
    expect(tPlural("admin.overview.scopesCount", 1)).toBe("1 workspace");
    expect(tPlural("admin.overview.scopesCount", 3)).toBe("3 workspaces");
    expect(tPlural("admin.audit.count", 1)).toBe("1 record");
    expect(tPlural("admin.audit.count", 2)).toBe("2 records");
    expect(formatIntlList(["Alpha", "Beta"], "en")).toBe("Alpha & Beta");
    expect(formatIntlList(["甲", "乙"], "zh-CN")).toBe("甲和乙");
    expect(formatIntlCurrency(19.9, "USD", "en")).toContain("19.90");
    expect(formatIntlDate(new Date("2026-06-15T10:30:00Z"), { month: "short" }, "en")).toBe("Jun");
    expect(t("common.language.system")).toBe("Follow System");
  });

  it("keeps bilingual slash commands working in English mode", async () => {
    await setLocalePreference("en");
    const ingestSpy = vi.spyOn(api, "ingest").mockResolvedValue({
      run: {
        run_id: "run_1",
        graph_name: "ingest",
        scope_id: "default",
        status: "COMPLETED",
        stage: "done",
        interrupt_payload: null,
      } as RunRecord,
    });

    render(
      <Composer
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={{
          api_version: "1",
          server_version: "0.1.0",
          initialized: true,
          registration_open: true,
          storage_backend: "sqlite",
          llm_configured: true,
          llm_roles: { extraction: true },
        }}
        currentUserId="u_me"
        liveStage={null}
        textareaRef={createRef<HTMLTextAreaElement>()}
        onCreatedTask={vi.fn()}
        onRunStarted={vi.fn()}
      />
    );

    const ta = screen.getByRole("textbox");
    fireEvent.change(ta, { target: { value: "/纪要 Tomorrow 10:00 API sync" } });
    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(ingestSpy).toHaveBeenCalledTimes(1));
    expect(ingestSpy.mock.calls[0][1].raw_text).toBe("Tomorrow 10:00 API sync");
    expect(ingestSpy.mock.calls[0][1].mode).toBe("parse");
  });
});
