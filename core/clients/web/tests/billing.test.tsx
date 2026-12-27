import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AdminConsole } from "../src/components/AdminConsole";
import { BillingTab as AdminBillingTab } from "../src/components/admin/BillingTab";
import { BillingTab } from "../src/components/settings/BillingTab";
import { AppShell } from "../src/components/AppShell";
import { SettingsDialog } from "../src/components/SettingsDialog";
import { adminApi } from "../src/lib/adminApi";
import { api, getStoredToken, setStoredToken, setUnauthorizedHandler } from "../src/lib/api";
import { adminBillingApi, billingApi, formatBillingPrice } from "../src/lib/billingApi";
import type {
  AdminBillingOverview,
  AdminSettings,
  AdminStats,
  AdminUser,
  BillingChannelAdmin,
  BillingCheckoutResponse,
  BillingPlan,
  BillingPlansResponse,
  BillingUserSummary,
  Capabilities,
  Scope,
  ScopeMember,
  User,
} from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

const ADMIN_USER: User = {
  user_id: "u_admin_1",
  username: "linxi",
  email: "linxi@oncue.dev",
  email_verified: true,
  is_instance_admin: true,
  display_name: "林希",
  personal_scope_id: "personal/u_admin_1",
  preferences: {
    work_preset: "STANDARD_9_18",
    work_start_min: 540,
    work_end_min: 1080,
    timezone: "Asia/Shanghai",
    quiet_start_min: 1320,
    quiet_end_min: 540,
    cooldown_minutes: 240,
    due_soon_minutes: 120,
    search_visibility: "exact_username",
    direct_add_policy: "confirm_always",
  },
};

const SCOPES: Scope[] = [
  {
    scope_id: "personal/u_admin_1",
    name: "林希 · 个人空间",
    parent_scope_id: null,
    liaison_user_id: "u_admin_1",
    accent_color: "#2563EB",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: "PERSONAL",
    version: 1,
  },
  {
    scope_id: "default",
    name: "产品研发空间",
    parent_scope_id: null,
    liaison_user_id: "u_admin_1",
    accent_color: "#0E7490",
    default_work_preset: "STANDARD_9_18",
    default_work_start_min: 540,
    default_work_end_min: 1080,
    effective_tier: null,
    version: 1,
  },
];

const MEMBERS: Record<string, ScopeMember[]> = {
  default: [
    {
      scope_id: "default",
      user_id: "u_admin_1",
      username: "linxi",
      display_name: "林希",
      unique_aliases: [],
      status: "ACTIVE",
      role: "OWNER",
    },
  ],
};

const BASE_SETTINGS: AdminSettings = {
  registration_mode: "open",
  email_verification_required: false,
  smtp_configured: false,
  smtp_host: "",
  smtp_port: 587,
  smtp_username: "",
  has_smtp_password: false,
  smtp_from: "",
  smtp_use_tls: true,
  public_base_url: "http://127.0.0.1:8000",
  updated_at: null,
};

const BASE_STATS: AdminStats = {
  total_users: 2,
  active_users: 2,
  disabled_users: 0,
  admin_users: 1,
  verified_email_users: 1,
  active_sessions: 1,
  active_admin_sessions: 1,
  total_scopes: 2,
  total_tasks: 4,
  pending_notifications: 0,
  db_size_bytes: 32768,
};

const ADMIN_USER_ROW: AdminUser = {
  user_id: "u_admin_1",
  username: "linxi",
  display_name: "林希",
  email: "linxi@oncue.dev",
  is_instance_admin: true,
  is_disabled: false,
  email_verified: true,
  email_verified_at: null,
  created_at: null,
};

const SAMPLE_CURRENCIES = [
  { code: "CNY", symbol: "¥", name: "人民币", minor_unit: 2, enabled: true },
  { code: "USD", symbol: "$", name: "美元", minor_unit: 2, enabled: true },
];

const SAMPLE_PLANS: BillingPlan[] = [
  {
    plan_id: "free",
    subject_type: "user",

    max_org_seats: null,

    max_free_orgs: 2,
    display_name: "免费版",
    description: "个人与轻度试用",
    currency: "CNY",
    monthly_price_cents: 0,
    yearly_price_cents: 0,
    pricing_overrides: { USD: { monthly_price_cents: 0, yearly_price_cents: 0 } },
    gateway_price_map: {},
    daily_ai_limit: 20,
    max_team_members: 5,
    max_attachment_bytes: 10 * 1024 * 1024,
    max_storage_bytes: 200 * 1024 * 1024,
    features: ["每日 20 次 AI", "最多 5 名空间成员"],
    is_active: true,
    is_default_free: true,
    sort_order: 10,
  },
  {
    plan_id: "pro",
    subject_type: "user",

    max_org_seats: null,

    max_free_orgs: 2,
    display_name: "专业版 Pro",
    description: "高频 AI 编排与团队协作",
    currency: "CNY",
    monthly_price_cents: 3900,
    yearly_price_cents: 39000,
    pricing_overrides: { USD: { monthly_price_cents: 600, yearly_price_cents: 6000 } },
    gateway_price_map: { stripe: "price_pro_monthly" },
    daily_ai_limit: 500,
    max_team_members: 30,
    max_attachment_bytes: 50 * 1024 * 1024,
    max_storage_bytes: 5 * 1024 * 1024 * 1024,
    features: ["每日 500 次 AI", "30 名工作区成员", "5 GB 附件空间"],
    is_active: true,
    is_default_free: false,
    sort_order: 20,
  },
];

const SAMPLE_ADMIN_CHANNELS: BillingChannelAdmin[] = [
  {
    channel_id: "alipay",
    display_name: "支付宝",
    enabled: true,
    environment: "production",
    supported_currencies: ["CNY"],
    checkout_mode_hint: "qrcode",
    webhook_url: "http://127.0.0.1:8000/api/v1/billing/webhooks/alipay",
    public_config: { app_id: "202100001", product_mode: "precreate" },
    has_secret: true,
    secret_fields_set: { app_private_key: true, alipay_public_key: true },
    sort_order: 10,
    updated_by: "@linxi",
    updated_at: null,
    schema: {
      public_fields: [
        {
          key: "app_id",
          label: "应用 AppID",
          input_type: "text",
          required: true,
          placeholder: "2021000000000000",
          help_text: "支付宝开放平台 AppID",
          default_value: "",
          options: [],
        },
        {
          key: "product_mode",
          label: "收银产品模式",
          input_type: "select",
          required: true,
          placeholder: "",
          help_text: "",
          default_value: "precreate",
          options: [
            { value: "precreate", label: "当面付扫码（站内二维码弹窗）" },
            { value: "page_pay", label: "电脑网站支付" },
          ],
        },
      ],
      secret_fields: [
        {
          key: "app_private_key",
          label: "应用私钥 (RSA2)",
          input_type: "textarea",
          required: true,
          placeholder: "",
          help_text: "",
          default_value: "",
          options: [],
        },
      ],
    },
  },
];

const SAMPLE_ADMIN_OVERVIEW: AdminBillingOverview = {
  stats: {
    total_orders: 1,
    paid_orders: 1,
    pending_orders: 0,
    revenue_by_currency: { CNY: 3900 },
    active_subscriptions: 1,
  },
  settings: {
    default_currency: "CNY",
    enabled_currencies: SAMPLE_CURRENCIES,
    order_expire_minutes: 30,
    grace_period_days: 3,
    enforcement_enabled: false,
    subscription_management_enabled: true,
    checkout_enabled: true,
    contact_email: "billing@oncue.test",
    invoice_note: "如需发票请联系管理员",
    updated_at: null,
  },
  channels: SAMPLE_ADMIN_CHANNELS,
  plans: SAMPLE_PLANS,
  recent_webhooks: [],
};

const SAMPLE_BILLING_ME: BillingUserSummary = {
  settings: {
    default_currency: "CNY",
    enabled_currencies: SAMPLE_CURRENCIES,
    enforcement_enabled: true,
    subscription_management_enabled: true,
    checkout_enabled: true,
    grace_period_days: 3,
    contact_email: "billing@oncue.test",
    invoice_note: "",
  },
  subscription: {
    subscription_id: null,
    subject_type: "user",
    subject_id: "u_admin_1",
    plan_id: "free",
    plan_name: "免费版",
    billing_cycle: "manual",
    status: "free",
    channel_id: "",
    external_subscription_active: false,
    current_period_start: null,
    current_period_end: null,
    cancel_at_period_end: false,
  },
  entitlement: {
    subject_type: "user",
    subject_id: "u_admin_1",
    plan_id: "free",
    plan_name: "免费版",
    subscription_status: "free",
    daily_ai_limit: 20,
    used_ai_today: 2,
    remaining_ai_today: 18,
    unlimited_reason: null,
    max_team_members: 5,
    max_owned_scope_members: 1,
    max_org_seats: null,
    max_free_orgs: 2,
    max_attachment_bytes: 10 * 1024 * 1024,
    max_storage_bytes: 200 * 1024 * 1024,
    used_storage_bytes: 1024,
  },
  orders: [],
};

const SAMPLE_BILLING_PLANS_RES: BillingPlansResponse = {
  default_currency: "CNY",
  enabled_currencies: SAMPLE_CURRENCIES,
  enforcement_enabled: true,
  subscription_management_enabled: true,
  checkout_enabled: true,
  plans: SAMPLE_PLANS,
  channels: [
    {
      channel_id: "alipay",
      display_name: "支付宝",
      environment: "production",
      supported_currencies: ["CNY"],
      checkout_mode: "qrcode",
    },
    {
      channel_id: "stripe",
      display_name: "Stripe",
      environment: "sandbox",
      supported_currencies: ["CNY", "USD"],
      checkout_mode: "redirect",
    },
  ],
};

function makeCapabilities(billingEnabled: boolean): Capabilities {
  return {
    api_version: "1",
    server_version: "0.1.0",
    initialized: true,
    registration_open: true,
    storage_backend: "sqlite",
    llm_configured: false,
    llm_roles: {},
    commercial: billingEnabled
      ? {
          edition: "commercial",
          billing_enabled: true,
          subscription_management: true,
          checkout_enabled: true,
          quota_enforcement_enabled: true,
          extensions: [
            {
              extension_id: "example-billing",
              display_name: "OnCue 商业计费与支付",
              version: "0.1.0",
              admin_panels: [{ id: "billing", label: "计费与支付", path: "/admin?tab=billing" }],
            },
          ],
        }
      : {
          edition: "community",
          billing_enabled: false,
          subscription_management: false,
          checkout_enabled: false,
          quota_enforcement_enabled: false,
          extensions: [],
        },
  };
}

function mockAdminBilling() {
  const overview = vi.spyOn(adminBillingApi, "overview").mockResolvedValue(SAMPLE_ADMIN_OVERVIEW);
  const channels = vi.spyOn(adminBillingApi, "listChannels").mockResolvedValue({ items: SAMPLE_ADMIN_CHANNELS });
  const orders = vi.spyOn(adminBillingApi, "listOrders").mockResolvedValue({ items: [], total: 0 });
  vi.spyOn(adminBillingApi, "listSubscriptions").mockResolvedValue({ items: [], total: 0 });
  return { overview, channels, orders };
}

async function selectCueOption(trigger: HTMLElement, optionName: string | RegExp) {
  fireEvent.click(trigger);
  const option = await screen.findByRole("option", { name: optionName });
  await act(async () => {
    fireEvent.click(option);
  });
}

describe("Contract-driven commercial billing UI visibility and flows", () => {
  beforeEach(() => {
    vi.spyOn(api, "listNotifications").mockResolvedValue({ items: [], unread_count: 0, total: 0 });
    vi.spyOn(api, "listOrganizations").mockResolvedValue({ items: [] });
    useUIStore.setState({
      settingsOpen: false,
      settingsTab: "account",
      toasts: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("hides all billing UI and makes zero billing API calls when billing_enabled=false", async () => {
    const coreOverviewSpy = vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: ADMIN_USER_ROW,
      stats: BASE_STATS,
      settings: BASE_SETTINGS,
      commercial: makeCapabilities(false).commercial,
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [ADMIN_USER_ROW], total: 1 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listSessions").mockResolvedValue({ items: [] });

    const adminBillingOverviewSpy = vi.spyOn(adminBillingApi, "overview");
    const adminChannelsSpy = vi.spyOn(adminBillingApi, "listChannels");
    const userBillingMeSpy = vi.spyOn(billingApi, "getMe");
    const userBillingPlansSpy = vi.spyOn(billingApi, "listPlans");

    const { unmount } = render(
      <AdminConsole
        user={ADMIN_USER}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(coreOverviewSpy).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "概览" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "计费与支付" })).not.toBeInTheDocument();
    expect(adminBillingOverviewSpy).not.toHaveBeenCalled();
    expect(adminChannelsSpy).not.toHaveBeenCalled();
    unmount();

    useUIStore.setState({ settingsOpen: true, settingsTab: "account" });
    const { unmount: unmountSettings } = render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={ADMIN_USER}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={makeCapabilities(false)}
        onChanged={vi.fn()}
      />
    );

    expect(screen.queryByRole("button", { name: "订阅与账单" })).not.toBeInTheDocument();
    expect(userBillingMeSpy).not.toHaveBeenCalled();
    expect(userBillingPlansSpy).not.toHaveBeenCalled();
    unmountSettings();

    render(
      <AppShell
        user={ADMIN_USER}
        scopes={SCOPES}
        myScheduledCount={0}
        inboxCount={0}
        factsCount={0}
        reconnecting={false}
        billingEnabled={false}
        onCreateScope={vi.fn()}
      >
        <div>workspace</div>
      </AppShell>
    );
    fireEvent.click(screen.getByLabelText("账号菜单"));
    expect(await screen.findByRole("button", { name: "账号与偏好设置" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "套餐与账单" })).not.toBeInTheDocument();
  });

  it("exposes AppShell billing entry and lazy-loads AdminConsole BillingTab when enabled", async () => {
    vi.spyOn(adminApi, "overview").mockResolvedValue({
      admin: ADMIN_USER_ROW,
      stats: BASE_STATS,
      settings: BASE_SETTINGS,
      commercial: makeCapabilities(true).commercial,
    });
    vi.spyOn(adminApi, "listUsers").mockResolvedValue({ items: [ADMIN_USER_ROW], total: 1 });
    vi.spyOn(adminApi, "auditLogs").mockResolvedValue({ items: [] });

    const { overview: adminOverviewSpy, channels: adminChannelsSpy } = mockAdminBilling();
    const updateChannelSpy = vi
      .spyOn(adminBillingApi, "updateChannel")
      .mockResolvedValue({ channel: SAMPLE_ADMIN_CHANNELS[0] });
    const patchSettingsSpy = vi
      .spyOn(adminBillingApi, "patchSettings")
      .mockResolvedValue({
        settings: { ...SAMPLE_ADMIN_OVERVIEW.settings, enforcement_enabled: true },
      });

    // AppShell account popover entry
    const { unmount: unmountShell } = render(
      <AppShell
        user={ADMIN_USER}
        scopes={SCOPES}
        myScheduledCount={0}
        inboxCount={0}
        factsCount={0}
        reconnecting={false}
        billingEnabled={true}
        onCreateScope={vi.fn()}
      >
        <div>workspace</div>
      </AppShell>
    );
    fireEvent.click(screen.getByLabelText("账号菜单"));
    const menuBillingBtn = screen.getByRole("button", { name: "套餐与账单" });
    fireEvent.click(menuBillingBtn);
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().settingsTab).toBe("billing");
    unmountShell();

    // AdminConsole BillingTab lazy panel
    render(
      <AdminConsole
        user={ADMIN_USER}
        userLoading={false}
        adminEnabled={true}
        onBackWorkspace={vi.fn()}
        onGoLogin={vi.fn()}
      />
    );

    const billingNav = await screen.findByRole("button", { name: "计费与支付" });
    fireEvent.click(billingNav);

    await waitFor(() => {
      expect(adminOverviewSpy).toHaveBeenCalled();
      expect(adminChannelsSpy).toHaveBeenCalled();
      expect(screen.getByLabelText("应用 AppID")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("应用 AppID"), {
      target: { value: "202199999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存渠道" }));
    await waitFor(() => {
      expect(updateChannelSpy).toHaveBeenCalledWith(
        "alipay",
        expect.objectContaining({
          public_config: expect.objectContaining({ app_id: "202199999" }),
        })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "付费套餐" }));
    expect(await screen.findByRole("button", { name: "新建套餐" })).toBeInTheDocument();
    expect(screen.getByText("专业版 Pro")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "币种与规则" }));
    const enforceBtn = await screen.findByLabelText("开启商业配额与权益拦截");
    fireEvent.click(enforceBtn);
    fireEvent.click(screen.getByRole("button", { name: "保存规则与币种" }));
    await waitFor(() => {
      expect(patchSettingsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          enforcement_enabled: true,
        })
      );
    });
  });

  it("preserves zero decimal places when adding a currency", async () => {
    mockAdminBilling();
    const save = vi.spyOn(adminBillingApi, "patchSettings").mockResolvedValue({
      settings: SAMPLE_ADMIN_OVERVIEW.settings,
    });
    render(<AdminBillingTab syncTick={0} />);
    fireEvent.click(await screen.findByRole("button", { name: "币种与规则" }));
    fireEvent.change(screen.getByLabelText("代码"), { target: { value: "JPY" } });
    await selectCueOption(screen.getByRole("combobox", { name: "小数位" }), "0");
    fireEvent.click(screen.getByRole("button", { name: "+ 添加币种" }));
    fireEvent.click(screen.getByRole("button", { name: "保存规则与币种" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].enabled_currencies).toContainEqual(
      expect.objectContaining({ code: "JPY", minor_unit: 0 })
    );
  });

  it("keeps prices with their currency and rejects invalid edits before saving", async () => {
    mockAdminBilling();
    const save = vi.spyOn(adminBillingApi, "updatePlan").mockResolvedValue({ plan: SAMPLE_PLANS[1] });
    render(<AdminBillingTab syncTick={0} />);
    fireEvent.click(await screen.findByRole("button", { name: "付费套餐" }));
    fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[1]);
    await selectCueOption(screen.getByRole("combobox", { name: "主定价币种" }), "USD ($)");
    const monthly = screen.getByLabelText("月付价格（USD）");
    expect(monthly).toHaveValue("6.00");
    const submit = screen.getByRole("button", { name: "保存套餐" });
    for (const value of ["oops", "-1", "1.005", "90071992547409.92", ""]) {
      fireEvent.change(monthly, { target: { value } });
      fireEvent.click(submit);
      expect(save).not.toHaveBeenCalled();
    }
    fireEvent.change(monthly, { target: { value: "90071992547409.90" } });
    fireEvent.change(screen.getByLabelText("年付价格（留空禁用年付）"), { target: { value: "" } });
    fireEvent.click(submit);
    await waitFor(() => expect(save).toHaveBeenCalledWith("pro", expect.objectContaining({
      currency: "USD",
      monthly_price_cents: 9007199254740990,
      yearly_price_cents: null,
      pricing_overrides: { CNY: { monthly_price_cents: 3900, yearly_price_cents: 39000 } },
    })));
  });

  it("formats integer minor units without losing digits", () => {
    expect(formatBillingPrice(9007199254740990, "CNY")).toBe("¥90071992547409.90");
    expect(formatBillingPrice(1, "USD")).toBe("$0.01");
    expect(formatBillingPrice(123, "JPY", [
      { code: "JPY", symbol: "¥", name: "日元", minor_unit: 0, enabled: true },
    ])).toBe("¥123");
    expect(formatBillingPrice(7, "TEST", [
      { code: "TEST", symbol: "T", name: "Test", minor_unit: 4, enabled: true },
    ])).toBe("T0.0007");
  });

  it("renders user SettingsDialog BillingTab and handles QR checkout", async () => {
    vi.spyOn(api, "listSessions").mockResolvedValue({ items: [] });
    const getMeSpy = vi.spyOn(billingApi, "getMe").mockResolvedValue(SAMPLE_BILLING_ME);
    const listPlansSpy = vi
      .spyOn(billingApi, "listPlans")
      .mockResolvedValue(SAMPLE_BILLING_PLANS_RES);
    const checkoutRes: BillingCheckoutResponse = {
      order_id: "ord_test_qr_1",
      session_id: "ord_test_qr_1",
      channel: "alipay",
      checkout_mode: "qrcode",
      checkout_url: "https://qr.alipay.com/test123",
      qr_code_url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      expires_at: "2026-12-02T17:00:00+08:00",
    };
    const quoteSpy = vi.spyOn(billingApi, "quoteCheckout").mockResolvedValue({
      quote: {
        eligible: true,
        subject_type: "user",
        subject_id: "u_admin_1",
        plan_id: "pro",
        plan_name: "专业版 Pro",
        billing_cycle: "yearly",
        order_kind: "new",
        currency: "CNY",
        standard_price_cents: 39000,
        credit_applied_cents: 0,
        amount_cents: 39000,
        current_plan_id: "free",
        current_plan_name: "免费版",
        current_billing_cycle: "manual",
        current_period_end: null,
        projected_period_start: "2026-12-02T00:00:00+08:00",
        projected_period_end: "2027-12-02T00:00:00+08:00",
        next_renewal_price_cents: 39000,
        quota_decreases: [
          { field: "daily_ai_limit", current_limit: 50, new_limit: 30 },
        ],
        requires_quota_decrease_ack: true,
        scheduled_segments_count: 0,
        reason_code: null,
        reason_message: null,
        quote_snapshot_hash: "qhash_123",
        expires_at: "2026-12-02T17:00:00+08:00",
        credit_items: [],
      },
    });
    const checkoutSpy = vi.spyOn(billingApi, "checkout").mockResolvedValue(checkoutRes);

    useUIStore.setState({ settingsOpen: true, settingsTab: "billing" });
    render(
      <SettingsDialog
        open={true}
        onOpenChange={vi.fn()}
        user={ADMIN_USER}
        scopes={SCOPES}
        membersByScope={MEMBERS}
        capabilities={makeCapabilities(true)}
        onChanged={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(getMeSpy).toHaveBeenCalled();
      expect(listPlansSpy).toHaveBeenCalled();
      expect(screen.getByText("专业版 Pro")).toBeInTheDocument();
    });

    // Switch billing cycle to yearly and currency to USD -> verifies multi-currency UI display
    fireEvent.click(screen.getByRole("button", { name: "按年订阅" }));
    expect(screen.getByText("¥390.00 / 年")).toBeInTheDocument();

    const currencySelect = screen.getByRole("combobox", { name: "选择结算币种" });
    await selectCueOption(currencySelect, /USD/);
    expect(listPlansSpy).toHaveBeenCalledWith("USD", "user");

    // Switch back to CNY + Alipay and request quote -> confirm decrease ack -> QR checkout
    await selectCueOption(currencySelect, /CNY/);
    expect(listPlansSpy).toHaveBeenCalledWith("CNY", "user");
    expect(screen.getByRole("button", { name: "立即开通" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "立即开通" }));
    await waitFor(() => {
      expect(quoteSpy).toHaveBeenCalledWith({
        subject_type: "user",
        subject_id: undefined,
        plan_id: "pro",
        billing_cycle: "yearly",
        currency: "CNY",
      });
      expect(screen.getByText("确认并支付")).toBeDisabled();
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "确认并支付" }));
    await waitFor(() => {
      expect(checkoutSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          subject_type: "user",
          plan_id: "pro",
          billing_cycle: "yearly",
          payment_channel: "alipay",
          currency: "CNY",
          quote_snapshot_hash: "qhash_123",
          ack_quota_decrease: true,
        }),
        expect.stringMatching(/^chk_/)
      );
      const qrImg = screen.getByAltText("支付二维码") as HTMLImageElement;
      expect(qrImg).toBeInTheDocument();
      expect(qrImg.src).toContain("data:image/svg+xml;base64,");
      expect(getMeSpy).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("clears token and triggers unauthorizedHandler on billingApi 401", async () => {
    setStoredToken("stale_tok_123");
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "UNAUTHORIZED", detail: "登录已失效" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    );

    try {
      await expect(billingApi.getMe()).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getStoredToken()).toBeNull();
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    } finally {
      setUnauthorizedHandler(null);
      setStoredToken(null);
    }
  });

  it("does not reload admin billing overview when changing grant plan selection", async () => {
    const { overview } = mockAdminBilling();
    render(<AdminBillingTab syncTick={0} />);

    fireEvent.click(await screen.findByRole("button", { name: "订单与订阅" }));
    const planSelect = await screen.findByRole("combobox", { name: "目标套餐" });
    expect(overview).toHaveBeenCalledTimes(1);

    await selectCueOption(planSelect, "免费版 (free)");
    await waitFor(() => {
      expect(planSelect).toHaveTextContent("免费版 (free)");
    });
    expect(overview).toHaveBeenCalledTimes(1);
  });

  it("preserves unsaved channel draft when switching order filters", async () => {
    const { overview, channels, orders } = mockAdminBilling();
    render(<AdminBillingTab syncTick={0} />);

    const appIdInput = (await screen.findByLabelText("应用 AppID")) as HTMLInputElement;
    expect(appIdInput.value).toBe("202100001");
    expect(overview).toHaveBeenCalledTimes(1);
    expect(channels).toHaveBeenCalledTimes(1);
    expect(orders).toHaveBeenCalledTimes(1);

    fireEvent.change(appIdInput, { target: { value: "202199999" } });
    expect(appIdInput.value).toBe("202199999");

    fireEvent.click(screen.getByRole("button", { name: "订单与订阅" }));
    const statusSelect = await screen.findByRole("combobox", { name: "全部状态" });
    await selectCueOption(statusSelect, "已支付");

    await waitFor(() => {
      expect(orders).toHaveBeenCalledTimes(2);
    });
    expect(overview).toHaveBeenCalledTimes(1);
    expect(channels).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "支付渠道" }));
    const appIdAfter = (await screen.findByLabelText("应用 AppID")) as HTMLInputElement;
    expect(appIdAfter.value).toBe("202199999");
  });

  it("displays deferred_conflict status and free_orgs_count quota accurately (#3/#5)", async () => {
    vi.spyOn(api, "listOrganizations").mockResolvedValue({ items: [] });
    vi.spyOn(billingApi, "getMe").mockResolvedValue({
      settings: {
        default_currency: "CNY",
        enabled_currencies: [{ code: "CNY", symbol: "¥", name: "人民币", minor_unit: 2, enabled: true }],
        enforcement_enabled: true,
        subscription_management_enabled: true,
        checkout_enabled: true,
        grace_period_days: 3,
        contact_email: "",
        invoice_note: "",
      },
      subscription: {
        subscription_id: "sub_def",
        subject_type: "user",
        subject_id: "u_1",
        plan_id: "pro",
        plan_name: "Pro",
        billing_cycle: "monthly",
        status: "active",
        channel_id: "stripe",
        external_subscription_active: false,
        current_period_start: "2026-12-01T00:00:00Z",
        current_period_end: "2026-12-31T00:00:00Z",
        cancel_at_period_end: false,
      },
      entitlement: {
        subject_type: "user",
        subject_id: "u_1",
        plan_id: "pro",
        plan_name: "Pro",
        subscription_status: "active",
        daily_ai_limit: 300,
        used_ai_today: 0,
        remaining_ai_today: 300,
        max_team_members: 20,
        max_org_seats: null,
        max_free_orgs: 2,
        owned_orgs_count: 2,
        free_orgs_count: 1,
        max_attachment_bytes: 52428800,
        max_storage_bytes: 5368709120,
        used_storage_bytes: 0,
      },
      orders: [
        {
          order_id: "ord_dc_1",
          subject_type: "user",
          subject_id: "u_1",
          buyer_user_id: "u_1",
          plan_id: "pro",
          plan_name_snapshot: "Pro",
          billing_cycle: "monthly",
          order_kind: "renewal",
          channel_id: "stripe",
          amount_cents: 3900,
          standard_price_cents: 3900,
          credit_applied_cents: 0,
          currency: "CNY",
          refunded_amount_cents: 0,
          status: "paid",
          fulfillment_status: "deferred_conflict",
          deferred_conflict: true,
          conflict_reason: "renewal_limit_reached",
          conflict_message: "预付续期已达上限，已转入对账。",
          checkout_mode: "redirect",
          checkout_url: "",
          qr_code_url: null,
          external_session_id: null,
          external_trade_no: null,
          paid_at: "2026-12-27T00:00:00Z",
          expires_at: "2026-12-27T01:00:00Z",
          refunded_at: null,
          created_at: "2026-12-27T00:00:00Z",
          updated_at: "2026-12-27T00:00:00Z",
        },
      ],
    });
    vi.spyOn(billingApi, "listPlans").mockResolvedValue({
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "人民币", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      plans: [],
      channels: [],
    });

    render(<BillingTab open capabilities={makeCapabilities(true)} onChanged={() => {}} />);
    expect(await screen.findByText(/1 \/ 2/)).toBeInTheDocument();
    expect(screen.getByText(/待对账/)).toBeInTheDocument();
    expect(screen.getByText(/预付续期已达上限，已转入对账。/)).toBeInTheDocument();
  });

  it("preserves exact byte limits (1.5 MiB / non-exact bytes) and sort_order 0 when editing untouched fields, and locks default free checkbox", async () => {
    mockAdminBilling();
    const customPlans = [
      {
        ...SAMPLE_PLANS[0],
        plan_id: "free",
        display_name: "免费版",
        is_default_free: true,
        is_active: true,
        max_attachment_bytes: 1572864, // 1.5 MiB
        max_storage_bytes: 1500000, // non-exact MiB
        sort_order: 0,
      },
    ];
    vi.spyOn(adminBillingApi, "listPlans").mockResolvedValue({ items: customPlans });
    vi.spyOn(adminBillingApi, "overview").mockResolvedValue({
      ...SAMPLE_ADMIN_OVERVIEW,
      plans: customPlans,
    });
    const updateSpy = vi
      .spyOn(adminBillingApi, "updatePlan")
      .mockResolvedValue({ plan: customPlans[0] });

    render(<AdminBillingTab syncTick={0} />);
    fireEvent.click(await screen.findByRole("button", { name: "付费套餐" }));
    fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[0]);

    const nameInput = screen.getByLabelText("显示名称");
    fireEvent.change(nameInput, { target: { value: "免费版 v2" } });

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes[0]).toBeDisabled();
    expect(checkboxes[1]).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "保存套餐" }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(
        "free",
        expect.objectContaining({
          display_name: "免费版 v2",
          max_attachment_bytes: 1572864,
          max_storage_bytes: 1500000,
          sort_order: 0,
          is_active: true,
          is_default_free: true,
        })
      )
    );
  });
});
