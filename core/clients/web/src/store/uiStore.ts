import { create } from "zustand";
import { t } from "../i18n";
import {
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from "../lib/theme";
import type { CalMode, NavTarget, RunRecord } from "../lib/types";

const COMPOSER_DRAFT_KEY = "oncue_composer_draft";

function loadInitialComposerDraft(): string {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(COMPOSER_DRAFT_KEY) || "" : "";
  } catch {
    return "";
  }
}

export interface ToastItem {
  id: string;
  message: string;
  tone: "info" | "success" | "warn";
  undoLabel?: string;
  onUndo?: () => Promise<void> | void;
  actionLabel?: string;
  onAction?: () => Promise<void> | void;
  durationMs: number;
  createdAt: number;
}

interface UIState {
  activeNav: NavTarget;
  calMode: CalMode;
  weekOffset: number;
  scopeFilter: string;
  hideWaiting: boolean;
  showCompletedBoard: boolean;
  teamMemberFilter: string;
  targetScope: string;
  personalScopeId: string | null;
  inspectedTaskId: string | null;
  focusedTaskId: string | null;
  activeRun: RunRecord | null;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  settingsOpen: boolean;
  settingsTab: "account" | "prefs" | "llm" | "scopes" | "dev" | "billing";
  mobileSidebarOpen: boolean;
  composerDraft: string;
  composerPrefill: string;
  highlightedFactId: string | null;
  quickCreateSlot: { dueLocal: string; label: string } | null;
  toasts: ToastItem[];
  adminSyncTick: number;
  notifSyncTick: number;
  orgSyncTick: number;
  tokensSyncTick: number;
  scopeInvitesSyncTick: number;
  billingSyncTick: number;
  themePref: ThemePreference;

  setActiveNav: (nav: NavTarget) => void;
  setCalMode: (mode: CalMode) => void;
  shiftWeek: (delta: number) => void;
  resetWeek: () => void;
  setWeekOffset: (offset: number) => void;
  setScopeFilter: (sid: string) => void;
  toggleHideWaiting: () => void;
  toggleShowCompletedBoard: () => void;
  setTeamMemberFilter: (uid: string) => void;
  setTargetScope: (sid: string) => void;
  setPersonalScopeId: (sid: string | null) => void;
  selectPersonalScope: (sid: string) => void;
  openInspector: (taskId: string) => void;
  closeInspector: () => void;
  setFocusedTaskId: (taskId: string | null) => void;
  setActiveRun: (run: RunRecord | null) => void;
  setCommandOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  openSettings: (tab?: "account" | "prefs" | "llm" | "scopes" | "dev" | "billing") => void;
  closeSettings: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setComposerDraft: (text: string) => void;
  setComposerPrefill: (text: string) => void;
  setHighlightedFactId: (factId: string | null) => void;
  setQuickCreateSlot: (slot: { dueLocal: string; label: string } | null) => void;
  pushToast: (toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }) => string;
  dismissToast: (id: string) => void;
  bumpAdminSync: () => void;
  bumpNotifSync: () => void;
  bumpOrgSync: () => void;
  bumpTokensSync: () => void;
  bumpScopeInvitesSync: () => void;
  bumpBillingSync: () => void;
  setThemePref: (pref: ThemePreference) => void;
}

export const useUIStore = create<UIState>((set) => ({
  activeNav: "me",
  calMode: "timeline",
  weekOffset: 0,
  scopeFilter: "ALL",
  hideWaiting: false,
  showCompletedBoard: false,
  teamMemberFilter: "ALL",
  targetScope: "",
  personalScopeId: null,
  inspectedTaskId: null,
  focusedTaskId: null,
  activeRun: null,
  commandOpen: false,
  shortcutsOpen: false,
  settingsOpen: false,
  settingsTab: "prefs",
  mobileSidebarOpen: false,
  composerDraft: loadInitialComposerDraft(),
  composerPrefill: "",
  highlightedFactId: null,
  quickCreateSlot: null,
  toasts: [],
  adminSyncTick: 0,
  notifSyncTick: 0,
  orgSyncTick: 0,
  tokensSyncTick: 0,
  scopeInvitesSyncTick: 0,
  billingSyncTick: 0,
  themePref: getThemePreference(),

  setActiveNav: (nav) =>
    set((s) => ({
      activeNav: nav,
      scopeFilter: nav === "me" ? "ALL" : s.scopeFilter,
      teamMemberFilter: "ALL",
      mobileSidebarOpen: false,
      targetScope: nav.startsWith("team:")
        ? nav.slice(5)
        : nav === "me"
          ? s.personalScopeId || s.targetScope
          : s.targetScope,
    })),
  setCalMode: (calMode) => set({ calMode }),
  shiftWeek: (delta) => set((s) => ({ weekOffset: s.weekOffset + delta })),
  resetWeek: () => set({ weekOffset: 0 }),
  setWeekOffset: (weekOffset) => set({ weekOffset }),
  setScopeFilter: (scopeFilter) =>
    set((s) => ({
      scopeFilter,
      targetScope:
        scopeFilter !== "ALL"
          ? scopeFilter
          : s.personalScopeId || s.targetScope,
    })),
  toggleHideWaiting: () => set((s) => ({ hideWaiting: !s.hideWaiting })),
  toggleShowCompletedBoard: () => set((s) => ({ showCompletedBoard: !s.showCompletedBoard })),
  setTeamMemberFilter: (teamMemberFilter) => set({ teamMemberFilter }),
  setTargetScope: (targetScope) => set({ targetScope }),
  setPersonalScopeId: (personalScopeId) => set({ personalScopeId }),
  selectPersonalScope: (scopeId) =>
    set({
      activeNav: "me",
      scopeFilter: scopeId,
      targetScope: scopeId,
      teamMemberFilter: "ALL",
      mobileSidebarOpen: false,
    }),
  openInspector: (inspectedTaskId) => set({ inspectedTaskId, focusedTaskId: inspectedTaskId }),
  closeInspector: () => set({ inspectedTaskId: null, focusedTaskId: null }),
  setFocusedTaskId: (focusedTaskId) => set({ focusedTaskId }),
  setActiveRun: (activeRun) => set({ activeRun }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  openSettings: (tab = "prefs") => set({ settingsOpen: true, settingsTab: tab }),
  closeSettings: () => set({ settingsOpen: false }),
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  setComposerDraft: (composerDraft) => {
    try {
      if (typeof sessionStorage !== "undefined") {
        if (composerDraft) sessionStorage.setItem(COMPOSER_DRAFT_KEY, composerDraft);
        else sessionStorage.removeItem(COMPOSER_DRAFT_KEY);
      }
    } catch {
      // ignore storage quota errors
    }
    set({ composerDraft });
  },
  setComposerPrefill: (composerPrefill) => set({ composerPrefill }),
  setHighlightedFactId: (highlightedFactId) => set({ highlightedFactId }),
  setQuickCreateSlot: (quickCreateSlot) => set({ quickCreateSlot }),
  pushToast: (toast) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const durationMs = toast.durationMs ?? (toast.onUndo ? 5000 : toast.onAction ? 4500 : 3200);
    const item: ToastItem = {
      id,
      message: toast.message,
      tone: toast.tone,
      undoLabel: toast.undoLabel ?? (toast.onUndo ? t("common.action.undo") : undefined),
      onUndo: toast.onUndo,
      actionLabel: toast.actionLabel,
      onAction: toast.onAction,
      durationMs,
      createdAt: Date.now(),
    };
    set((s) => {
      const next = [...s.toasts];
      if (next.length >= 4) {
        // Keep active undoable toasts intact ahead of regular info/warn notifications.
        const dropIdx = next.findIndex((existing) => typeof existing.onUndo !== "function");
        next.splice(dropIdx >= 0 ? dropIdx : 0, 1);
      }
      next.push(item);
      return { toasts: next };
    });
    return id;
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  bumpAdminSync: () => set((s) => ({ adminSyncTick: s.adminSyncTick + 1 })),
  bumpNotifSync: () => set((s) => ({ notifSyncTick: s.notifSyncTick + 1 })),
  bumpOrgSync: () => set((s) => ({ orgSyncTick: s.orgSyncTick + 1 })),
  bumpTokensSync: () => set((s) => ({ tokensSyncTick: s.tokensSyncTick + 1 })),
  bumpScopeInvitesSync: () => set((s) => ({ scopeInvitesSyncTick: s.scopeInvitesSyncTick + 1 })),
  bumpBillingSync: () => set((s) => ({ billingSyncTick: s.billingSyncTick + 1 })),
  setThemePref: (themePref) => {
    setThemePreference(themePref);
    set({ themePref });
  },
}));
