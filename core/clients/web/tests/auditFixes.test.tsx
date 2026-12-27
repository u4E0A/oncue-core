import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen } from "../src/components/AuthScreen";
import { InboxView } from "../src/components/InboxView";
import { OrganizationsView } from "../src/components/OrganizationsView";
import { BillingTab } from "../src/components/settings/BillingTab";
import { ScopesTab } from "../src/components/settings/ScopesTab";
import { api } from "../src/lib/api";
import { billingApi } from "../src/lib/billingApi";
import type { Organization, Scope, ScopeMember } from "../src/lib/types";
import { useUIStore } from "../src/store/uiStore";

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

  it("lets regular org MEMBER cancel own pending adopt request (#9) and lets admin assign members & manage org Bot grants (#10/#11)", async () => {
    const scopes: Scope[] = [
      {
        scope_id: "sc_org_1",
        name: "Platform",
        parent_scope_id: null,
        organization_id: "org_1",
        liaison_user_id: "u_owner",
        accent_color: "#0E7490",
        default_work_preset: "STANDARD_9_18",
        default_work_start_min: 540,
        default_work_end_min: 1080,
        effective_tier: "SHARED",
        version: 1,
      },
    ];
    const membersByScope: Record<string, ScopeMember[]> = {
      sc_org_1: [
        {
          scope_id: "sc_org_1",
          user_id: "u_owner",
          username: "owner",
          display_name: "Owner",
          unique_aliases: [],
          status: "ACTIVE",
          role: "OWNER",
        },
      ],
    };

    // Regular member sees own pending adopt transfer and can cancel it
    vi.spyOn(api, "listOrganizations").mockResolvedValue({
      items: [
        {
          org_id: "org_1",
          name: "BetaOrg",
          slug: "beta",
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
    vi.spyOn(api, "listOrgTransfers").mockResolvedValue({
      items: [
        {
          transfer_id: "tr_mine",
          scope_id: "sc_mine",
          org_id: "org_1",
          kind: "adopt",
          status: "pending",
          from_org_id: null,
          to_org_id: "org_1",
          transfer_existing_attachments: false,
          attachment_policy: "retain",
          requested_by: "u_mem",
          approved_by: null,
          reason: "",
          snapshot: {},
          expires_at: "2027-01-01T00:00:00Z",
          effective_at: null,
          created_at: "2026-12-27T00:00:00Z",
          updated_at: "2026-12-27T00:00:00Z",
        },
      ],
    });
    const cancelSpy = vi.spyOn(api, "cancelOrgTransfer").mockResolvedValue({
      transfer: {
        transfer_id: "tr_mine",
        scope_id: "sc_mine",
        org_id: "org_1",
        kind: "adopt",
        status: "cancelled",
        from_org_id: null,
        to_org_id: "org_1",
        transfer_existing_attachments: false,
        attachment_policy: "retain",
        requested_by: "u_mem",
        approved_by: null,
        reason: "",
        snapshot: {},
        expires_at: "2027-01-01T00:00:00Z",
        effective_at: null,
        created_at: "2026-12-27T00:00:00Z",
        updated_at: "2026-12-27T00:00:00Z",
      },
    });

    const { unmount } = render(
      <OrganizationsView
        currentUserId="u_mem"
        scopes={scopes}
        membersByScope={membersByScope}
        onRefreshWorkspace={() => {}}
        onOpenScope={() => {}}
      />
    );
    await waitFor(() => expect(screen.getByText("BetaOrg")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Workspaces|工作区/ }));
    const cancelBtn = await screen.findByRole("button", { name: /Cancel|取消/ });
    fireEvent.click(cancelBtn);
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith("org_1", "tr_mine"));
    unmount();

    // Admin assigns org member to managed workspace & manages org Bot grant
    vi.restoreAllMocks();
    vi.spyOn(api, "listOrganizations").mockResolvedValue({
      items: [
        {
          org_id: "org_1",
          name: "BetaOrg",
          slug: "beta",
          status: "active",
          created_by: "u_owner",
          my_role: "OWNER",
          my_status: "active",
          archived_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    vi.spyOn(api, "listOrgMembers").mockResolvedValue({
      items: [
        {
          org_id: "org_1",
          user_id: "u_bob",
          username: "bob",
          display_name: "Bob",
          role: "MEMBER",
          status: "active",
          joined_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    vi.spyOn(api, "listOrgScopes").mockResolvedValue({
      items: [{ ...scopes[0], joined: true, member_count: 1, storage_bytes: 0 }],
    });
    vi.spyOn(api, "listOrgTransfers").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listOrgInvites").mockResolvedValue({ items: [] });
    vi.spyOn(api, "getOrgUsage").mockResolvedValue({
      owner_type: "organization",
      owner_id: "org_1",
      plan_id: "org_free",
      plan_name: "Free",
      occupied_seats: 1,
      max_org_seats: 10,
      workspace_count: 1,
      max_workspace_members: 1,
      max_team_members: null,
      used_storage_bytes: 0,
      max_storage_bytes: null,
      max_attachment_bytes: null,
      used_ai_today: 0,
      daily_ai_limit: null,
      remaining_ai_today: null,
    });
    vi.spyOn(api, "listOrgAuditLogs").mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(api, "listTokens").mockResolvedValue({
      items: [
        {
          token_id: "tok_org",
          token_type: "bot",
          name: "OrgBot",
          token_prefix: "oc_bot_1234",
          permissions: ["tasks:read", "schedule:read"],
          allowed_scope_ids: ["sc_org_1"],
          bot_kind: "organization",
          organization_id: "org_1",
          grants: [
            {
              grant_id: "bgt_1",
              token_id: "tok_org",
              scope_id: "sc_org_1",
              status: "pending",
              permissions: ["tasks:read", "schedule:read"],
              resource_owner_type: "organization",
              resource_owner_id: "org_1",
              granted_by: "u_owner",
              approved_by: null,
              expires_at: null,
              grant_version: 1,
              created_at: "2026-12-27T00:00:00Z",
              updated_at: "2026-12-27T00:00:00Z",
              revoked_at: null,
            },
          ],
          created_at: "2026-12-27T00:00:00Z",
          revoked_at: null,
        },
      ],
    });
    const assignSpy = vi.spyOn(api, "assignOrgScopeMember").mockResolvedValue({
      outcome: "joined",
      member: null,
      invite_id: null,
      reclaimed_tasks: 0,
    });
    const patchGrantSpy = vi.spyOn(api, "patchBotGrant").mockResolvedValue({
      grant: {
        grant_id: "bgt_1",
        token_id: "tok_org",
        scope_id: "sc_org_1",
        status: "active",
        permissions: ["tasks:read", "schedule:read"],
        resource_owner_type: "organization",
        resource_owner_id: "org_1",
        granted_by: "u_owner",
        approved_by: "u_owner",
        expires_at: null,
        grant_version: 2,
        created_at: "2026-12-27T00:00:00Z",
        updated_at: "2026-12-27T00:00:00Z",
        revoked_at: null,
      },
    });

    const { unmount: unmountAdmin } = render(
      <OrganizationsView
        currentUserId="u_owner"
        scopes={scopes}
        membersByScope={membersByScope}
        onRefreshWorkspace={() => {}}
        onOpenScope={() => {}}
      />
    );
    await waitFor(() => expect(screen.getByText("BetaOrg")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Workspaces|工作区/ }));
    await waitFor(() => expect(screen.getByText("Platform")).toBeTruthy());
    fireEvent.click(screen.getByRole("combobox", { name: /Assign member|分配组织成员/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Bob/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Assign$|^分配$/ }));
    await waitFor(() =>
      expect(assignSpy).toHaveBeenCalledWith("org_1", "sc_org_1", {
        target_user_id: "u_bob",
        role: "MEMBER",
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /Bots|组织 Bot/ }));
    const approveBtn = await screen.findByRole("button", { name: /Approve|批准/ });
    fireEvent.click(approveBtn);
    await waitFor(() =>
      expect(patchGrantSpy).toHaveBeenCalledWith("tok_org", "bgt_1", { status: "active" })
    );
    unmountAdmin();

    // ScopesTab lists and approves pending workspace Bot grants
    vi.spyOn(api, "listScopeInvites").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listScopeLinks").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listScopeBotGrants").mockResolvedValue({
      items: [
        {
          grant_id: "bgt_sc",
          token_id: "tok_org",
          token_name: "OrgBot",
          token_prefix: "oc_bot_1234",
          bot_kind: "organization",
          organization_id: "org_1",
          token_revoked_at: null,
          token_permissions: ["tasks:read"],
          scope_id: "sc_org_1",
          status: "pending",
          permissions: ["tasks:read"],
          resource_owner_type: "organization",
          resource_owner_id: "org_1",
          granted_by: "u_owner",
          approved_by: null,
          expires_at: null,
          grant_version: 1,
          created_at: "2026-12-27T00:00:00Z",
          updated_at: "2026-12-27T00:00:00Z",
          revoked_at: null,
        },
      ],
    });
    render(
      <ScopesTab
        open
        scopes={scopes}
        membersByScope={membersByScope}
        currentUserId="u_owner"
        publicBaseUrl="http://localhost"
        onCopyText={async () => {}}
        onChanged={() => {}}
      />
    );
    const scApprove = await screen.findByRole("button", { name: /Approve|批准/ });
    fireEvent.click(scApprove);
    await waitFor(() =>
      expect(patchGrantSpy).toHaveBeenCalledWith("tok_org", "bgt_sc", { status: "active" })
    );
  });

  it("ignores delayed BillingTab quote/checkout responses after switching subject (#4), invalidates quote on cycle change (#8), and refreshes on billingSyncTick (#10)", async () => {
    let resolveUserCheckout!: (
      val: Awaited<ReturnType<typeof billingApi.checkout>>
    ) => void;
    let resolveUserQuote!: (
      val: Awaited<ReturnType<typeof billingApi.quoteCheckout>>
    ) => void;
    vi.spyOn(api, "listOrganizations").mockResolvedValue({
      items: [
        {
          org_id: "org_sw",
          name: "SwitchOrg",
          slug: "switch",
          status: "active",
          created_by: "u_1",
          my_role: "OWNER",
          my_status: "active",
          archived_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    const baseSettings = {
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      grace_period_days: 3,
      contact_email: "",
      invoice_note: "",
    };
    const makeSummary = (st: "user" | "organization", sid: string) => ({
      settings: baseSettings,
      subscription: {
        subscription_id: null,
        subject_type: st,
        subject_id: sid,
        plan_id: "free",
        plan_name: "Free",
        billing_cycle: "manual" as const,
        status: "free" as const,
        channel_id: "",
        external_subscription_active: false,
        current_period_start: null,
        current_period_end: null,
        cancel_at_period_end: false,
      },
      entitlement: {
        subject_type: st,
        subject_id: sid,
        plan_id: "free",
        plan_name: "Free",
        subscription_status: "free" as const,
        daily_ai_limit: 20,
        used_ai_today: 0,
        remaining_ai_today: 20,
        max_team_members: 5,
        max_org_seats: null,
        max_free_orgs: 2,
        max_attachment_bytes: 10485760,
        max_storage_bytes: 209715200,
        used_storage_bytes: 0,
      },
      orders: [],
    });
    vi.spyOn(billingApi, "getMe").mockResolvedValue(makeSummary("user", "u_1"));
    vi.spyOn(billingApi, "getOrgBilling").mockResolvedValue(makeSummary("organization", "org_sw"));
    const listPlansSpy = vi.spyOn(billingApi, "listPlans").mockResolvedValue({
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
          max_free_orgs: 2,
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
    vi.spyOn(billingApi, "quoteCheckout").mockImplementation(
      () =>
        new Promise((res) => {
          resolveUserQuote = res;
        }) as ReturnType<typeof billingApi.quoteCheckout>
    );
    vi.spyOn(billingApi, "checkout").mockImplementation(
      () =>
        new Promise((res) => {
          resolveUserCheckout = res;
        }) as ReturnType<typeof billingApi.checkout>
    );
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    const caps = {
      api_version: "v1",
      server_version: "0.4.1",
      initialized: true,
      registration_open: true,
      storage_backend: "local",
      llm_configured: false,
      llm_roles: {},
      commercial: {
        edition: "commercial" as const,
        billing_enabled: true,
        subscription_management: true,
        checkout_enabled: true,
        quota_enforcement_enabled: true,
        extensions: [],
      },
    };
    const { rerender } = render(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    const chooseBtn = await screen.findByRole("button", { name: /Select plan|Subscribe|立即开通|选择此方案/ });
    fireEvent.click(chooseBtn);

    // Resolve user quote, then switch cycle -> stale quote modal disappears (#8)
    await act(async () => {
      resolveUserQuote({
        quote: {
          eligible: true,
          subject_type: "user",
          subject_id: "u_1",
          plan_id: "pro",
          plan_name: "Pro",
          billing_cycle: "monthly",
          order_kind: "new",
          currency: "CNY",
          standard_price_cents: 3900,
          credit_applied_cents: 0,
          amount_cents: 3900,
          current_plan_id: "free",
          current_plan_name: "Free",
          current_billing_cycle: "manual",
          current_period_end: null,
          projected_period_start: "2026-12-27T00:00:00Z",
          projected_period_end: "2027-01-26T00:00:00Z",
          next_renewal_price_cents: 3900,
          quota_decreases: [],
          requires_quota_decrease_ack: false,
          scheduled_segments_count: 0,
          reason_code: null,
          reason_message: null,
          quote_snapshot_hash: "v1.9999999999.a.b",
          expires_at: "2026-12-27T01:00:00Z",
          credit_items: [],
        },
      });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: /Confirm & pay|确认并支付/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Yearly|按年/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Confirm & pay|确认并支付/ })).toBeNull());

    // Start delayed checkout on user, switch to org before checkout resolves (#4)
    fireEvent.click(screen.getByRole("button", { name: /Monthly|按月/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Select plan|Subscribe|立即开通|选择此方案/ }));
    await act(async () => {
      resolveUserQuote({
        quote: {
          eligible: true,
          subject_type: "user",
          subject_id: "u_1",
          plan_id: "pro",
          plan_name: "Pro",
          billing_cycle: "monthly",
          order_kind: "new",
          currency: "CNY",
          standard_price_cents: 3900,
          credit_applied_cents: 0,
          amount_cents: 3900,
          current_plan_id: "free",
          current_plan_name: "Free",
          current_billing_cycle: "manual",
          current_period_end: null,
          projected_period_start: "2026-12-27T00:00:00Z",
          projected_period_end: "2027-01-26T00:00:00Z",
          next_renewal_price_cents: 3900,
          quota_decreases: [],
          requires_quota_decrease_ack: false,
          scheduled_segments_count: 0,
          reason_code: null,
          reason_message: null,
          quote_snapshot_hash: "v1.9999999999.a.b",
          expires_at: "2026-12-27T01:00:00Z",
          credit_items: [],
        },
      });
    });
    const confirmBtn = await screen.findByRole("button", { name: /Confirm & pay|确认并支付/ });
    fireEvent.click(confirmBtn);
    const switcher = await screen.findByRole("combobox", { name: /Billing subject|计费主体/ });
    fireEvent.click(switcher);
    fireEvent.click(await screen.findByRole("option", { name: /SwitchOrg/ }));
    await act(async () => {
      resolveUserCheckout({
        order_id: "ord_stale_web",
        session_id: "cs_stale",
        channel: "stripe",
        checkout_mode: "redirect",
        checkout_url: "https://pay.example.com/stale",
        qr_code_url: null,
        expires_at: null,
      });
    });
    await waitFor(() => expect(listPlansSpy).toHaveBeenCalledWith(undefined, "organization"));
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/ord_stale_web/)).toBeNull();

    // Bumping billingSyncTick reloads plans (#10)
    const callsBefore = listPlansSpy.mock.calls.length;
    await act(async () => {
      useUIStore.getState().bumpBillingSync();
    });
    rerender(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    await waitFor(() => expect(listPlansSpy.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("ignores stale OrganizationsView detail response after switching org (#6)", async () => {
    let resolveOrgAWithAlice!: (
      val: Awaited<ReturnType<typeof api.listOrgMembers>>
    ) => void;
    vi.spyOn(api, "listOrganizations").mockResolvedValue({
      items: [
        {
          org_id: "org_a",
          name: "OrgAlpha",
          slug: "alpha",
          status: "active",
          created_by: "u_1",
          my_role: "MEMBER",
          my_status: "active",
          archived_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        {
          org_id: "org_b",
          name: "OrgBeta",
          slug: "beta",
          status: "active",
          created_by: "u_1",
          my_role: "MEMBER",
          my_status: "active",
          archived_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    vi.spyOn(api, "listOrgMembers").mockImplementation((oid: string) => {
      if (oid === "org_a") {
        return new Promise((res) => {
          resolveOrgAWithAlice = res;
        }) as ReturnType<typeof api.listOrgMembers>;
      }
      return Promise.resolve({
        items: [
          {
            org_id: "org_b",
            user_id: "u_bob",
            username: "bob",
            display_name: "BobBeta",
            role: "MEMBER",
            status: "active",
            joined_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      });
    });
    vi.spyOn(api, "listOrgScopes").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listOrgTransfers").mockResolvedValue({ items: [] });

    render(
      <OrganizationsView
        currentUserId="u_1"
        scopes={[]}
        membersByScope={{}}
        onRefreshWorkspace={() => {}}
        onOpenScope={() => {}}
      />
    );
    await waitFor(() => expect(screen.getByText("OrgBeta")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /OrgBeta/ }));
    fireEvent.click(screen.getByRole("button", { name: /Members|成员名册/ }));
    await waitFor(() => expect(screen.getByText("BobBeta")).toBeTruthy());

    await act(async () => {
      resolveOrgAWithAlice({
        items: [
          {
            org_id: "org_a",
            user_id: "u_alice",
            username: "alice",
            display_name: "AliceAlphaStale",
            role: "MEMBER",
            status: "active",
            joined_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      });
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByText("BobBeta")).toBeTruthy();
    expect(screen.queryByText("AliceAlphaStale")).toBeNull();
  });

  it("persists ?invite= in sessionStorage on register with verification_required and renders shadow_task_count in InboxView (#7)", async () => {
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/?invite=INV_BOUND_123");
    vi.spyOn(api, "previewInvite").mockResolvedValue({
      scope_id: "sc_1",
      scope_name: "DesignTeam",
      inviter_name: "Lead",
      shadow_user_id: "sh_1",
      shadow_display_name: "Ghost",
      shadow_task_count: 2,
      expires_at: "2027-01-01T00:00:00Z",
    });
    vi.spyOn(api, "register").mockResolvedValue({
      user: {
        user_id: "u_new",
        username: "newbie",
        email: "newbie@example.com",
        email_verified: false,
        is_instance_admin: false,
        display_name: "Newbie",
        personal_scope_id: "personal/u_new",
        preferences: {
          work_preset: "STANDARD_9_18",
          work_start_min: 540,
          work_end_min: 1080,
          timezone: "UTC",
          quiet_start_min: 1320,
          quiet_end_min: 540,
          cooldown_minutes: 240,
          due_soon_minutes: 120,
          search_visibility: "exact_username",
          direct_add_policy: "confirm_always",
        },
      },
      session_token: null,
      invite_bound: true,
      verification_required: true,
      verification_delivery: "smtp",
      message: null,
    });
    const onAuth = vi.fn();
    const { unmount } = render(<AuthScreen initialized onAuthenticated={onAuth} />);
    await waitFor(() => expect(screen.getByText(/DesignTeam/)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/you@company\.com/), { target: { value: "newbie@example.com" } });
    fireEvent.change(screen.getByPlaceholderText(/Alex Chen|林希/), { target: { value: "Newbie" } });
    const pwInputs = document.querySelectorAll("input[type='password']");
    fireEvent.change(pwInputs[0], { target: { value: "password123" } });
    fireEvent.change(pwInputs[1], { target: { value: "password123" } });
    fireEvent.click(screen.getByRole("button", { name: /Create account & bind invite|创建账号并绑定邀请/ }));
    await waitFor(() => expect(window.sessionStorage.getItem("oncue.pending_invite_code")).toBe("INV_BOUND_123"));
    expect(window.location.search).toContain("invite=INV_BOUND_123");
    expect(screen.getByText(/invite bound|绑定邀请码/)).toBeTruthy();
    unmount();

    // InboxView displays shadow_task_count on bound link invites
    render(
      <InboxView
        cancelledNotices={[]}
        conflicts={[]}
        pendingConfirm={[]}
        slotRequests={[]}
        myRebalances={[]}
        teamAApprovals={[]}
        incomingInvites={{
          scope_invites: [
            {
              invite_id: "inv_l_1",
              invite_kind: "link",
              scope_id: "sc_1",
              scope_name: "DesignTeam",
              inviter_name: "Lead",
              shadow_user_id: "sh_1",
              shadow_display_name: "Ghost",
              shadow_task_count: 3,
              status: "pending",
              expires_at: "2027-01-01T00:00:00Z",
              created_at: "2026-12-27T00:00:00Z",
            },
          ],
          org_invites: [],
        }}
        scopesById={{}}
        membersMap={{}}
        membersByScope={{}}
        currentUserId="u_new"
        onTaskAction={() => {}}
        onRebalanceDecide={async () => {}}
        onRebalanceTeamARespond={async () => {}}
        onRebalanceWithdraw={async () => {}}
      />
    );
    expect(screen.getByText(/3/)).toBeTruthy();
    expect(screen.getByText(/Ghost/)).toBeTruthy();
    window.history.replaceState({}, "", "/");
  });

  it("clears submitting state immediately when a quote is invalidated and prevents stale quotes from clearing newer submissions", async () => {
    const baseSettings = {
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      grace_period_days: 3,
      contact_email: "",
      invoice_note: "",
    };
    vi.spyOn(api, "listOrganizations").mockResolvedValue({ items: [] });
    vi.spyOn(billingApi, "getMe").mockResolvedValue({
      settings: baseSettings,
      subscription: {
        subscription_id: null,
        subject_type: "user",
        subject_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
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
        subject_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
        subscription_status: "free",
        daily_ai_limit: 20,
        used_ai_today: 0,
        remaining_ai_today: 20,
        max_team_members: 5,
        max_org_seats: null,
        max_free_orgs: 2,
        max_attachment_bytes: 10485760,
        max_storage_bytes: 209715200,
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
          plan_id: "plan_a",
          subject_type: "user",
          display_name: "Alpha",
          description: "",
          currency: "CNY",
          monthly_price_cents: 3900,
          yearly_price_cents: 39000,
          pricing_overrides: {},
          gateway_price_map: {},
          daily_ai_limit: 200,
          max_team_members: 10,
          max_org_seats: null,
          max_free_orgs: 2,
          max_attachment_bytes: 52428800,
          max_storage_bytes: 5368709120,
          features: [],
          is_active: true,
          is_default_free: false,
          sort_order: 10,
        },
        {
          plan_id: "plan_b",
          subject_type: "user",
          display_name: "Beta",
          description: "",
          currency: "CNY",
          monthly_price_cents: 7900,
          yearly_price_cents: 79000,
          pricing_overrides: {},
          gateway_price_map: {},
          daily_ai_limit: 500,
          max_team_members: 30,
          max_org_seats: null,
          max_free_orgs: 2,
          max_attachment_bytes: 104857600,
          max_storage_bytes: 10737418240,
          features: [],
          is_active: true,
          is_default_free: false,
          sort_order: 20,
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

    const quoteResolvers: Array<(val: Awaited<ReturnType<typeof billingApi.quoteCheckout>>) => void> = [];
    vi.spyOn(billingApi, "quoteCheckout").mockImplementation(
      () =>
        new Promise((res) => {
          quoteResolvers.push(res);
        }) as ReturnType<typeof billingApi.quoteCheckout>
    );

    const makeQuoteRes = (planId: string, planName: string, cycle: "monthly" | "yearly") => ({
      quote: {
        eligible: true,
        subject_type: "user" as const,
        subject_id: "u_1",
        plan_id: planId,
        plan_name: planName,
        billing_cycle: cycle,
        order_kind: "new" as const,
        currency: "CNY",
        standard_price_cents: 3900,
        credit_applied_cents: 0,
        amount_cents: 3900,
        current_plan_id: "free",
        current_plan_name: "Free",
        current_billing_cycle: "manual" as const,
        current_period_end: null,
        projected_period_start: "2026-12-27T00:00:00Z",
        projected_period_end: "2027-01-26T00:00:00Z",
        next_renewal_price_cents: 3900,
        quota_decreases: [],
        requires_quota_decrease_ack: false,
        scheduled_segments_count: 0,
        reason_code: null,
        reason_message: null,
        quote_snapshot_hash: `v1.9999999999.${planId}.${cycle}`,
        expires_at: "2026-12-27T01:00:00Z",
        credit_items: [],
      },
    });

    const caps = {
      api_version: "v1",
      server_version: "0.4.1",
      initialized: true,
      registration_open: true,
      storage_backend: "local",
      llm_configured: false,
      llm_roles: {},
      commercial: {
        edition: "commercial" as const,
        billing_enabled: true,
        subscription_management: true,
        checkout_enabled: true,
        quota_enforcement_enabled: true,
        extensions: [],
      },
    };
    const { rerender } = render(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    const buttonsBefore = await screen.findAllByRole("button", {
      name: /Select plan|Subscribe|立即开通|选择此方案/,
    });
    expect(buttonsBefore).toHaveLength(2);

    // Start quote on Alpha, then switch cycle before it resolves -> Alpha re-enables immediately
    fireEvent.click(buttonsBefore[0]);
    expect((buttonsBefore[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Yearly|按年/ }));
    await waitFor(() => {
      const enabledBtns = screen.getAllByRole("button", {
        name: /Select plan|Subscribe|立即开通|选择此方案/,
      });
      expect(enabledBtns).toHaveLength(2);
      expect((enabledBtns[0] as HTMLButtonElement).disabled).toBe(false);
    });

    // Start quote on Beta while Alpha's stale quote is still pending
    const buttonsYearly = screen.getAllByRole("button", {
      name: /Select plan|Subscribe|立即开通|选择此方案/,
    });
    fireEvent.click(buttonsYearly[1]);
    expect((buttonsYearly[1] as HTMLButtonElement).disabled).toBe(true);

    // Resolve stale Alpha quote -> must not open modal or clear Beta's submitting state
    await act(async () => {
      quoteResolvers[0](makeQuoteRes("plan_a", "Alpha", "monthly"));
    });
    expect(screen.queryByRole("button", { name: /Confirm & pay|确认并支付/ })).toBeNull();
    expect((buttonsYearly[1] as HTMLButtonElement).disabled).toBe(true);

    // Resolve Beta quote -> opens Beta quote modal and clears submitting state
    await act(async () => {
      quoteResolvers[1](makeQuoteRes("plan_b", "Beta", "yearly"));
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Confirm & pay|确认并支付/ })).toBeTruthy();
      expect(screen.getByText(/Beta（新购）|Beta \(New/)).toBeTruthy();
      expect((buttonsYearly[1] as HTMLButtonElement).disabled).toBe(false);
    });

    // Bumping billingSyncTick during an in-flight quote also re-enables the button immediately
    fireEvent.click(buttonsYearly[0]);
    expect((buttonsYearly[0] as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      useUIStore.getState().bumpBillingSync();
    });
    rerender(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    await waitFor(() => {
      const btnsAfterSync = screen.getAllByRole("button", {
        name: /Select plan|Subscribe|立即开通|选择此方案/,
      });
      expect(btnsAfterSync).toHaveLength(2);
      expect((btnsAfterSync[0] as HTMLButtonElement).disabled).toBe(false);
    });
    await act(async () => {
      quoteResolvers[2](makeQuoteRes("plan_a", "Alpha", "yearly"));
    });
    expect(screen.queryByRole("button", { name: /Confirm & pay|确认并支付/ })).toBeNull();
  });

  it("unifies catalog sequencing so stale currency or loadData listPlans responses never overwrite newer prices or channels", async () => {
    const currencies = [
      { code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true },
      { code: "USD", symbol: "$", name: "USD", minor_unit: 2, enabled: true },
    ];
    const baseSettings = {
      default_currency: "CNY",
      enabled_currencies: currencies,
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      grace_period_days: 3,
      contact_email: "",
      invoice_note: "",
    };
    const makeCatalog = (usdCents: number, channels: Array<{ channel_id: string; display_name: string; supported_currencies: string[] }>) => ({
      default_currency: "CNY",
      enabled_currencies: currencies,
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      plans: [
        {
          plan_id: "pro",
          subject_type: "user" as const,
          display_name: "Pro",
          description: "",
          currency: "CNY",
          monthly_price_cents: 3900,
          yearly_price_cents: 39000,
          pricing_overrides: {
            USD: { monthly_price_cents: usdCents, yearly_price_cents: usdCents * 10 },
          },
          gateway_price_map: {},
          daily_ai_limit: 300,
          max_team_members: 20,
          max_org_seats: null,
          max_free_orgs: 2,
          max_attachment_bytes: 52428800,
          max_storage_bytes: 5368709120,
          features: [],
          is_active: true,
          is_default_free: false,
          sort_order: 10,
        },
      ],
      channels: channels.map((ch) => ({
        ...ch,
        environment: "sandbox" as const,
        checkout_mode: "redirect" as const,
      })),
    });

    vi.spyOn(api, "listOrganizations").mockResolvedValue({ items: [] });
    vi.spyOn(billingApi, "getMe").mockResolvedValue({
      settings: baseSettings,
      subscription: {
        subscription_id: null,
        subject_type: "user",
        subject_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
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
        subject_id: "u_1",
        plan_id: "free",
        plan_name: "Free",
        subscription_status: "free",
        daily_ai_limit: 20,
        used_ai_today: 0,
        remaining_ai_today: 20,
        max_team_members: 5,
        max_org_seats: null,
        max_free_orgs: 2,
        max_attachment_bytes: 10485760,
        max_storage_bytes: 209715200,
        used_storage_bytes: 0,
      },
      orders: [],
    });

    let resolveStaleCurrency!: (val: Awaited<ReturnType<typeof billingApi.listPlans>>) => void;
    let resolveStaleLoadData!: (val: Awaited<ReturnType<typeof billingApi.listPlans>>) => void;
    let callIdx = 0;
    vi.spyOn(billingApi, "listPlans").mockImplementation(() => {
      callIdx++;
      if (callIdx === 1) {
        // Initial loadData (CNY)
        return Promise.resolve(
          makeCatalog(600, [
            { channel_id: "alipay", display_name: "Alipay", supported_currencies: ["CNY"] },
            { channel_id: "stripe", display_name: "Stripe", supported_currencies: ["CNY", "USD"] },
          ])
        );
      }
      if (callIdx === 2) {
        // Forward race: delayed currency switch to USD ($6.00)
        return new Promise((res) => {
          resolveStaleCurrency = res;
        }) as ReturnType<typeof billingApi.listPlans>;
      }
      if (callIdx === 3) {
        // Newer loadData after billingSyncTick ($9.00)
        return Promise.resolve(
          makeCatalog(900, [
            { channel_id: "stripe", display_name: "Stripe", supported_currencies: ["CNY", "USD"] },
          ])
        );
      }
      if (callIdx === 4) {
        // Reverse race: delayed loadData ($5.00, CNY-only Alipay)
        return new Promise((res) => {
          resolveStaleLoadData = res;
        }) as ReturnType<typeof billingApi.listPlans>;
      }
      // Newer currency switch to USD ($12.00, Stripe)
      return Promise.resolve(
        makeCatalog(1200, [
          { channel_id: "stripe", display_name: "Stripe", supported_currencies: ["USD"] },
        ])
      );
    });

    const caps = {
      api_version: "v1",
      server_version: "0.4.1",
      initialized: true,
      registration_open: true,
      storage_backend: "local",
      llm_configured: false,
      llm_roles: {},
      commercial: {
        edition: "commercial" as const,
        billing_enabled: true,
        subscription_management: true,
        checkout_enabled: true,
        quota_enforcement_enabled: true,
        extensions: [],
      },
    };
    const { rerender } = render(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText(/¥39\.00/)).toBeTruthy());

    // Forward race: currency switch -> delayed $6.00; billingSyncTick -> $9.00; stale $6.00 arrives
    fireEvent.click(screen.getByRole("combobox", { name: /Currency|币种/ }));
    fireEvent.click(await screen.findByRole("option", { name: /USD/ }));
    await act(async () => {
      useUIStore.getState().bumpBillingSync();
    });
    rerender(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    await waitFor(() => expect(screen.getByText(/\$9\.00/)).toBeTruthy());

    await act(async () => {
      resolveStaleCurrency(
        makeCatalog(600, [
          { channel_id: "stripe", display_name: "Stripe", supported_currencies: ["CNY", "USD"] },
        ])
      );
    });
    expect(screen.getByText(/\$9\.00/)).toBeTruthy();
    expect(screen.queryByText(/\$6\.00/)).toBeNull();

    // Reverse race: loadData -> delayed $5.00 CNY-only; currency switch -> $12.00 USD/Stripe; stale loadData arrives
    await act(async () => {
      useUIStore.getState().bumpBillingSync();
    });
    rerender(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("combobox", { name: /Currency|币种/ }));
    fireEvent.click(await screen.findByRole("option", { name: /USD/ }));
    await waitFor(() => expect(screen.getByText(/\$12\.00/)).toBeTruthy());
    expect(screen.getByRole("combobox", { name: /Payment|支付/ }).textContent).toContain("Stripe");

    await act(async () => {
      resolveStaleLoadData(
        makeCatalog(500, [
          { channel_id: "alipay", display_name: "Alipay", supported_currencies: ["CNY"] },
        ])
      );
    });
    expect(screen.getByText(/\$12\.00/)).toBeTruthy();
    expect(screen.queryByText(/\$5\.00/)).toBeNull();
    expect(screen.getByRole("combobox", { name: /Payment|支付/ }).textContent).toContain("Stripe");
  });

  it("resets BillingTab to personal billing when org ownership is lost or archived without spurious error toast (#9)", async () => {
    const ownedOrg: Organization = {
      org_id: "org_r9",
      name: "OwnedOrg",
      slug: "owned-r9",
      status: "active",
      created_by: "u_1",
      my_role: "OWNER",
      my_status: "active",
      archived_at: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    let orgsState: Organization[] = [ownedOrg];
    vi.spyOn(api, "listOrganizations").mockImplementation(async () => ({ items: orgsState }));
    const baseSettings = {
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      grace_period_days: 3,
      contact_email: "",
      invoice_note: "",
    };
    const makeSummary = (st: "user" | "organization", sid: string) => ({
      settings: baseSettings,
      subscription: {
        subscription_id: null,
        subject_type: st,
        subject_id: sid,
        plan_id: "free",
        plan_name: st === "organization" ? "OrgFree" : "PersonalFree",
        billing_cycle: "manual" as const,
        status: "free" as const,
        channel_id: "",
        external_subscription_active: false,
        current_period_start: null,
        current_period_end: null,
        cancel_at_period_end: false,
      },
      entitlement: {
        subject_type: st,
        subject_id: sid,
        plan_id: "free",
        plan_name: st === "organization" ? "OrgFree" : "PersonalFree",
        subscription_status: "free" as const,
        daily_ai_limit: 20,
        used_ai_today: 0,
        remaining_ai_today: 20,
        max_team_members: 5,
        max_org_seats: null,
        max_free_orgs: 2,
        max_attachment_bytes: 10485760,
        max_storage_bytes: 209715200,
        used_storage_bytes: 0,
      },
      orders: [],
    });
    vi.spyOn(billingApi, "getMe").mockResolvedValue(makeSummary("user", "u_1"));
    const getOrgSpy = vi
      .spyOn(billingApi, "getOrgBilling")
      .mockResolvedValue(makeSummary("organization", "org_r9"));
    vi.spyOn(billingApi, "listPlans").mockResolvedValue({
      default_currency: "CNY",
      enabled_currencies: [{ code: "CNY", symbol: "¥", name: "CNY", minor_unit: 2, enabled: true }],
      enforcement_enabled: true,
      subscription_management_enabled: true,
      checkout_enabled: true,
      plans: [],
      channels: [],
    });
    const pushToastSpy = vi.spyOn(useUIStore.getState(), "pushToast");

    const caps = {
      api_version: "v1",
      server_version: "0.4.1",
      initialized: true,
      registration_open: true,
      storage_backend: "local",
      llm_configured: false,
      llm_roles: {},
      commercial: {
        edition: "commercial" as const,
        billing_enabled: true,
        subscription_management: true,
        checkout_enabled: true,
        quota_enforcement_enabled: true,
        extensions: [],
      },
    };
    const { rerender } = render(<BillingTab open capabilities={caps} onChanged={() => {}} />);
    const switcher = await screen.findByRole("combobox", { name: /Billing subject|计费主体/ });
    fireEvent.click(switcher);
    fireEvent.click(await screen.findByRole("option", { name: /OwnedOrg/ }));
    await waitFor(() => expect(screen.getByText("OrgFree")).toBeTruthy());

    // Ownership transferred / org archived -> listOrganizations no longer includes active owned org.
    orgsState = [{ ...ownedOrg, status: "archived" as const }];
    const orgCallsBefore = getOrgSpy.mock.calls.length;
    getOrgSpy.mockRejectedValue(new Error("403 forbidden"));
    await act(async () => {
      useUIStore.getState().bumpBillingSync();
    });
    rerender(<BillingTab open capabilities={caps} onChanged={() => {}} />);

    await waitFor(() => expect(screen.getByText("PersonalFree")).toBeTruthy());
    expect(getOrgSpy.mock.calls.length).toBe(orgCallsBefore);
    expect(pushToastSpy).not.toHaveBeenCalled();
  });
});
