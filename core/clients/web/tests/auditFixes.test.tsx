import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrganizationsView } from "../src/components/OrganizationsView";
import { BillingTab } from "../src/components/settings/BillingTab";
import { api } from "../src/lib/api";
import { billingApi } from "../src/lib/billingApi";
import type { Scope, ScopeMember } from "../src/lib/types";

describe("Audit fixes #17-#19 (Organizations & Billing Quote UI)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lets a regular org MEMBER request adoption of only owned independent workspaces and hides Approve/Reject", async () => {
    const scopes: Scope[] = [
      {
        scope_id: "personal/u_mem",
        name: "Personal",
        parent_scope_id: null,
        liaison_user_id: "u_mem",
        accent_color: "#2563EB",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: "PERSONAL",
        version: 1,
      },
      {
        scope_id: "sc_owned",
        name: "Owned Team",
        parent_scope_id: null,
        liaison_user_id: "u_mem",
        accent_color: "#0E7490",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: null,
        version: 1,
      },
      {
        scope_id: "sc_not_owned",
        name: "Joined Team",
        parent_scope_id: null,
        liaison_user_id: "u_other",
        accent_color: "#0E7490",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: null,
        version: 1,
      },
    ];
    const membersByScope: Record<string, ScopeMember[]> = {
      sc_owned: [
        {
          scope_id: "sc_owned",
          user_id: "u_mem",
          username: "mem",
          display_name: "Member",
          unique_aliases: [],
          status: "ACTIVE",
          role: "OWNER",
        },
      ],
      sc_not_owned: [
        {
          scope_id: "sc_not_owned",
          user_id: "u_mem",
          username: "mem",
          display_name: "Member",
          unique_aliases: [],
          status: "ACTIVE",
          role: "MEMBER",
        },
      ],
    };

    vi.spyOn(api, "listOrganizations").mockResolvedValue({
      items: [
        {
          org_id: "org_1",
          name: "Acme",
          slug: "acme",
          status: "active",
          created_by: "u_owner",
          my_role: "MEMBER",
          my_status: "active",
          archived_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    vi.spyOn(api, "listOrgMembers").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listOrgScopes").mockResolvedValue({ items: [] });
    const usageSpy = vi.spyOn(api, "getOrgUsage");
    const tokensSpy = vi.spyOn(api, "listTokens");

    render(
      <OrganizationsView
        currentUserId="u_mem"
        scopes={scopes}
        membersByScope={membersByScope}
        onRefreshWorkspace={() => {}}
        onOpenScope={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByText("Acme")).toBeTruthy());
    expect(usageSpy).not.toHaveBeenCalled();
    expect(tokensSpy).not.toHaveBeenCalled();

    // Switch to Workspaces sub-tab: Adopt request card is visible to regular MEMBER
    fireEvent.click(screen.getByRole("button", { name: /Workspaces|工作区/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Request adopt|申请纳管/ })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("combobox", { name: /Select workspace|选择要纳管的工作区/ }));
    await waitFor(() => expect(screen.getByRole("option", { name: /Owned Team/ })).toBeTruthy());
    expect(screen.queryByRole("option", { name: /Joined Team/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve|同意/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reject|拒绝/ })).toBeNull();
  });

  it("renders localized renewal label, credit breakdown, current/projected dates, next renewal price, and formatted byte limits", async () => {
    vi.spyOn(api, "listOrganizations").mockResolvedValue({ items: [] });
    vi.spyOn(billingApi, "getMe").mockResolvedValue({
      settings: {
        default_currency: "CNY",
        enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
        enforcement_enabled: true,
        subscription_management_enabled: true,
        checkout_enabled: true,
        grace_period_days: 3,
        contact_email: "",
        invoice_note: "",
      },
      subscription: {
        subscription_id: "sub_1",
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
        used_ai_today: 1,
        remaining_ai_today: 299,
        max_team_members: 20,
        max_org_seats: null,
        max_free_orgs: 1,
        max_attachment_bytes: 52428800,
        max_storage_bytes: 5368709120,
        used_storage_bytes: 0,
      },
      orders: [],
    });
    vi.spyOn(billingApi, "listPlans").mockResolvedValue({
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      plans: [
        {
          plan_id: "pro",
          subject_type: "user",
          display_name: "Pro",
          description: "",
          currency: "CNY",
          monthly_price_cents: 3900,
          yearly_price_cents: 39000,
          pricing_overrides: {},
          gateway_price_map: {},
          daily_ai_limit: 300,
          max_team_members: 20,
          max_org_seats: null,
          max_free_orgs: 1,
          max_attachment_bytes: 52428800,
          max_storage_bytes: 5368709120,
          features: [],
          is_active: true,
          is_default_free: false,
          sort_order: 10,
        },
      ],
      channels: [
        {
          channel_id: "stripe",
          display_name: "Stripe",
          environment: "sandbox",
          supported_currencies: ["CNY"],
          checkout_mode: "redirect",
        },
      ],
    });
    vi.spyOn(billingApi, "quoteCheckout").mockResolvedValue({
      quote: {
        eligible: true,
        subject_type: "user",
        subject_id: "u_1",
        plan_id: "pro",
        plan_name: "Pro",
        billing_cycle: "monthly",
        order_kind: "renewal",
        currency: "CNY",
        standard_price_cents: 3900,
        credit_applied_cents: 1000,
        amount_cents: 2900,
        current_plan_id: "pro",
        current_plan_name: "Pro",
        current_billing_cycle: "monthly",
        current_period_end: "2026-12-31T00:00:00Z",
        projected_period_start: "2026-12-31T00:00:00Z",
        projected_period_end: "2027-01-30T00:00:00Z",
        next_renewal_price_cents: 3900,
        quota_decreases: [
          { field: "max_attachment_bytes", current_limit: 104857600, new_limit: 52428800 },
        ],
        requires_quota_decrease_ack: true,
        scheduled_segments_count: 0,
        reason_code: null,
        reason_message: null,
        quote_snapshot_hash: "v1.9999999999.abc.def",
        expires_at: "2026-12-27T12:05:00Z",
        credit_items: [{ segment_id: "seg_1", kind: "active_prorated", credit_cents: 1000 }],
      },
    });

    render(
      <BillingTab
        open
        capabilities={{
          api_version: "v1",
          server_version: "0.4.0",
          initialized: true,
          registration_open: true,
          storage_backend: "local",
          llm_configured: false,
          llm_roles: {},
          commercial: {
            edition: "commercial",
            billing_enabled: true,
            subscription_management: true,
            checkout_enabled: true,
            quota_enforcement_enabled: true,
            extensions: [],
          },
        }}
        onChanged={() => {}}
      />
    );

    const renewBtn = await screen.findByRole("button", { name: /Renew this plan|Renew|续费此方案/ });
    fireEvent.click(renewBtn);
    await waitFor(() => expect(screen.getByText(/Pro \(Renewal\)|Pro（续费）/)).toBeTruthy());
    expect(screen.getByText(/Remaining current period credit|当前周期剩余抵扣/)).toBeTruthy();
    expect(screen.getByText(/Next renewal price|下次续费价格/)).toBeTruthy();
    expect(screen.getByText(/Current period end|当前到期日/)).toBeTruthy();
    expect(screen.getAllByText(/50\.0 MB|50 MB|50\.00 MB/).length).toBeGreaterThan(0);
  });
});
