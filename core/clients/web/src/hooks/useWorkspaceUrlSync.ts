import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n";
import { buildWorkspaceSearch, parseWorkspaceUrl } from "../lib/urlState";
import type { NavTarget } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface UseWorkspaceUrlSyncOptions {
  authenticated: boolean;
  siteName?: string;
  personalScopeId?: string | null;
}

export function useWorkspaceUrlSync({
  authenticated,
  siteName,
  personalScopeId,
}: UseWorkspaceUrlSyncOptions) {
  const {
    activeNav,
    setActiveNav,
    scopeFilter,
    setScopeFilter,
    selectPersonalScope,
    calMode,
    setCalMode,
    weekOffset,
    setWeekOffset,
    inspectedTaskId,
    openInspector,
    closeInspector,
  } = useUIStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      setActiveNav: s.setActiveNav,
      scopeFilter: s.scopeFilter,
      setScopeFilter: s.setScopeFilter,
      selectPersonalScope: s.selectPersonalScope,
      calMode: s.calMode,
      setCalMode: s.setCalMode,
      weekOffset: s.weekOffset,
      setWeekOffset: s.setWeekOffset,
      inspectedTaskId: s.inspectedTaskId,
      openInspector: s.openInspector,
      closeInspector: s.closeInspector,
    }))
  );

  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.pathname : "/"
  );
  const pendingInitialUrlRef = useRef(
    typeof window !== "undefined" && window.location.pathname === "/"
      ? parseWorkspaceUrl(window.location.search)
      : null
  );
  const applyingPopStateRef = useRef(false);
  const pendingPersonalScopeRef = useRef(
    typeof window !== "undefined" && window.location.pathname === "/"
      ? parseWorkspaceUrl(window.location.search).scope === "personal"
      : false
  );
  const prevNavForUrlRef = useRef<NavTarget>(activeNav);
  const prevScopeForUrlRef = useRef<string>(scopeFilter);
  const prevTaskForUrlRef = useRef<string | null>(inspectedTaskId);

  const navigateTo = useCallback((nextPath: string) => {
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPathname(nextPath);
  }, []);

  useEffect(() => {
    const initialUrl = pendingInitialUrlRef.current;
    if (initialUrl) {
      if (initialUrl.nav) setActiveNav(initialUrl.nav);
      if (initialUrl.scope && (!initialUrl.nav || initialUrl.nav === "me")) {
        if (initialUrl.scope === "personal") {
          pendingPersonalScopeRef.current = true;
          if (personalScopeId) {
            selectPersonalScope(personalScopeId);
            pendingPersonalScopeRef.current = false;
          }
        } else {
          setScopeFilter(initialUrl.scope);
        }
      }
      if (initialUrl.view) setCalMode(initialUrl.view);
      if (initialUrl.week !== undefined) setWeekOffset(initialUrl.week);
      if (initialUrl.task) openInspector(initialUrl.task);
      prevNavForUrlRef.current = initialUrl.nav || activeNav;
      prevScopeForUrlRef.current =
        initialUrl.scope === "personal"
          ? personalScopeId || scopeFilter
          : initialUrl.scope || scopeFilter;
      prevTaskForUrlRef.current = initialUrl.task ?? inspectedTaskId;
      pendingInitialUrlRef.current = null;
    }
    const onPopState = () => {
      const nextPath = window.location.pathname;
      setPathname(nextPath);
      if (nextPath === "/") {
        applyingPopStateRef.current = true;
        const parsed = parseWorkspaceUrl(window.location.search);
        const nextNav = parsed.nav || "me";
        setActiveNav(nextNav);
        if (nextNav === "me") {
          if (parsed.scope === "personal") {
            const pId = personalScopeIdRef.current;
            if (pId) selectPersonalScope(pId);
            else pendingPersonalScopeRef.current = true;
          } else {
            pendingPersonalScopeRef.current = false;
            setScopeFilter(parsed.scope || "ALL");
          }
        }
        setCalMode(parsed.view || "timeline");
        setWeekOffset(parsed.week ?? 0);
        if (parsed.task) openInspector(parsed.task);
        else closeInspector();
        queueMicrotask(() => {
          applyingPopStateRef.current = false;
        });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const personalScopeIdRef = useRef<string | null>(personalScopeId ?? null);
  personalScopeIdRef.current = personalScopeId ?? null;

  useEffect(() => {
    if (pendingPersonalScopeRef.current && personalScopeId) {
      pendingPersonalScopeRef.current = false;
      selectPersonalScope(personalScopeId);
    }
  }, [personalScopeId, selectPersonalScope]);

  useEffect(() => {
    if (!authenticated || pathname !== "/" || typeof window === "undefined") return;
    if (pendingInitialUrlRef.current !== null || pendingPersonalScopeRef.current) return;
    const nextSearch = buildWorkspaceSearch(
      { activeNav, scopeFilter, calMode, weekOffset, inspectedTaskId },
      window.location.search
    );
    const nextUrl = `/${nextSearch}`;
    const curUrl = `${window.location.pathname}${window.location.search}`;
    const wasPopState = applyingPopStateRef.current;
    if (wasPopState) {
      applyingPopStateRef.current = false;
    }
    if (nextUrl !== curUrl && !wasPopState) {
      if (
        prevNavForUrlRef.current !== activeNav ||
        prevScopeForUrlRef.current !== scopeFilter ||
        prevTaskForUrlRef.current !== inspectedTaskId
      ) {
        window.history.pushState({}, "", nextUrl);
      } else {
        window.history.replaceState({}, "", nextUrl);
      }
    }
    prevNavForUrlRef.current = activeNav;
    prevScopeForUrlRef.current = scopeFilter;
    prevTaskForUrlRef.current = inspectedTaskId;
  }, [authenticated, pathname, activeNav, scopeFilter, calMode, weekOffset, inspectedTaskId]);

  const { t, locale } = useT();
  useEffect(() => {
    if (typeof document === "undefined") return;
    const baseName = siteName?.trim() || "OnCue";
    document.title =
      pathname === "/admin"
        ? t("common.document.adminTitle", { siteName: baseName })
        : baseName;
  }, [siteName, pathname, locale, t]);

  return { pathname, setPathname, navigateTo };
}
