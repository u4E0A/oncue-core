import type { AdminAuditLogItem } from "../../lib/types";
import { ACTION_LABELS, formatDateTime } from "./adminShared";

interface AuditLogsTabProps {
  auditFilter: string;
  setAuditFilter: (val: string) => void;
  auditLogs: AdminAuditLogItem[];
}

export function AuditLogsTab({ auditFilter, setAuditFilter, auditLogs }: AuditLogsTabProps) {
  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5">
          {[
            { value: "", label: "全部" },
            { value: "admin.", label: "后台管理" },
            { value: "settings.", label: "策略与邮件" },
            { value: "prompt.", label: "Prompt 策略" },
            { value: "user.", label: "账号管理" },
            { value: "cli.", label: "CLI 操作" },
          ].map((opt) => (
            <button
              key={opt.label}
              type="button"
              onClick={() => setAuditFilter(opt.value)}
              className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                auditFilter === opt.value
                  ? "bg-white font-medium text-[#111827] shadow-2xs"
                  : "text-[#6B7280] hover:text-[#111827]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-[#6B7280]">最近 {auditLogs.length} 条记录</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
              <th className="w-40 px-4 py-2.5 font-medium">时间</th>
              <th className="w-32 px-4 py-2.5 font-medium">操作者</th>
              <th className="w-28 px-4 py-2.5 font-medium">事件</th>
              <th className="px-4 py-2.5 font-medium">详情</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB]">
            {auditLogs.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-[#9CA3AF]">
                  暂无审计记录
                </td>
              </tr>
            ) : (
              auditLogs.map((log) => (
                <tr key={log.log_id}>
                  <td className="font-mono-num px-4 py-2.5 text-[#6B7280]">
                    {formatDateTime(log.created_at)}
                  </td>
                  <td className="font-mono-num px-4 py-2.5 text-[#111827]">
                    {log.actor_label}
                  </td>
                  <td className="px-4 py-2.5 text-[#4B5563]">
                    {ACTION_LABELS[log.action] || log.action}
                  </td>
                  <td className="px-4 py-2.5 text-[#111827]">{log.summary}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
