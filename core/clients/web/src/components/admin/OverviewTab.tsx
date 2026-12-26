import { formatIntlList, useT } from "../../i18n";
import type {
  AdminAuditLogItem,
  AdminRuntimeStatus,
  AdminSettings,
  AdminStats,
  CommercialInfo,
} from "../../lib/types";
import {
  formatAuditSummary,
  formatBytes,
  formatDateTime,
  getActionLabel,
  getRegLabel,
  type AdminNav,
} from "./adminShared";

interface OverviewTabProps {
  stats: AdminStats;
  settings: AdminSettings;
  storageBackend?: "sqlite" | "postgresql" | "mysql";
  blobBackend?: "local" | "s3";
  runtime?: AdminRuntimeStatus | null;
  commercial: CommercialInfo | null;
  auditLogs: AdminAuditLogItem[];
  onNavigate: (nav: AdminNav) => void;
}

const STORAGE_BACKEND_LABELS: Record<"sqlite" | "postgresql" | "mysql", string> = {
  sqlite: "SQLite WAL",
  postgresql: "PostgreSQL",
  mysql: "MySQL",
};

export function OverviewTab({
  stats,
  settings,
  storageBackend = "sqlite",
  blobBackend = "local",
  runtime,
  commercial,
  auditLogs,
  onNavigate,
}: OverviewTabProps) {
  const { t, tPlural } = useT();
  const siteBrandName = settings.site_name?.trim() || "OnCue";
  const extensionSummary =
    commercial && commercial.extensions.length > 0
      ? formatIntlList(commercial.extensions.map((e) => `${e.display_name} (${e.version})`))
      : t("common.action.none");
  const blobBackendLabel =
    blobBackend === "s3" ? t("admin.overview.blobS3") : t("admin.overview.blobLocal");

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 divide-y divide-[#E5E7EB] overflow-hidden rounded-lg border border-[#E5E7EB] bg-white md:grid-cols-4 md:divide-x md:divide-y-0">
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">{t("admin.overview.usersTotal")}</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.total_users}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {t("admin.overview.usersBreakdown", {
              active: stats.active_users,
              disabled: stats.disabled_users,
            })}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">{t("admin.overview.sessions")}</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.active_sessions}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {t("admin.overview.adminSessions", { count: stats.active_admin_sessions })}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">{t("admin.overview.tasksAndScopes")}</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.total_tasks}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {tPlural("admin.overview.scopesCount", stats.total_scopes)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">{t("admin.overview.dbSize")}</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {formatBytes(stats.db_size_bytes)}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {STORAGE_BACKEND_LABELS[storageBackend] ?? "SQLite WAL"}
          </div>
        </div>
      </div>

      <section>
        <h2 className="mb-2.5 text-xs font-semibold text-[#111827]">
          {t("admin.overview.statusHeading")}
        </h2>
        <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] text-xs">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.siteLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {siteBrandName} ·{" "}
                {settings.public_base_url || t("admin.overview.followCurrentOrigin")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("site")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.extensionsLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="text-[#111827]">{extensionSummary}</span>
              {commercial?.billing_enabled && (
                <button
                  type="button"
                  onClick={() => onNavigate("billing")}
                  className="shrink-0 text-[#0E7490] hover:underline"
                >
                  {t("admin.overview.configure")}
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.blobLabel")}</span>
            <span className="font-mono-num text-[#111827]">
              {tPlural("admin.overview.blobSummary", stats.total_attachments ?? 0, {
                backend: blobBackendLabel,
                size: formatBytes(stats.attachment_size_bytes ?? 0),
              })}
            </span>
          </div>
          {runtime && (
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-[#6B7280]">{t("admin.overview.runtimeLabel")}</span>
              <span className="font-mono-num text-[#111827]">
                {runtime.coordination_mode === "redis"
                  ? `${t("admin.overview.coordRedis")} · ${
                      runtime.redis_healthy
                        ? t("admin.overview.redisHealthy")
                        : t("admin.overview.redisUnhealthy")
                    }`
                  : t("admin.overview.coordMemory")}
                {runtime.node_id ? ` · ${runtime.node_id}` : ""}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.regLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {getRegLabel(settings.registration_mode)}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("auth")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.emailVerifLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {settings.email_verification_required
                  ? t("admin.overview.enabled")
                  : t("admin.overview.disabled")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("auth")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.smtpLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {settings.smtp_configured
                  ? `${settings.smtp_host}:${settings.smtp_port}`
                  : t("admin.overview.notConfigured")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("mail")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.llmLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {settings.llm_configured
                  ? `${settings.llm_model || t("admin.overview.llmSourceEnv")} (${settings.llm_source === "admin_db" ? t("admin.overview.llmSourceDb") : t("admin.overview.llmSourceEnv")})`
                  : t("admin.overview.notConfigured")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("ai")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-[#6B7280]">{t("admin.overview.byokLabel")}</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {settings.allow_user_byok
                  ? t("admin.overview.byokOn")
                  : t("admin.overview.byokOff")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("ai")}
                className="shrink-0 text-[#0E7490] hover:underline"
              >
                {t("admin.overview.configure")}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#111827]">
            {t("admin.overview.recentHeading")}
          </h2>
          <button
            type="button"
            onClick={() => onNavigate("audit")}
            className="text-xs text-[#6B7280] hover:text-[#111827]"
          >
            {t("admin.overview.viewAll")}
          </button>
        </div>
        <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
          {auditLogs.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#9CA3AF]">
              {t("admin.overview.noActivity")}
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <tbody className="divide-y divide-[#E5E7EB]">
                {auditLogs.slice(0, 5).map((log) => (
                  <tr key={log.log_id}>
                    <td className="font-mono-num w-36 px-4 py-2.5 text-[#6B7280]">
                      {formatDateTime(log.created_at)}
                    </td>
                    <td className="font-mono-num w-28 px-4 py-2.5 text-[#111827]">
                      {log.actor_label}
                    </td>
                    <td className="w-28 px-4 py-2.5 text-[#6B7280]">
                      {getActionLabel(log.action)}
                    </td>
                    <td className="px-4 py-2.5 text-[#111827]">{formatAuditSummary(log)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
