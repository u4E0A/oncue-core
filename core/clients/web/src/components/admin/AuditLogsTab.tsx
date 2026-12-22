import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useT } from "../../i18n";
import { adminApi } from "../../lib/adminApi";
import type { AdminAuditLogItem } from "../../lib/types";
import { formatAuditSummary, formatDateTime, getActionLabel } from "./adminShared";

interface AuditLogsTabProps {
  syncTick?: number;
  auditFilter?: string;
  setAuditFilter?: (val: string) => void;
  auditQuery?: string;
  setAuditQuery?: (val: string) => void;
  auditLogs?: AdminAuditLogItem[];
  total?: number;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
}

export function AuditLogsTab({
  syncTick = 0,
  auditFilter: controlledFilter,
  setAuditFilter: controlledSetFilter,
  auditQuery: controlledQuery,
  setAuditQuery: controlledSetQuery,
  auditLogs: controlledLogs,
  total: controlledTotal,
  page: controlledPage,
  pageSize = 50,
  onPageChange: controlledOnPageChange,
}: AuditLogsTabProps) {
  const { t, tPlural } = useT();
  const isControlled = controlledLogs !== undefined;
  const [localLogs, setLocalLogs] = useState<AdminAuditLogItem[]>([]);
  const [localTotal, setLocalTotal] = useState(0);
  const [localPage, setLocalPage] = useState(0);
  const [localFilter, setLocalFilter] = useState("");
  const [localQuery, setLocalQuery] = useState("");
  const loadedOnceRef = useRef(false);

  const auditLogs = controlledLogs ?? localLogs;
  const effectiveTotal = (isControlled ? controlledTotal : localTotal) ?? auditLogs.length;
  const page = controlledPage ?? localPage;
  const auditFilter = controlledFilter ?? localFilter;
  const auditQuery = controlledQuery ?? localQuery;
  const setAuditFilter = (val: string) => {
    if (controlledSetFilter) {
      controlledSetFilter(val);
    } else {
      setLocalPage(0);
      setLocalFilter(val);
    }
  };
  const setAuditQuery = controlledSetQuery ?? (isControlled ? undefined : (q: string) => {
    setLocalPage(0);
    setLocalQuery(q);
  });
  const onPageChange = controlledOnPageChange ?? (isControlled ? undefined : setLocalPage);

  useEffect(() => {
    if (isControlled) return;
    let cancelled = false;
    const runFetch = () => {
      adminApi
        .auditLogs(pageSize, localFilter || undefined, localQuery, localPage * pageSize)
        .then((res) => {
          if (cancelled) return;
          loadedOnceRef.current = true;
          setLocalLogs(res.items);
          setLocalTotal(res.total ?? res.items.length);
        })
        .catch(() => {});
    };
    if (!loadedOnceRef.current) {
      runFetch();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(runFetch, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isControlled, localFilter, localQuery, localPage, pageSize, syncTick]);

  const totalPages = Math.max(1, Math.ceil(effectiveTotal / pageSize));

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5">
          {[
            { value: "", label: t("admin.audit.filterAll") },
            { value: "admin.", label: t("admin.audit.filterAdmin") },
            { value: "settings.", label: t("admin.audit.filterSettings") },
            { value: "prompt.", label: t("admin.audit.filterPrompt") },
            { value: "user.", label: t("admin.audit.filterUser") },
            { value: "cli.", label: t("admin.audit.filterCli") },
          ].map((opt) => (
            <button
              key={opt.value}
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
        <div className="flex flex-wrap items-center gap-2">
          {setAuditQuery && (
            <div className="relative min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder={t("admin.audit.searchPlaceholder")}
                className="w-full rounded-md border border-[#E5E7EB] py-1 pl-8 pr-2.5 text-xs outline-none focus:border-[#111827]"
              />
            </div>
          )}
          <span className="font-mono-num text-[11px] text-[#6B7280]">
            {tPlural("admin.audit.count", effectiveTotal)}
          </span>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
              <th className="w-40 px-4 py-2.5 font-medium">{t("admin.audit.colTime")}</th>
              <th className="w-32 px-4 py-2.5 font-medium">{t("admin.audit.colActor")}</th>
              <th className="w-28 px-4 py-2.5 font-medium">{t("admin.audit.colEvent")}</th>
              <th className="px-4 py-2.5 font-medium">{t("admin.audit.colDetails")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB]">
            {auditLogs.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-[#9CA3AF]">
                  {t("admin.audit.empty")}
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
                    {getActionLabel(log.action)}
                  </td>
                  <td className="px-4 py-2.5 text-[#111827]">{formatAuditSummary(log)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {effectiveTotal > 0 && onPageChange && (
        <div className="flex items-center justify-between text-xs text-[#6B7280]">
          <span className="font-mono-num">
            {tPlural("admin.audit.pagination", effectiveTotal, {
              total: effectiveTotal,
              page: page + 1,
              pages: totalPages,
            })}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 0}
              onClick={() => onPageChange(Math.max(0, page - 1))}
              className="rounded border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-45"
            >
              {t("admin.users.prevPage")}
            </button>
            <button
              type="button"
              disabled={page + 1 >= totalPages}
              onClick={() => onPageChange(page + 1)}
              className="rounded border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-45"
            >
              {t("admin.users.nextPage")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
