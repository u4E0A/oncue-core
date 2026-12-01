import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  BookMarked,
  CalendarDays,
  HelpCircle,
  Inbox,
  LogOut,
  Menu,
  Plus,
  Search,
  Settings,
  Shield,
  WifiOff,
  X,
} from "lucide-react";
import { SPRING_SNAPPY } from "../lib/motion";
import type { NavTarget, Scope, User } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueMark } from "./CueMark";

interface AppShellProps {
  user: User;
  scopes: Scope[];
  myScheduledCount: number;
  inboxCount: number;
  factsCount: number;
  reconnecting: boolean;
  headerSummary?: string;
  onLogout?: () => Promise<void> | void;
  onOpenAdmin?: () => void;
  onCreateScope: (name: string) => Promise<void>;
  children: ReactNode;
}

const TIER_LABEL: Record<string, { text: string; cls: string }> = {
  SHARED: { text: "共享", cls: "bg-[#EAE5DA] text-[#57534E]" },
  SCOPED: { text: "隔离", cls: "bg-[#EAE5DA] text-[#57534E]" },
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
  headerSummary,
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

  const now = new Date();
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

  const renderSidebarBody = () => (
    <div className="flex h-full flex-col justify-between">
      <div className="flex flex-col gap-5 p-3.5">
        <div className="flex items-center justify-between px-1.5 pt-0.5">
          <div className="flex items-center gap-2.5">
            <CueMark className="h-6 w-6 shrink-0 shadow-[0_1px_3px_rgba(28,25,23,0.18)]" />
            <div className="flex items-baseline gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-[#1C1917]">
                OnCue
              </span>
              <span className="font-mono-num text-[9px] font-medium uppercase tracking-widest text-[#A8A29E]">
                CUE
              </span>
            </div>
          </div>
          <button
            type="button"
            title="键盘快捷键 (?)"
            onClick={() => setShortcutsOpen(true)}
            className="font-mono-num rounded-md border border-transparent px-1.5 py-0.5 text-[11px] text-[#78716C] transition-colors hover:border-[#E6E1D6] hover:bg-white hover:text-[#1C1917]"
          >
            ?
          </button>
        </div>

        <nav aria-label="主导航" className="flex flex-col gap-0.5">
          <NavButton
            active={activeNav === "me"}
            onClick={() => setActiveNav("me")}
            icon={<CalendarDays className="h-[15px] w-[15px]" />}
            label="我的排期"
            trailing={
              <span className="font-mono-num text-[11px] text-[#78716C]">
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
                <span className="font-mono-num rounded-full bg-[#C84B31] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white">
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
              <span className="font-mono-num text-[11px] text-[#78716C]">
                {factsCount}
              </span>
            }
          />
        </nav>

        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2.5 pb-1">
            <span className="text-[11px] font-medium text-[#78716C]">我的团队</span>
            <button
              type="button"
              title="新建工作空间"
              onClick={() => setNewTeamOpen((v) => !v)}
              className="rounded p-0.5 text-[#78716C] transition-colors hover:bg-white hover:text-[#1C1917]"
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
                <div className="flex items-center gap-1 rounded-lg border border-[#E6E1D6] bg-white p-1">
                  <input
                    type="text"
                    value={newTeamName}
                    onChange={(e) => setNewTeamName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        void submitNewTeam();
                      }
                    }}
                    placeholder="空间名…"
                    className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs outline-none"
                  />
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => void submitNewTeam()}
                    className="rounded bg-[#1C1917] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#292524]"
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
                    style={{ backgroundColor: sc.accent_color || "#C84B31" }}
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

      <div className="border-t border-[#E6E1D6] p-3">
        {user.is_instance_admin && onOpenAdmin && (
          <button
            type="button"
            onClick={onOpenAdmin}
            className="mb-1.5 flex w-full items-center gap-2 rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534E] transition-colors hover:border-[#C84B31] hover:text-[#C84B31]"
          >
            <Shield className="h-3.5 w-3.5 text-[#C84B31]" />
            <span>系统后台</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => openSettings("account")}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/75"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1C1917] text-xs font-medium text-[#FBF9F5]">
              {user.display_name.slice(0, 1)}
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-[#1C1917]">
                {user.display_name}
              </div>
              <div className="truncate text-[11px] text-[#78716C]">
                @{user.username} · {String(Math.floor(user.preferences.work_start_min / 60)).padStart(2, "0")}:00–
                {String(Math.floor(user.preferences.work_end_min / 60)).padStart(2, "0")}:00
              </div>
            </div>
          </div>
          <Settings className="h-3.5 w-3.5 shrink-0 text-[#78716C]" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen flex-row bg-[#FBF9F5] text-[#1C1917]">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-[232px] shrink-0 border-r border-[#E6E1D6] bg-[#F4F1EA] md:block">
        <div className="sticky top-0 h-screen">{renderSidebarBody()}</div>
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
              className="fixed inset-0 z-40 bg-[#1C1917]/25 backdrop-blur-[1px] md:hidden"
            />
            <motion.aside
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={SPRING_SNAPPY}
              className="fixed inset-y-0 left-0 z-50 w-[248px] border-r border-[#E6E1D6] bg-[#F4F1EA] md:hidden"
            >
              <button
                type="button"
                aria-label="关闭侧栏"
                onClick={() => setMobileSidebarOpen(false)}
                className="absolute right-2 top-3 rounded p-1 text-[#78716C] md:hidden"
              >
                <X className="h-4 w-4" />
              </button>
              {renderSidebarBody()}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Main Column */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-[#E6E1D6] bg-[#FBF9F5]/92 px-4 backdrop-blur-sm md:px-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-label="展开导航"
              onClick={() => setMobileSidebarOpen(true)}
              className="rounded-md p-1.5 text-[#57534E] hover:bg-[#F4F1EA] md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="m-0 truncate text-[16px] font-semibold tracking-tight text-[#1C1917]">
              {pageTitle}
            </h1>
            <span className="font-mono-num hidden rounded-md border border-[#E6E1D6] bg-white px-2 py-0.5 text-[11px] font-medium text-[#57534E] md:inline">
              {todayStamp}
            </span>
            {headerSummary && (
              <span className="hidden rounded-full bg-[#F4F1EA] px-2.5 py-0.5 text-[11px] font-medium text-[#57534E] sm:inline">
                {headerSummary}
              </span>
            )}
            {reconnecting && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] font-medium text-[#B45309]">
                <WifiOff className="h-3 w-3" />
                实时连接中断，正在重连…
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="flex items-center gap-2 rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs text-[#57534E] shadow-2xs transition-colors hover:border-[#D5CEC0] hover:text-[#1C1917]"
            >
              <Search className="h-3.5 w-3.5 text-[#78716C]" />
              <span className="hidden sm:inline">搜索任务、资料或命令…</span>
              <kbd className="font-mono-num rounded border border-[#E6E1D6] bg-[#F4F1EA] px-1 py-0.5 text-[10px] text-[#57534E]">
                ⌘K
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="hidden items-center gap-1 rounded-lg border border-[#E6E1D6] bg-white px-2 py-1.5 text-xs text-[#57534E] transition-colors hover:border-[#D5CEC0] hover:text-[#1C1917] sm:inline-flex"
              title="键盘快捷键 (?)"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
            {onLogout && (
              <button
                type="button"
                onClick={() => void onLogout()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E6E1D6] bg-white px-2.5 py-1.5 text-xs text-[#57534E] transition-colors hover:border-[#F2C9BE] hover:text-[#C84B31]"
                title="退出当前账号"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">退出</span>
              </button>
            )}
          </div>
        </header>

        <div
          className={`mx-auto flex w-full flex-1 flex-col gap-5 px-4 pb-16 pt-5 transition-[max-width] duration-200 md:px-7 ${
            isWideWeekGrid ? "max-w-[1280px]" : "max-w-[980px]"
          }`}
        >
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
        active ? "font-semibold text-[#1C1917]" : "text-[#57534E] hover:bg-white/60 hover:text-[#1C1917]"
      }`}
    >
      {active && (
        <motion.span
          layoutId="nav-active-pill"
          transition={SPRING_SNAPPY}
          className="absolute inset-0 rounded-lg border border-[#E6E1D6] bg-white shadow-[0_1px_2px_rgba(28,25,23,0.05)]"
        >
          <span className="absolute bottom-1.5 left-0 top-1.5 w-[3px] rounded-r-full bg-[#C84B31]" />
        </motion.span>
      )}
      <span className="relative z-10 flex min-w-0 items-center gap-2 pl-0.5">
        <span className={active ? "text-[#C84B31]" : "text-[#78716C]"}>{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {trailing && <span className="relative z-10">{trailing}</span>}
    </button>
  );
}
