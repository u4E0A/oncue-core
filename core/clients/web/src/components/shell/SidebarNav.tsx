import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BookMarked, CalendarDays, Inbox, Plus } from "lucide-react";
import { SPRING_SNAPPY } from "../../lib/motion";
import type { NavTarget, Scope } from "../../lib/types";
import { CueMark } from "../CueMark";

const TIER_LABEL: Record<string, { text: string; cls: string }> = {
  SHARED: { text: "共享", cls: "bg-[#E2E8F0] text-[#475569]" },
  SCOPED: { text: "仅忙闲", cls: "bg-[#E2E8F0] text-[#475569]" },
  FEDERATED: { text: "外部", cls: "bg-[#FEF3C7] text-[#92400E]" },
};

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

interface SidebarNavProps {
  siteName?: string;
  activeNav: NavTarget;
  onSelectNav: (nav: NavTarget) => void;
  myScheduledCount: number;
  inboxCount: number;
  factsCount: number;
  teamScopes: Scope[];
  onCreateScope: (name: string) => Promise<void>;
}

export function SidebarNav({
  siteName,
  activeNav,
  onSelectNav,
  myScheduledCount,
  inboxCount,
  factsCount,
  teamScopes,
  onCreateScope,
}: SidebarNavProps) {
  const [newTeamOpen, setNewTeamOpen] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");
  const [creating, setCreating] = useState(false);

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

  return (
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
          onClick={() => onSelectNav("me")}
          icon={<CalendarDays className="h-[15px] w-[15px]" />}
          label="我的排期"
          trailing={
            <span className="font-mono-num text-[11px] text-[#64748B]">{myScheduledCount}</span>
          }
        />
        <NavButton
          active={activeNav === "inbox"}
          onClick={() => onSelectNav("inbox")}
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
          onClick={() => onSelectNav("facts")}
          icon={<BookMarked className="h-[15px] w-[15px]" />}
          label="项目资料"
          trailing={<span className="font-mono-num text-[11px] text-[#64748B]">{factsCount}</span>}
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
              onClick={() => onSelectNav(navKey)}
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
  );
}
