import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useT } from "../../i18n";
import { adminApi } from "../../lib/adminApi";
import type { AdminUser } from "../../lib/types";
import { PLAN_LABELS, formatShortDate } from "./adminShared";

type UserStatusFilter = "all" | "active" | "disabled" | "unverified" | "admin";

interface UsersTabProps {
  syncTick?: number;
  users?: AdminUser[];
  total?: number;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  userQuery?: string;
  setUserQuery?: (q: string) => void;
  userStatus?: UserStatusFilter;
  setUserStatus?: (status: UserStatusFilter) => void;
  quotaEnabled: boolean;
  onSelectUser: (userId: string, user?: AdminUser) => void;
  onUsersLoaded?: (items: AdminUser[]) => void;
}

export function UsersTab({
  syncTick = 0,
  users: controlledUsers,
  total: controlledTotal,
  page: controlledPage,
  pageSize = 25,
  onPageChange: controlledOnPageChange,
  userQuery: controlledQuery,
  setUserQuery: controlledSetQuery,
  userStatus: controlledStatus,
  setUserStatus: controlledSetStatus,
  quotaEnabled,
  onSelectUser,
  onUsersLoaded,
}: UsersTabProps) {
  const { t, tPlural } = useT();
  const isControlled = controlledUsers !== undefined;
  const [localUsers, setLocalUsers] = useState<AdminUser[]>([]);
  const [localTotal, setLocalTotal] = useState(0);
  const [localPage, setLocalPage] = useState(0);
  const [localQuery, setLocalQuery] = useState("");
  const [localStatus, setLocalStatus] = useState<UserStatusFilter>("all");
  const loadedOnceRef = useRef(false);
  const onUsersLoadedRef = useRef(onUsersLoaded);
  onUsersLoadedRef.current = onUsersLoaded;

  const users = controlledUsers ?? localUsers;
  const effectiveTotal = (isControlled ? controlledTotal : localTotal) ?? users.length;
  const page = controlledPage ?? localPage;
  const userQuery = controlledQuery ?? localQuery;
  const userStatus = controlledStatus ?? localStatus;
  const setUserQuery = (q: string) => {
    if (controlledSetQuery) {
      controlledSetQuery(q);
    } else {
      setLocalPage(0);
      setLocalQuery(q);
    }
  };
  const setUserStatus = (st: UserStatusFilter) => {
    if (controlledSetStatus) {
      controlledSetStatus(st);
    } else {
      setLocalPage(0);
      setLocalStatus(st);
    }
  };
  const onPageChange = controlledOnPageChange ?? (isControlled ? undefined : setLocalPage);

  useEffect(() => {
    if (isControlled) return;
    let cancelled = false;
    const runFetch = () => {
      adminApi
        .listUsers(localQuery, localStatus, pageSize, localPage * pageSize)
        .then((res) => {
          if (cancelled) return;
          loadedOnceRef.current = true;
          setLocalUsers(res.items);
          setLocalTotal(res.total);
          onUsersLoadedRef.current?.(res.items);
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
  }, [isControlled, localQuery, localStatus, localPage, pageSize, syncTick]);

  const totalPages = Math.max(1, Math.ceil(effectiveTotal / pageSize));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[240px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            value={userQuery}
            onChange={(e) => setUserQuery(e.target.value)}
            placeholder={t("admin.users.searchPlaceholder")}
            className="w-full rounded-md border border-[#E5E7EB] py-1.5 pl-8 pr-3 text-xs outline-none focus:border-[#111827]"
          />
        </div>
        <div className="inline-flex rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-0.5 text-xs">
          {(
            [
              { id: "all", label: t("admin.users.filterAll") },
              { id: "active", label: t("admin.users.filterActive") },
              { id: "disabled", label: t("admin.users.filterDisabled") },
              { id: "unverified", label: t("admin.users.filterUnverified") },
              { id: "admin", label: t("admin.users.filterAdmin") },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setUserStatus(f.id)}
              className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                userStatus === f.id
                  ? "bg-white font-medium text-[#111827] shadow-2xs"
                  : "text-[#6B7280] hover:text-[#111827]"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#E5E7EB]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#E5E7EB] bg-[#F8F9FA] text-[11px] text-[#6B7280]">
              <th className="px-4 py-2.5 font-medium">{t("admin.users.colUser")}</th>
              <th className="px-4 py-2.5 font-medium">{t("admin.users.colEmail")}</th>
              <th className="px-4 py-2.5 font-medium">{t("admin.users.colRole")}</th>
              <th className="px-4 py-2.5 font-medium">{t("admin.users.colStatus")}</th>
              <th className="px-4 py-2.5 font-medium">{t("admin.users.colCreated")}</th>
              <th className="px-4 py-2.5 text-right font-medium">
                {t("admin.users.colActions")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB]">
            {users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[#9CA3AF]">
                  {t("admin.users.empty")}
                </td>
              </tr>
            ) : (
              users.map((u) => (
                <tr
                  key={u.user_id}
                  onClick={() => onSelectUser(u.user_id, u)}
                  className="cursor-pointer transition-colors hover:bg-[#F9FAFB]"
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#F3F4F6] text-[11px] font-medium text-[#374151]">
                        {u.display_name.slice(0, 1)}
                      </span>
                      <div>
                        <div className="font-medium text-[#111827]">{u.display_name}</div>
                        <div className="font-mono-num text-[11px] text-[#6B7280]">
                          @{u.username}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {u.email ? (
                      <div>
                        <div className="font-mono-num text-[#111827]">{u.email}</div>
                        <div className="mt-0.5 text-[11px] text-[#6B7280]">
                          {u.email_verified
                            ? t("admin.users.verified")
                            : t("admin.users.unverified")}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[#9CA3AF]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[#4B5563]">
                    <div>
                      {u.is_instance_admin
                        ? t("admin.users.roleAdmin")
                        : t("admin.users.roleMember")}
                    </div>
                    {quotaEnabled && (
                      <div className="text-[11px] text-[#6B7280]">
                        {PLAN_LABELS[u.plan_tier || "free"]}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          u.is_disabled ? "bg-[#DC2626]" : "bg-[#10B981]"
                        }`}
                      />
                      <span className={u.is_disabled ? "text-[#B91C1C]" : "text-[#374151]"}>
                        {u.is_disabled
                          ? t("admin.users.filterDisabled")
                          : t("admin.users.filterActive")}
                      </span>
                    </span>
                  </td>
                  <td className="font-mono-num px-4 py-3 text-[#6B7280]">
                    {formatShortDate(u.created_at)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectUser(u.user_id, u);
                      }}
                      className="rounded border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#374151] hover:border-[#D1D5DB] hover:bg-[#F9FAFB]"
                    >
                      {t("admin.users.manage")}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {effectiveTotal > 0 && onPageChange && (
        <div className="flex items-center justify-between text-xs text-[#6B7280]">
          <span className="font-mono-num">
            {tPlural("admin.users.pagination", effectiveTotal, {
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
