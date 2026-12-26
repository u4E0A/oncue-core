import { lazy, Suspense } from "react";
import type { User } from "../lib/types";
import { AdminReAuthModal } from "./admin/AdminReAuthModal";
import { AdminSidebar, getAdminNavItems } from "./admin/AdminSidebar";
import { AdminStepUpScreen } from "./admin/AdminStepUpScreen";
import { AiConfigTab } from "./admin/AiConfigTab";
import { AuditLogsTab } from "./admin/AuditLogsTab";
import { AuthPolicyTab } from "./admin/AuthPolicyTab";
import { MailTab } from "./admin/MailTab";
import { OverviewTab } from "./admin/OverviewTab";
import { PromptsTab } from "./admin/PromptsTab";
import { SiteSettingsTab } from "./admin/SiteSettingsTab";
import { UserDrawer } from "./admin/UserDrawer";
import { UsersTab } from "./admin/UsersTab";
import {
  AUDIT_PAGE_SIZE,
  USER_PAGE_SIZE,
  useAdminConsoleState,
} from "./admin/useAdminConsoleState";

import { ensureOptionalNamespace, useT } from "../i18n";

const LazyBillingTab = lazy(() =>
  Promise.all([
    ensureOptionalNamespace("billing"),
    import("./admin/BillingTab"),
  ]).then(([, m]) => ({ default: m.BillingTab }))
);

interface AdminConsoleProps {
  user: User | null;
  userLoading: boolean;
  adminEnabled: boolean;
  onSettingsUpdated?: () => void;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

export function AdminConsole({
  user,
  userLoading,
  adminEnabled,
  onSettingsUpdated,
  onBackWorkspace,
  onGoLogin,
}: AdminConsoleProps) {
  const { t } = useT();
  const s = useAdminConsoleState({ user, adminEnabled, onSettingsUpdated });

  if (
    userLoading ||
    s.stepUpChecking ||
    !adminEnabled ||
    !user ||
    !user.is_instance_admin ||
    !s.stats ||
    !s.settings
  ) {
    return (
      <AdminStepUpScreen
        user={user}
        userLoading={userLoading}
        stepUpChecking={s.stepUpChecking}
        adminEnabled={adminEnabled}
        stepUpPassword={s.stepUpPassword}
        setStepUpPassword={s.setStepUpPassword}
        stepUpError={s.stepUpError}
        stepUpSubmitting={s.stepUpSubmitting}
        onStepUp={s.handleStepUp}
        onBackWorkspace={onBackWorkspace}
        onGoLogin={onGoLogin}
      />
    );
  }

  const navItems = getAdminNavItems({
    userTotal: s.stats.total_users,
    quotaEnabled: s.quotaEnabled,
    billingEnabled: s.billingEnabled,
  });
  const siteBrandName = s.settings.site_name?.trim() || "OnCue";
  const activeNavMeta = navItems.find((i) => i.id === s.nav) ?? navItems[0];

  return (
    <div className="flex min-h-screen flex-col bg-[#FFFFFF] text-[#111827] md:flex-row">
      <AdminSidebar
        siteBrandName={siteBrandName}
        user={user}
        nav={s.nav}
        setNav={s.setNav}
        navItems={navItems}
        onBackWorkspace={onBackWorkspace}
        onLogoutSession={s.handleLogoutSession}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-13 items-center justify-between border-b border-[#E5E7EB] bg-white/95 px-6 backdrop-blur-xs">
          <h1 className="m-0 text-sm font-semibold text-[#111827]">{activeNavMeta.label}</h1>
          <span className="text-[11px] text-[#9CA3AF]">{t("admin.console.liveSync")}</span>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-6">
          {s.nav === "overview" && (
            <OverviewTab
              stats={s.stats}
              settings={s.settings}
              storageBackend={s.storageBackend}
              blobBackend={s.blobBackend}
              runtime={s.runtime}
              commercial={s.commercial}
              auditLogs={s.overviewAuditLogs}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "site" && (
            <SiteSettingsTab
              stats={s.stats}
              settings={s.settings}
              storageBackend={s.storageBackend}
              onSettingsSaved={s.handleSettingsSaved}
              onBroadcastDone={async () => {
                await s.loadConsoleData({ preserveDirty: true });
              }}
            />
          )}

          {s.nav === "users" && (
            <UsersTab
              syncTick={s.syncTick}
              pageSize={USER_PAGE_SIZE}
              quotaEnabled={s.quotaEnabled}
              onSelectUser={(_, u) => {
                if (u) s.setSelectedUser(u);
              }}
              onUsersLoaded={(items) => {
                s.setSelectedUser((prev) =>
                  prev ? items.find((item) => item.user_id === prev.user_id) ?? prev : null
                );
              }}
            />
          )}

          {s.nav === "auth" && (
            <AuthPolicyTab
              settings={s.settings}
              onSettingsSaved={s.handleSettingsSaved}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "ai" && (
            <AiConfigTab
              settings={s.settings}
              quotaEnabled={s.quotaEnabled}
              onSettingsSaved={s.handleSettingsSaved}
            />
          )}

          {s.nav === "prompts" && (
            <PromptsTab
              syncTick={s.syncTick}
              onPromptMutated={() => void s.loadConsoleData({ preserveDirty: true })}
            />
          )}

          {s.nav === "mail" && (
            <MailTab
              settings={s.settings}
              onSettingsSaved={s.handleSettingsSaved}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "billing" && s.billingEnabled && (
            <Suspense
              fallback={
                <div className="py-10 text-center text-xs text-[#6B7280]">
                  {t("admin.console.loadingBilling")}
                </div>
              }
            >
              <LazyBillingTab
                syncTick={s.syncTick}
                onMutated={() => {
                  void s.handleSettingsSaved();
                }}
              />
            </Suspense>
          )}

          {s.nav === "audit" && (
            <AuditLogsTab syncTick={s.syncTick} pageSize={AUDIT_PAGE_SIZE} />
          )}
        </main>
      </div>

      <UserDrawer
        selectedUser={s.selectedUser}
        currentUserId={user.user_id}
        quotaEnabled={s.quotaEnabled}
        onClose={() => s.setSelectedUser(null)}
        onMutated={s.triggerMutated}
      />

      <AdminReAuthModal
        open={s.stepUpExpiredModalOpen}
        onOpenChange={s.setStepUpExpiredModalOpen}
        reAuthPassword={s.reAuthPassword}
        setReAuthPassword={s.setReAuthPassword}
        reAuthError={s.reAuthError}
        reAuthSubmitting={s.reAuthSubmitting}
        onSubmit={s.handleInlineReAuth}
      />
    </div>
  );
}
