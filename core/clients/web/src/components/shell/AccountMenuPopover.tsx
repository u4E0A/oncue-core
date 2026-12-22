import * as Popover from "@radix-ui/react-popover";
import { ChevronsUpDown, CreditCard, LogOut, Settings, Shield, Users } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n";
import { api } from "../../lib/api";
import type { User } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";

interface AccountMenuPopoverProps {
  side: "desktop" | "mobile";
  user: User;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  billingEnabled: boolean;
  onOpenAdmin?: () => void;
  onLogout?: () => Promise<void> | void;
}

export function AccountMenuPopover({
  user,
  open,
  onOpenChange,
  billingEnabled,
  onOpenAdmin,
  onLogout,
}: AccountMenuPopoverProps) {
  const { t } = useT();
  const { openSettings, setMobileSidebarOpen, themePref, setThemePref } = useUIStore(
    useShallow((s) => ({
      openSettings: s.openSettings,
      setMobileSidebarOpen: s.setMobileSidebarOpen,
      themePref: s.themePref,
      setThemePref: s.setThemePref,
    }))
  );

  const closeMenus = () => {
    onOpenChange(false);
    setMobileSidebarOpen(false);
  };

  return (
    <div className="border-t border-[#E2E8F0] p-3">
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={t("workspace.account.menuAria")}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/80"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0F172A] text-xs font-medium text-[#F8FAFC]">
                {user.display_name.slice(0, 1)}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[#0F172A]">
                  {user.display_name}
                </div>
                <div className="truncate text-[11px] text-[#64748B]">
                  @{user.username} ·{" "}
                  {String(Math.floor(user.preferences.work_start_min / 60)).padStart(2, "0")}:
                  {String(user.preferences.work_start_min % 60).padStart(2, "0")}–
                  {String(Math.floor(user.preferences.work_end_min / 60)).padStart(2, "0")}:
                  {String(user.preferences.work_end_min % 60).padStart(2, "0")}
                </div>
              </div>
            </div>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="start"
            sideOffset={8}
            className="z-50 w-[236px] rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-lg"
          >
            <div className="mb-1 border-b border-[#F1F5F9] px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-[#0F172A]">{user.display_name}</span>
                {user.is_instance_admin && (
                  <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                    {t("workspace.account.adminBadge")}
                  </span>
                )}
              </div>
              <div className="font-mono-num truncate text-[11px] text-[#64748B]">
                @{user.username}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                closeMenus();
                openSettings("account");
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            >
              <Settings className="h-3.5 w-3.5 text-[#64748B]" />
              <span>{t("workspace.account.settings")}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeMenus();
                openSettings("scopes");
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            >
              <Users className="h-3.5 w-3.5 text-[#64748B]" />
              <span>{t("workspace.account.workspaces")}</span>
            </button>

            {billingEnabled && (
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  openSettings("billing");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <CreditCard className="h-3.5 w-3.5 text-[#64748B]" />
                <span>{t("workspace.account.billing")}</span>
              </button>
            )}

            {user.is_instance_admin && onOpenAdmin && (
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  onOpenAdmin();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <Shield className="h-3.5 w-3.5 text-[#64748B]" />
                <span>{t("workspace.account.adminConsole")}</span>
              </button>
            )}

            <div className="my-1 border-t border-[#E2E8F0] px-2.5 pb-1 pt-2">
              <div className="mb-1 text-[10px] font-medium text-[#64748B]">{t("common.theme.label")}</div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F1F5F9] p-0.5 text-[11px]">
                {(
                  [
                    { id: "light", label: t("common.theme.light") },
                    { id: "dark", label: t("common.theme.dark") },
                    { id: "system", label: t("common.theme.system") },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setThemePref(opt.id)}
                    className={`rounded-md py-1 font-medium transition-colors ${
                      themePref === opt.id
                        ? "bg-white text-[#0F172A] shadow-2xs"
                        : "text-[#64748B] hover:text-[#0F172A]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="mt-2">
                <LanguageSwitcher
                  variant="segmented"
                  onLocaleSynced={async (effectiveLocale) => {
                    try {
                      await api.patchPreferences({ locale: effectiveLocale });
                    } catch {
                      // ignore offline sync errors; local preference is saved
                    }
                  }}
                />
              </div>
            </div>

            {onLogout && (
              <>
                <div className="my-1 border-t border-[#E2E8F0]" />
                <button
                  type="button"
                  onClick={() => {
                    closeMenus();
                    void onLogout();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#64748B] transition-colors hover:bg-[#FFF1F2] hover:text-[#BE123C]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t("workspace.account.logout")}</span>
                </button>
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
