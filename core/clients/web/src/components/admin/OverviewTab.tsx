import type { AdminAuditLogItem, AdminSettings, AdminStats, CommercialInfo } from "../../lib/types";
import { ACTION_LABELS, REG_LABELS, formatBytes, formatDateTime, type AdminNav } from "./adminShared";

interface OverviewTabProps {
  stats: AdminStats;
  settings: AdminSettings;
  storageBackend?: "sqlite" | "postgresql" | "mysql";
  blobBackend?: "local" | "s3";
  commercial: CommercialInfo | null;
  auditLogs: AdminAuditLogItem[];
  onNavigate: (nav: AdminNav) => void;
}

const STORAGE_BACKEND_LABELS: Record<"sqlite" | "postgresql" | "mysql", string> = {
  sqlite: "SQLite WAL",
  postgresql: "PostgreSQL",
  mysql: "MySQL",
};

const BLOB_BACKEND_LABELS: Record<"local" | "s3", string> = {
  local: "本地存储",
  s3: "S3 / MinIO",
};

export function OverviewTab({
  stats,
  settings,
  storageBackend = "sqlite",
  blobBackend = "local",
  commercial,
  auditLogs,
  onNavigate,
}: OverviewTabProps) {
  const siteBrandName = settings.site_name?.trim() || "OnCue";
  const extensionSummary =
    commercial && commercial.extensions.length > 0
      ? commercial.extensions.map((e) => `${e.display_name} (${e.version})`).join("、")
      : "无";

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 divide-y divide-[#E5E7EB] overflow-hidden rounded-lg border border-[#E5E7EB] bg-white md:grid-cols-4 md:divide-x md:divide-y-0">
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">用户总数</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.total_users}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {stats.active_users} 正常 · {stats.disabled_users} 禁用
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">活跃会话</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.active_sessions}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            管理会话 {stats.active_admin_sessions}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">空间与任务</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {stats.total_tasks}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">{stats.total_scopes} 个工作空间</div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[#6B7280]">数据库体积</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[#111827]">
            {formatBytes(stats.db_size_bytes)}
          </div>
          <div className="mt-1 text-[11px] text-[#6B7280]">
            {STORAGE_BACKEND_LABELS[storageBackend] ?? "SQLite WAL"}
          </div>
        </div>
      </div>

      <section>
        <h2 className="mb-2.5 text-xs font-semibold text-[#111827]">系统配置状态</h2>
        <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] text-xs">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">站点名称与公开域名</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {siteBrandName}
                {settings.public_base_url ? ` · ${settings.public_base_url}` : " · 跟随当前访问地址"}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("site")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">已加载扩展</span>
            <div className="flex items-center gap-4">
              <span className="text-[#111827]">{extensionSummary}</span>
              {commercial?.billing_enabled && (
                <button
                  type="button"
                  onClick={() => onNavigate("billing")}
                  className="text-[#0E7490] hover:underline"
                >
                  配置
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">附件对象存储</span>
            <span className="font-mono-num text-[#111827]">
              {BLOB_BACKEND_LABELS[blobBackend] ?? "本地存储"} · {stats.total_attachments ?? 0} 个（
              {formatBytes(stats.attachment_size_bytes ?? 0)}）
            </span>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">注册策略</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {REG_LABELS[settings.registration_mode]}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("auth")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">注册邮箱验证</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {settings.email_verification_required ? "已开启" : "未开启"}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("auth")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">SMTP 发信</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {settings.smtp_configured
                  ? `${settings.smtp_host}:${settings.smtp_port}`
                  : "未配置"}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("mail")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">官方 AI 模型</span>
            <div className="flex items-center gap-4">
              <span className="font-mono-num text-[#111827]">
                {settings.llm_configured
                  ? `${settings.llm_model || "环境变量"} (${settings.llm_source === "admin_db" ? "后台托管" : "环境默认"})`
                  : "未配置"}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("ai")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-[#6B7280]">客户端自定义 API Key (BYOK)</span>
            <div className="flex items-center gap-4">
              <span className="font-medium text-[#111827]">
                {settings.allow_user_byok ? "已开放" : "已关闭（仅官方托管）"}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("ai")}
                className="text-[#0E7490] hover:underline"
              >
                配置
              </button>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#111827]">最近操作</h2>
          <button
            type="button"
            onClick={() => onNavigate("audit")}
            className="text-xs text-[#6B7280] hover:text-[#111827]"
          >
            查看全部 →
          </button>
        </div>
        <div className="overflow-hidden rounded-lg border border-[#E5E7EB]">
          {auditLogs.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#9CA3AF]">暂无记录</div>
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
                    <td className="w-24 px-4 py-2.5 text-[#6B7280]">
                      {ACTION_LABELS[log.action] || log.action}
                    </td>
                    <td className="px-4 py-2.5 text-[#111827]">{log.summary}</td>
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
