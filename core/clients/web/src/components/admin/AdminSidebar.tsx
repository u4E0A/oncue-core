import {
  Activity,
  ArrowLeft,
  Cpu,
  CreditCard,
  FileCode2,
  Globe,
  LogOut,
  Mail,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
import { t as translate, useT } from "../../i18n";
import type { User } from "../../lib/types";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";
import type { AdminNav } from "./adminShared";

export interface AdminNavItem {
  id: AdminNav;
  label: string;
  icon: typeof Activity;
  badge?: string;
}

export function getAdminNavItems({
  userTotal,
  quotaEnabled,
  billingEnabled,
}: {
  userTotal: number;
  quotaEnabled: boolean;
  billingEnabled: boolean;
}): AdminNavItem[] {
  return [
    { id: "overview", label: translate("admin.nav.overview"), icon: Activity },
    { id: "site", label: translate("admin.nav.site"), icon: Globe },
    { id: "users", label: translate("admin.nav.users"), icon: Users, badge: String(userTotal) },
    { id: "auth", label: translate("admin.nav.auth"), icon: ShieldCheck },
    {
      id: "ai",
      label: quotaEnabled ? translate("admin.nav.aiQuota") : translate("admin.nav.ai"),
      icon: Cpu,
    },
    { id: "prompts", label: translate("admin.nav.prompts"), icon: FileCode2 },
    { id: "mail", label: translate("admin.nav.mail"), icon: Mail },
    ...(billingEnabled
      ? [{ id: "billing" as const, label: translate("admin.nav.billing"), icon: CreditCard }]
      : []),
    { id: "audit", label: translate("admin.nav.audit"), icon: ScrollText },
  ];
}

interface AdminSidebarProps {
  siteBrandName: string;
  user: User;
  nav: AdminNav;
  setNav: (nav: AdminNav) => void;
  navItems: AdminNavItem[];
  onBackWorkspace: () => void;
  onLogoutSession: () => Promise<void>;
}

export function AdminSidebar({
  siteBrandName,
  user,
  nav,
  setNav,
  navItems,
  onBackWorkspace,
  onLogoutSession,
}: AdminSidebarProps) {
  const { t } = useT();
  return (
    <aside className="flex w-full shrink-0 flex-col justify-between border-b border-[#E5E7EB] bg-[#F8F9FA] md:sticky md:top-0 md:h-screen md:w-56 md:border-b-0 md:border-r">
      <div>
        <div className="flex h-13 items-center justify-between border-b border-[#E5E7EB] px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#111827] text-[11px] font-semibold text-white">
              {siteBrandName.slice(0, 1).toUpperCase()}
            </span>
            <span className="truncate text-sm font-semibold tracking-tight text-[#111827]">
              {siteBrandName}
            </span>
            <span className="shrink-0 rounded border border-[#E5E7EB] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#6B7280]">
              Admin
            </span>
          </div>
          <div className="flex items-center gap-2 md:hidden">
            <button
              type="button"
              onClick={() => void onLogoutSession()}
              className="text-[11px] text-[#6B7280] hover:text-[#111827]"
            >
              {t("admin.nav.logoutShort")}
            </button>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="text-[11px] text-[#6B7280] hover:text-[#111827]"
            >
              {t("admin.nav.backWorkspace")}
            </button>
          </div>
        </div>

        <nav aria-label={t("admin.nav.aria")} className="flex gap-1 overflow-x-auto p-2.5 md:flex-col">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setNav(item.id)}
                className={`flex shrink-0 items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                  active
                    ? "bg-[#ECEEF2] font-medium text-[#111827]"
                    : "text-[#4B5563] hover:bg-[#F1F2F4] hover:text-[#111827]"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-3.5 w-3.5 text-[#6B7280]" />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="font-mono-num ml-2 text-[11px] text-[#6B7280]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="hidden border-t border-[#E5E7EB] p-3 text-xs md:block">
        <div className="mb-2.5 px-1.5">
          <div className="truncate font-medium text-[#111827]">{user.display_name}</div>
          <div className="font-mono-num truncate text-[11px] text-[#6B7280]">@{user.username}</div>
        </div>
        <div className="flex flex-col gap-1">
          <LanguageSwitcher variant="compact" className="mb-1 w-full justify-between" />
          <button
            type="button"
            onClick={onBackWorkspace}
            className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[#4B5563] hover:bg-[#ECEEF2] hover:text-[#111827]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t("admin.nav.backWorkspace")}</span>
          </button>
          <button
            type="button"
            onClick={() => void onLogoutSession()}
            className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[#4B5563] hover:bg-[#ECEEF2] hover:text-[#111827]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{t("admin.nav.logoutFull")}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
