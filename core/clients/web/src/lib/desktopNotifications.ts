const STORAGE_KEY = "oncue_desktop_notifications_enabled";

export type DesktopPermissionState = NotificationPermission | "unsupported";

export function isDesktopNotificationSupported(): boolean {
  return typeof window !== "undefined" && typeof window.Notification !== "undefined";
}

export function getDesktopNotificationPermission(): DesktopPermissionState {
  if (!isDesktopNotificationSupported()) return "unsupported";
  return window.Notification.permission;
}

export function getDesktopNotificationEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setDesktopNotificationEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage quota errors
  }
}

export async function requestDesktopNotificationPermission(): Promise<DesktopPermissionState> {
  if (!isDesktopNotificationSupported()) return "unsupported";
  if (window.Notification.permission === "granted") {
    setDesktopNotificationEnabled(true);
    return "granted";
  }
  const result = await window.Notification.requestPermission();
  if (result === "granted") {
    setDesktopNotificationEnabled(true);
  }
  return result;
}

export function showDesktopNotification(options: {
  title: string;
  body?: string;
  tag?: string;
  onlyWhenHidden?: boolean;
  onClick?: () => void;
}): boolean {
  if (!isDesktopNotificationSupported()) return false;
  if (!getDesktopNotificationEnabled()) return false;
  if (window.Notification.permission !== "granted") return false;
  if (
    options.onlyWhenHidden &&
    typeof document !== "undefined" &&
    document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus())
  ) {
    return false;
  }

  try {
    const notif = new window.Notification(options.title, {
      body: options.body || undefined,
      tag: options.tag || undefined,
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore focus restriction
      }
      options.onClick?.();
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}
