import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { AnimatePresence, motion } from "motion/react";
import { HelpCircle, Menu, Search, WifiOff, X } from "lucide-react";
import { WEEKDAY_SHORT } from "../lib/constants";
import { SPRING_SNAPPY } from "../lib/motion";
import { formatModShortcut } from "../lib/platform";
import type { SseStatus } from "../lib/sse";
import type { Scope, User } from "../lib/types";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { useUIStore } from "../store/uiStore";
import { NotificationBell } from "./NotificationBell";
import { AccountMenuPopover } from "./shell/AccountMenuPopover";
import { SidebarNav } from "./shell/SidebarNav";

interface AppShellProps {
  user: User;
  scopes: Scope[];
  myScheduledCount: number;
  inboxCount: number;
  factsCount: number;
  reconnecting: boolean;
  sseStatus?: SseStatus;
  sseNotice?: string | null;
  onReconnect?: () => void;
  siteName?: string;
  announcementBanner?: string;
  headerSummary?: string;
  billingEnabled?: boolean;
  onLogout?: () => Promise<void> | void;
  onOpenAdmin?: () => void;
  onCreateScope: (name: string) => Promise<void>;
  children: ReactNode;
}

export function AppShell({
  user,
  scopes,
  myScheduledCount,
  inboxCount,
  factsCount,
  reconnecting,
  sseStatus,
  sseNotice,
  onReconnect,
  siteName,
  announcementBanner,
  headerSummary,
  billingEnabled = false,
  onLogout,
  onOpenAdmin,
  onCreateScope,
  children,
}: AppShellProps) {
  const {
    activeNav,
    setActiveNav,
    calMode,
    setCommandOpen,
    setShortcutsOpen,
    mobileSidebarOpen,
    setMobileSidebarOpen,
  } = useUIStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      setActiveNav: s.setActiveNav,
      calMode: s.calMode,
      setCommandOpen: s.setCommandOpen,
      setShortcutsOpen: s.setShortcutsOpen,
      mobileSidebarOpen: s.mobileSidebarOpen,
      setMobileSidebarOpen: s.setMobileSidebarOpen,
    }))
  );

  const [accountMenuSide, setAccountMenuSide] = useState<"desktop" | "mobile" | null>(null);
  const [dismissedBanner, setDismissedBanner] = useState<string>("");
  const clockTick = useMinuteClock();

  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");
  const activeTeam = activeNav.startsWith("team:")
    ? teamScopes.find((s) => s.scope_id === activeNav.slice(5))
    : null;

  const pageTitle =
    activeNav === "me"
      ? "我的排期"
      : activeNav === "inbox"
        ? "待处理"
        : activeNav === "facts"
          ? "项目资料"
          : activeTeam?.name || "团队排期";

  const isWideWeekGrid =
    calMode === "week" && (activeNav === "me" || activeNav.startsWith("team:"));

  const now = new Date(clockTick);
  const todayStamp = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")} ${WEEKDAY_SHORT[now.getDay()]}`;

  const renderSidebarBody = (side: "desktop" | "mobile") => (
    <div className="flex h-full flex-col justify-between">
      <SidebarNav
        siteName={siteName}
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        myScheduledCount={myScheduledCount}
        inboxCount={inboxCount}
        factsCount={factsCount}
        teamScopes={teamScopes}
        onCreateScope={onCreateScope}
      />
      <AccountMenuPopover
        side={side}
        user={user}
        open={accountMenuSide === side}
        onOpenChange={(open) => setAccountMenuSide(open ? side : null)}
        billingEnabled={billingEnabled}
        onOpenAdmin={onOpenAdmin}
        onLogout={onLogout}
      />
    </div>
  );

  return (
    <div className="flex min-h-screen flex-row bg-[#F8FAFC] text-[#0F172A]">
      <aside className="hidden w-[232px] shrink-0 border-r border-[#E2E8F0] bg-[#F1F5F9] md:block">
        <div className="sticky top-0 h-screen">{renderSidebarBody("desktop")}</div>
      </aside>

      <AnimatePresence>
        {mobileSidebarOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setMobileSidebarOpen(false)}
              className="fixed inset-0 z-40 bg-[#0F172A]/25 backdrop-blur-[1px] md:hidden"
            />
            <motion.aside
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={SPRING_SNAPPY}
              className="fixed inset-y-0 left-0 z-50 w-[248px] border-r border-[#E2E8F0] bg-[#F1F5F9] md:hidden"
            >
              <button
                type="button"
                aria-label="关闭侧栏"
                onClick={() => setMobileSidebarOpen(false)}
                className="absolute right-2 top-3 rounded p-1 text-[#64748B] md:hidden"
              >
                <X className="h-4 w-4" />
              </button>
              {renderSidebarBody("mobile")}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-[#E2E8F0] bg-[#F8FAFC]/92 px-4 backdrop-blur-sm md:px-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-label="展开导航"
              onClick={() => setMobileSidebarOpen(true)}
              className="rounded-md p-1.5 text-[#475569] hover:bg-[#F1F5F9] md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="m-0 truncate text-[16px] font-semibold tracking-tight text-[#0F172A]">
              {pageTitle}
            </h1>
            <span className="font-mono-num hidden rounded-md border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#475569] md:inline">
              {todayStamp}
            </span>
            {headerSummary && (
              <span className="hidden rounded-full bg-[#F1F5F9] px-2.5 py-0.5 text-[11px] font-medium text-[#475569] sm:inline">
                {headerSummary}
              </span>
            )}
            {(sseStatus === "rate_limited" || sseStatus === "offline" || reconnecting) && (
              <button
                type="button"
                onClick={() => onReconnect?.()}
                title={
                  sseNotice ||
                  (sseStatus === "offline"
                    ? "当前无网络连接，恢复网络后将自动重连"
                    : sseStatus === "rate_limited"
                      ? "实时同步连接数已达上限，请关闭多余页面后点击重试"
                      : "实时同步连接中断，点击立即重连")
                }
                className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] font-medium text-[#B45309] transition-colors hover:bg-[#FEF3C7]"
              >
                <WifiOff className="h-3 w-3" />
                {sseStatus === "offline"
                  ? "网络已断开，点击重连"
                  : sseStatus === "rate_limited"
                    ? "连接达上限"
                    : "连接中断，点击重连"}
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#475569] shadow-2xs transition-colors hover:border-[#CBD5E1] hover:text-[#0F172A]"
            >
              <Search className="h-3.5 w-3.5 text-[#64748B]" />
              <span className="hidden sm:inline">搜索任务、资料或命令…</span>
              <kbd className="font-mono-num rounded border border-[#E2E8F0] bg-[#F1F5F9] px-1 py-0.5 text-[10px] text-[#475569]">
                {formatModShortcut("K")}
              </kbd>
            </button>
            <NotificationBell scopes={scopes} />
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs text-[#475569] transition-colors hover:border-[#CBD5E1] hover:text-[#0F172A]"
              aria-label="操作演示与快捷键"
              title="操作演示与快捷键 (?)"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        <div
          className={`mx-auto flex w-full flex-1 flex-col gap-5 px-4 pb-16 pt-5 transition-[max-width] duration-200 md:px-7 ${
            isWideWeekGrid ? "max-w-[1280px]" : "max-w-[980px]"
          }`}
        >
          {announcementBanner?.trim() && dismissedBanner !== announcementBanner.trim() && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/70 px-3.5 py-2 text-xs text-[#155E75]">
              <span>{announcementBanner.trim()}</span>
              <button
                type="button"
                aria-label="关闭站点公告"
                onClick={() => setDismissedBanner(announcementBanner.trim())}
                className="shrink-0 rounded p-0.5 text-[#0E7490] hover:bg-[#CFFAFE]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {children}
        </div>
      </main>
    </div>
  );
}
