import type { CalMode, NavTarget } from "./types";

const PRESERVED_PARAMS = [
  "invite",
  "billing_order",
  "billing_result",
  "token",
  "verify_token",
  "reset_token",
] as const;

export interface ParsedWorkspaceUrl {
  nav?: NavTarget;
  scope?: string | null;
  view?: CalMode;
  week?: number;
  task?: string | null;
}

export function parseWorkspaceUrl(search: string): ParsedWorkspaceUrl {
  const params = new URLSearchParams(search);
  const out: ParsedWorkspaceUrl = {};

  const navRaw = params.get("nav")?.trim();
  if (navRaw === "me" || navRaw === "inbox" || navRaw === "facts" || navRaw === "orgs") {
    out.nav = navRaw;
  } else if (navRaw && navRaw.startsWith("team:") && navRaw.length > 5) {
    out.nav = `team:${navRaw.slice(5)}`;
  }

  const scopeRaw = params.get("scope")?.trim();
  if (scopeRaw) {
    out.scope = scopeRaw;
  }

  const viewRaw = params.get("view")?.trim();
  if (viewRaw === "timeline" || viewRaw === "week" || viewRaw === "board") {
    out.view = viewRaw;
  }

  const weekRaw = params.get("week")?.trim();
  if (weekRaw !== undefined && weekRaw !== "" && /^-?\d+$/.test(weekRaw)) {
    const parsed = Number.parseInt(weekRaw, 10);
    if (parsed >= -52 && parsed <= 52) {
      out.week = parsed;
    }
  }

  const taskRaw = params.get("task")?.trim();
  if (taskRaw) {
    out.task = taskRaw;
  } else if (params.has("task")) {
    out.task = null;
  }

  return out;
}

export function buildWorkspaceSearch(
  state: {
    activeNav: NavTarget;
    scopeFilter?: string;
    calMode: CalMode;
    weekOffset: number;
    inspectedTaskId: string | null;
  },
  currentSearch = ""
): string {
  const existing = new URLSearchParams(currentSearch);
  const next = new URLSearchParams();

  for (const key of PRESERVED_PARAMS) {
    const val = existing.get(key);
    if (val) next.set(key, val);
  }

  if (state.activeNav && state.activeNav !== "me") {
    next.set("nav", state.activeNav);
  }
  if (
    state.activeNav === "me" &&
    state.scopeFilter &&
    state.scopeFilter !== "ALL"
  ) {
    next.set(
      "scope",
      state.scopeFilter.startsWith("personal/") ? "personal" : state.scopeFilter
    );
  }
  if (state.calMode && state.calMode !== "timeline") {
    next.set("view", state.calMode);
  }
  if (state.weekOffset !== 0) {
    next.set("week", String(state.weekOffset));
  }
  if (state.inspectedTaskId) {
    next.set("task", state.inspectedTaskId);
  }

  const qs = next.toString();
  return qs ? `?${qs}` : "";
}
