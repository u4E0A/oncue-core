import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import {
  BookMarked,
  CalendarDays,
  ChevronsUpDown,
  CreditCard,
  HelpCircle,
  Inbox,
  LogOut,
  Menu,
  Plus,
  Search,
  Settings,
  Shield,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { SPRING_SNAPPY } from "../lib/motion";
import { formatModShortcut } from "../lib/platform";
import type { SseStatus } from "../lib/sse";
import {
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from "../lib/theme";
import type { NavTarget, Scope, User } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueMark } from "./CueMark";
import { NotificationBell } from "./NotificationBell";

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

const TIER_LABEL: Record<string, { text: string; cls: string }> = {
  SHARED: { text: "共享", cls: "bg-[#E2E8F0] text-[#475569]" },
  SCOPED: { text: "仅忙闲", cls: "bg-[#E2E8F0] text-[#475569]" },
  FEDERATED: { text: "外部", cls: "bg-[#FEF3C7] text-[#92400E]" },
};

const WEEKDAY_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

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
    openSettings,
    mobileSidebarOpen,
    setMobileSidebarOpen,
  } = useUIStore();

  const [newTeamOpen, setNewTeamOpen] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");
  const [creating, setCreating] = useState(false);
  const [accountMenuSide, setAccountMenuSide] = useState<"desktop" | "mobile" | null>(null);
  const [themePref, setThemePref] = useState<ThemePreference>(() => getThemePreference());
  const [dismissedBanner, setDismissedBanner] = useState<string>("");
  const [clockTick, setClockTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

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

  const submitNewTeam = async () => {
    const clean = newTeamName.trim();
    if (!clean || creating) return;
    setCreating(true);
    try {
      await onCreateScope(clean);
      setNewTeamName("");
      setNewTeamOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const renderSidebarBody = (side: "desktop" | "mobile") => (
    <div className="flex h-full flex-col justify-between">
      <div className="flex flex-col gap-5 p-3.5">
        <div className="flex items-center px-1.5 pt-0.5">
          <div className="flex items-center gap-2.5">
            <CueMark className="h-6 w-6 shrink-0 shadow-[0_1px_3px_rgba(15,23,42,0.16)]" />
            <span className="truncate text-[15px] font-semibold tracking-tight text-[#0F172A]">
              {siteName?.trim() || "OnCue"}
            </span>
          </div>
        </div>

        <nav aria-label="主导航" className="flex flex-col gap-0.5">
          <NavButton
            active={activeNav === "me"}
            onClick={() => setActiveNav("me")}
            icon={<CalendarDays className="h-[15px] w-[15px]" />}
            label="我的排期"
            trailing={
              <span className="font-mono-num text-[11px] text-[#64748B]">
                {myScheduledCount}
              </span>
            }
          />
          <NavButton
            active={activeNav === "inbox"}
            onClick={() => setActiveNav("inbox")}
            icon={<Inbox className="h-[15px] w-[15px]" />}
            label="待处理"
            trailing={
              inboxCount > 0 ? (
                <span className="font-mono-num rounded-full bg-[#0E7490] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white">
                  {inboxCount}
                </span>
              ) : null
            }
          />
          <NavButton
            active={activeNav === "facts"}
            onClick={() => setActiveNav("facts")}
            icon={<BookMarked className="h-[15px] w-[15px]" />}
            label="项目资料"
            trailing={
              <span className="font-mono-num text-[11px] text-[#64748B]">
                {factsCount}
              </span>
            }
          />
        </nav>

        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2.5 pb-1">
            <span className="text-[11px] font-medium text-[#64748B]">工作区</span>
            <button
              type="button"
              title="新建工作区"
              onClick={() => setNewTeamOpen((v) => !v)}
              className="rounded p-0.5 text-[#64748B] transition-colors hover:bg-white hover:text-[#0F172A]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <AnimatePresence initial={false}>
            {newTeamOpen && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden px-1 pb-1.5"
              >
                <div className="flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white p-1">
                  <input
                    type="text"
                    value={newTeamName}
                    onChange={(e) => setNewTeamName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        void submitNewTeam();
                      }
                    }}
                    placeholder="工作区名称…"
                    className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs outline-none"
                  />
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => void submitNewTeam()}
                    className="rounded bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#1E293B]"
                  >
                    创建
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {teamScopes.map((sc) => {
            const navKey: NavTarget = `team:${sc.scope_id}`;
            const tag = TIER_LABEL[sc.effective_tier || "SHARED"] ?? TIER_LABEL.SHARED;
            return (
              <NavButton
                key={sc.scope_id}
                active={activeNav === navKey}
                onClick={() => setActiveNav(navKey)}
                icon={
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: sc.accent_color || "#0E7490" }}
                  />
                }
                label={sc.name}
                trailing={
                  <span className={`shrink-0 rounded-[5px] px-1.5 py-0.5 text-[10px] ${tag.cls}`}>
                    {tag.text}
                  </span>
                }
              />
            );
          })}
        </div>
      </div>

      <div className="border-t border-[#E2E8F0] p-3">
        <Popover.Root
          open={accountMenuSide === side}
          onOpenChange={(open) => setAccountMenuSide(open ? side : null)}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label="账号菜单"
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
              className="z-50 w-[212px] rounded-xl border border-[#E2E8F0] bg-white p-1.5 text-xs shadow-lg"
            >
              <div className="mb-1 border-b border-[#F1F5F9] px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-[#0F172A]">
                    {user.display_name}
                  </span>
                  {user.is_instance_admin && (
                    <span className="shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-medium text-[#475569]">
                      管理员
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
                  setAccountMenuSide(null);
                  setMobileSidebarOpen(false);
                  openSettings("account");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <Settings className="h-3.5 w-3.5 text-[#64748B]" />
                <span>账号与偏好设置</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setAccountMenuSide(null);
                  setMobileSidebarOpen(false);
                  openSettings("scopes");
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <Users className="h-3.5 w-3.5 text-[#64748B]" />
                <span>工作区与成员</span>
              </button>

              {billingEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuSide(null);
                    setMobileSidebarOpen(false);
                    openSettings("billing");
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                >
                  <CreditCard className="h-3.5 w-3.5 text-[#64748B]" />
                  <span>套餐与账单</span>
                </button>
              )}

              {user.is_instance_admin && onOpenAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuSide(null);
                    setMobileSidebarOpen(false);
                    onOpenAdmin();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#334155] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                >
                  <Shield className="h-3.5 w-3.5 text-[#64748B]" />
                  <span>管理后台</span>
                </button>
              )}

              <div className="my-1 border-t border-[#E2E8F0] px-2.5 pt-2 pb-1">
                <div className="mb-1 text-[10px] font-medium text-[#64748B]">外观主题</div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F1F5F9] p-0.5 text-[11px]">
                  {(
                    [
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
                      { id: "system", label: "系统" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setThemePreference(opt.id);
                        setThemePref(opt.id);
                      }}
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
              </div>

              {onLogout && (
                <>
                  <div className="my-1 border-t border-[#E2E8F0]" />
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuSide(null);
                      setMobileSidebarOpen(false);
                      void onLogout();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#64748B] transition-colors hover:bg-[#FFF1F2] hover:text-[#BE123C]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>退出登录</span>
                  </button>
                </>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen flex-row bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-[232px] shrink-0 border-r border-[#E2E8F0] bg-[#F1F5F9] md:block">
        <div className="sticky top-0 h-screen">{renderSidebarBody("desktop")}</div>
      </aside>

      {/* Mobile Drawer Sidebar */}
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

      {/* Main Column */}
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

function NavButton({
  active,
  onClick,
  icon,
  label,
  trailing,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex w-full items-center justify-between rounded-lg px-2.5 py-[7px] text-left text-[13px] transition-colors ${
        active ? "font-semibold text-[#0F172A]" : "text-[#475569] hover:bg-white/60 hover:text-[#0F172A]"
      }`}
    >
      {active && (
        <motion.span
          layoutId="nav-active-pill"
          transition={SPRING_SNAPPY}
          className="absolute inset-0 rounded-lg border border-[#E2E8F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05)]"
        >
          <span className="absolute bottom-1.5 left-0 top-1.5 w-[3px] rounded-r-full bg-[#0E7490]" />
        </motion.span>
      )}
      <span className="relative z-10 flex min-w-0 items-center gap-2 pl-0.5">
        <span className={active ? "text-[#0E7490]" : "text-[#64748B]"}>{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {trailing && <span className="relative z-10">{trailing}</span>}
    </button>
  );
}
