import type { QueryClient } from "@tanstack/react-query";
import { clearInMemoryAdminToken } from "./adminToken";
import { useUIStore } from "../store/uiStore";

/** Clear user-scoped caches, admin token, composer drafts, and ephemeral UI state. */
export function resetClientSessionState(queryClient?: QueryClient | null): void {
  clearInMemoryAdminToken();
  const store = useUIStore.getState();
  store.setComposerDraft("");
  store.setComposerPrefill("");
  store.setQuickCreateSlot(null);
  store.setHighlightedFactId(null);
  store.setWeekOffset(0);
  store.setActiveNav("me");
  store.setScopeFilter("ALL");
  store.setTeamMemberFilter("ALL");
  store.setTargetScope("");
  store.setPersonalScopeId(null);
  store.closeInspector();
  store.setActiveRun(null);
  store.setCommandOpen(false);
  store.setShortcutsOpen(false);
  store.closeSettings();
  store.setMobileSidebarOpen(false);
  for (const toast of store.toasts) {
    store.dismissToast(toast.id);
  }
  queryClient?.removeQueries({
    predicate: (query) => query.queryKey[0] !== "capabilities",
  });
}
