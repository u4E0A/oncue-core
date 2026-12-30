import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { clearInMemoryAdminToken, getInMemoryAdminToken, setInMemoryAdminToken } from "./adminToken";
import { resetClientSessionState } from "./sessionReset";
import { useUIStore } from "../store/uiStore";

describe("deep-review P0-P2 regressions (web)", () => {
  it("resetClientSessionState clears caches, admin token, drafts, and UI state while keeping capabilities", () => {
    const qc = new QueryClient();
    qc.setQueryData(["capabilities"], { server_version: "0.4.4" });
    qc.setQueryData(["me"], { user: { user_id: "u1" } });
    qc.setQueryData(["schedule"], [{ task_id: "t1" }]);
    setInMemoryAdminToken("adm_tok_test");
    const store = useUIStore.getState();
    store.setComposerDraft("secret draft");
    store.setActiveNav("orgs");
    store.setScopeFilter("sc_1");
    store.setTeamMemberFilter("u2");
    store.setHighlightedFactId("fact_1");
    store.setWeekOffset(3);
    store.openSettings("billing");
    store.pushToast({ message: "hi", tone: "info" });

    resetClientSessionState(qc);

    expect(getInMemoryAdminToken()).toBeNull();
    expect(qc.getQueryData(["capabilities"])).toEqual({ server_version: "0.4.4" });
    expect(qc.getQueryData(["me"])).toBeUndefined();
    expect(qc.getQueryData(["schedule"])).toBeUndefined();
    const after = useUIStore.getState();
    expect(after.composerDraft).toBe("");
    expect(after.activeNav).toBe("me");
    expect(after.scopeFilter).toBe("ALL");
    expect(after.teamMemberFilter).toBe("ALL");
    expect(after.highlightedFactId).toBeNull();
    expect(after.weekOffset).toBe(0);
    expect(after.settingsOpen).toBe(false);
    expect(after.toasts).toHaveLength(0);
    clearInMemoryAdminToken();
  });
});
