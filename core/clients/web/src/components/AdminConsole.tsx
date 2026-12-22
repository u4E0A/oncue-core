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

const LazyBillingTab = lazy(() =>
  import("./admin/BillingTab").then((m) => ({ default: m.BillingTab }))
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
    userTotal: s.userTotal,
    quotaEnabled: s.quotaEnabled,
    billingEnabled: s.billingEnabled,
  });
  const siteBrandName = s.settings.site_name?.trim() || "OnCue";
  const activeNavMeta = navItems.find((i) => i.id === s.nav) ?? navItems[0];
  const selectedUser = s.selectedUserId
    ? s.users.find((u) => u.user_id === s.selectedUserId) ?? null
    : null;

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
          <span className="text-[11px] text-[#9CA3AF]">实时事件同步</span>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-6">
          {s.nav === "overview" && (
            <OverviewTab
              stats={s.stats}
              settings={s.settings}
              storageBackend={s.storageBackend}
              blobBackend={s.blobBackend}
              commercial={s.commercial}
              auditLogs={s.auditLogs}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "site" && (
            <SiteSettingsTab
              stats={s.stats}
              storageBackend={s.storageBackend}
              publicBaseUrl={s.publicBaseUrl}
              setPublicBaseUrl={s.setPublicBaseUrl}
              siteName={s.siteName}
              setSiteName={s.setSiteName}
              siteSubtitle={s.siteSubtitle}
              setSiteSubtitle={s.setSiteSubtitle}
              announcementBanner={s.announcementBanner}
              setAnnouncementBanner={s.setAnnouncementBanner}
              notifyOnBanner={s.notifyOnBanner}
              setNotifyOnBanner={s.setNotifyOnBanner}
              footerText={s.footerText}
              setFooterText={s.setFooterText}
              icpNumber={s.icpNumber}
              setIcpNumber={s.setIcpNumber}
              icpUrl={s.icpUrl}
              setIcpUrl={s.setIcpUrl}
              defaultTimezone={s.defaultTimezone}
              setDefaultTimezone={s.setDefaultTimezone}
              siteDirty={s.siteDirty}
              savingSite={s.savingSite}
              onSaveSite={s.handleSaveSite}
              downloadingBackup={s.downloadingBackup}
              onDownloadBackup={s.handleDownloadBackup}
              onBroadcastDone={async () => {
                await s.loadConsoleData({ preserveDirty: true });
              }}
            />
          )}

          {s.nav === "users" && (
            <UsersTab
              users={s.users}
              total={s.userTotal}
              page={s.userPage}
              pageSize={USER_PAGE_SIZE}
              onPageChange={s.setUserPage}
              userQuery={s.userQuery}
              setUserQuery={(q) => {
                s.setUserPage(0);
                s.setUserQuery(q);
              }}
              userStatus={s.userStatus}
              setUserStatus={(st) => {
                s.setUserPage(0);
                s.setUserStatus(st);
              }}
              quotaEnabled={s.quotaEnabled}
              onSelectUser={s.setSelectedUserId}
            />
          )}

          {s.nav === "auth" && (
            <AuthPolicyTab
              settings={s.settings}
              regMode={s.regMode}
              setRegMode={s.setRegMode}
              emailVerifReq={s.emailVerifReq}
              setEmailVerifReq={s.setEmailVerifReq}
              authDirty={s.authDirty}
              savingAuth={s.savingAuth}
              onSaveAuth={s.handleSaveAuthPolicy}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "ai" && (
            <AiConfigTab
              settings={s.settings}
              quotaEnabled={s.quotaEnabled}
              llmBaseUrl={s.llmBaseUrl}
              setLlmBaseUrl={s.setLlmBaseUrl}
              llmModel={s.llmModel}
              setLlmModel={s.setLlmModel}
              llmPlanningModel={s.llmPlanningModel}
              setLlmPlanningModel={s.setLlmPlanningModel}
              llmNegModel={s.llmNegModel}
              setLlmNegModel={s.setLlmNegModel}
              llmApiKey={s.llmApiKey}
              setLlmApiKey={s.setLlmApiKey}
              clearLlmApiKey={s.clearLlmApiKey}
              setClearLlmApiKey={s.setClearLlmApiKey}
              allowUserByok={s.allowUserByok}
              setAllowUserByok={s.setAllowUserByok}
              freeDailyAiLimit={s.freeDailyAiLimit}
              setFreeDailyAiLimit={s.setFreeDailyAiLimit}
              proDailyAiLimit={s.proDailyAiLimit}
              setProDailyAiLimit={s.setProDailyAiLimit}
              aiDirty={s.aiDirty}
              savingAi={s.savingAi}
              testingAi={s.testingAi}
              setTestingAi={s.setTestingAi}
              aiTestResult={s.aiTestResult}
              setAiTestResult={s.setAiTestResult}
              onSaveAi={s.handleSaveAi}
            />
          )}

          {s.nav === "prompts" && (
            <PromptsTab
              prompts={s.prompts}
              promptsLoading={s.promptsLoading}
              selectedPromptKey={s.selectedPromptKey}
              onSelectPromptKey={s.setSelectedPromptKey}
              promptDraft={s.promptDraft}
              setPromptDraft={s.setPromptDraft}
              promptNote={s.promptNote}
              setPromptNote={s.setPromptNote}
              savingPrompt={s.savingPrompt}
              onSavePrompt={s.handleSavePrompt}
              onRollbackPrompt={s.handleRollbackPrompt}
            />
          )}

          {s.nav === "mail" && (
            <MailTab
              settings={s.settings}
              smtpHost={s.smtpHost}
              setSmtpHost={s.setSmtpHost}
              smtpPort={s.smtpPort}
              setSmtpPort={s.setSmtpPort}
              smtpUsername={s.smtpUsername}
              setSmtpUsername={s.setSmtpUsername}
              smtpPassword={s.smtpPassword}
              setSmtpPassword={s.setSmtpPassword}
              clearSmtpPassword={s.clearSmtpPassword}
              setClearSmtpPassword={s.setClearSmtpPassword}
              smtpFrom={s.smtpFrom}
              setSmtpFrom={s.setSmtpFrom}
              smtpUseTls={s.smtpUseTls}
              setSmtpUseTls={s.setSmtpUseTls}
              mailDirty={s.mailDirty}
              savingMail={s.savingMail}
              onSaveMail={s.handleSaveMail}
              onNavigate={s.setNav}
            />
          )}

          {s.nav === "billing" && s.billingEnabled && (
            <Suspense
              fallback={
                <div className="py-10 text-center text-xs text-[#6B7280]">加载商业计费面板…</div>
              }
            >
              <LazyBillingTab
                syncTick={s.adminSyncTick}
                onMutated={() => {
                  void s.loadConsoleData({ preserveDirty: true });
                  onSettingsUpdated?.();
                }}
              />
            </Suspense>
          )}

          {s.nav === "audit" && (
            <AuditLogsTab
              auditFilter={s.auditFilter}
              setAuditFilter={(val) => {
                s.setAuditPage(0);
                s.setAuditFilter(val);
              }}
              auditQuery={s.auditQuery}
              setAuditQuery={(q) => {
                s.setAuditPage(0);
                s.setAuditQuery(q);
              }}
              auditLogs={s.auditLogs}
              total={s.auditTotal}
              page={s.auditPage}
              pageSize={AUDIT_PAGE_SIZE}
              onPageChange={s.setAuditPage}
            />
          )}
        </main>
      </div>

      <UserDrawer
        selectedUser={selectedUser}
        currentUserId={user.user_id}
        quotaEnabled={s.quotaEnabled}
        onClose={() => s.setSelectedUserId(null)}
        onMutated={async () => {
          await s.loadConsoleData({ preserveDirty: true });
        }}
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
