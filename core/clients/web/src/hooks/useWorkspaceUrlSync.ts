import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n";
import { buildWorkspaceSearch, parseWorkspaceUrl } from "../lib/urlState";
import type { NavTarget } from "../lib/types";
import { useUIStore } from "../store/uiStore";

interface UseWorkspaceUrlSyncOptions {
  authenticated: boolean;
  siteName?: string;
}

export function useWorkspaceUrlSync({ authenticated, siteName }: UseWorkspaceUrlSyncOptions) {
  const {
    activeNav,
    setActiveNav,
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
  const prevNavForUrlRef = useRef<NavTarget>(activeNav);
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
      if (initialUrl.view) setCalMode(initialUrl.view);
      if (initialUrl.week !== undefined) setWeekOffset(initialUrl.week);
      if (initialUrl.task) openInspector(initialUrl.task);
      prevNavForUrlRef.current = initialUrl.nav || activeNav;
      prevTaskForUrlRef.current = initialUrl.task ?? inspectedTaskId;
      pendingInitialUrlRef.current = null;
    }
    const onPopState = () => {
      const nextPath = window.location.pathname;
      setPathname(nextPath);
      if (nextPath === "/") {
        applyingPopStateRef.current = true;
        const parsed = parseWorkspaceUrl(window.location.search);
        setActiveNav(parsed.nav || "me");
        setCalMode(parsed.view || "timeline");
        setWeekOffset(parsed.week ?? 0);
        if (parsed.task) openInspector(parsed.task);
        else closeInspector();
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!authenticated || pathname !== "/" || typeof window === "undefined") return;
    if (pendingInitialUrlRef.current !== null) return;
    const nextSearch = buildWorkspaceSearch(
      { activeNav, calMode, weekOffset, inspectedTaskId },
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
        prevTaskForUrlRef.current !== inspectedTaskId
      ) {
        window.history.pushState({}, "", nextUrl);
      } else {
        window.history.replaceState({}, "", nextUrl);
      }
    }
    prevNavForUrlRef.current = activeNav;
    prevTaskForUrlRef.current = inspectedTaskId;
  }, [authenticated, pathname, activeNav, calMode, weekOffset, inspectedTaskId]);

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
