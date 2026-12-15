export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const raw = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
  return /Mac|iPhone|iPad|iPod/i.test(raw);
}

export function modKeySymbol(): string {
  return isMacPlatform() ? "⌘" : "Ctrl+";
}

export function formatModShortcut(key: string): string {
  return `${modKeySymbol()}${key}`;
}
