export type ThemePreference = "light" | "dark" | "system";

const THEME_STORAGE_KEY = "oncue_theme";

export function getThemePreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage errors
  }
  return "system";
}

export function resolveIsDark(pref: ThemePreference = getThemePreference()): boolean {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

export function applyTheme(pref: ThemePreference = getThemePreference()): boolean {
  const isDark = resolveIsDark(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", isDark);
    root.style.colorScheme = isDark ? "dark" : "light";
  }
  return isDark;
}

export function setThemePreference(pref: ThemePreference): boolean {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // ignore storage quota errors
  }
  return applyTheme(pref);
}

export function initTheme(): () => void {
  applyTheme();
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getThemePreference() === "system") {
      applyTheme("system");
    }
  };
  mq.addEventListener?.("change", onChange);
  return () => mq.removeEventListener?.("change", onChange);
}
