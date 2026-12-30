import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Bell, BellOff, CheckCheck } from "lucide-react";
import { useT } from "../i18n";
import { api } from "../lib/api";
import {
  getDesktopNotificationEnabled,
  getDesktopNotificationPermission,
  isDesktopNotificationSupported,
  requestDesktopNotificationPermission,
  setDesktopNotificationEnabled,
} from "../lib/desktopNotifications";
import type { Scope, UserNotificationItem } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { NotificationItem } from "./notifications/NotificationItem";
import {
  getFilterTabs,
  type FilterTab,
  getNotificationActionMeta,
} from "./notifications/notificationMeta";

export function NotificationBell({ scopes = [] }: { scopes?: Scope[] }) {
  const { t } = useT();
  const notifSyncTick = useUIStore((s) => s.notifSyncTick);
  const openInspector = useUIStore((s) => s.openInspector);
  const setActiveNav = useUIStore((s) => s.setActiveNav);
  const openSettings = useUIStore((s) => s.openSettings);
  const pushToast = useUIStore((s) => s.pushToast);

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<FilterTab>("all");
  const [items, setItems] = useState<UserNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [desktopEnabled, setDesktopEnabled] = useState(() => getDesktopNotificationEnabled());
  const [desktopPerm, setDesktopPerm] = useState(() => getDesktopNotificationPermission());
  const desktopSupported = isDesktopNotificationSupported();
  const fetchSeqRef = useRef(0);

  const scopesById = useMemo(() => {
    const map: Record<string, Scope> = {};
    for (const s of scopes) map[s.scope_id] = s;
    return map;
  }, [scopes]);

  const fetchNotifications = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    try {
      const res = await api.listNotifications({ limit: 50 });
      if (seq !== fetchSeqRef.current) return;
      if (res && Array.isArray(res.items)) {
        setItems(res.items);
        setUnreadCount(res.unread_count ?? res.items.filter((x) => !x.read).length);
      }
    } catch {
      // Safe no-op when unauthenticated or rendered in standalone shell tests
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchNotifications();
  }, [fetchNotifications, notifSyncTick]);

  useEffect(() => {
    if (open) {
      setDesktopEnabled(getDesktopNotificationEnabled());
      setDesktopPerm(getDesktopNotificationPermission());
      void fetchNotifications();
    }
  }, [open, fetchNotifications]);

  const filteredItems = useMemo(() => {
    if (tab === "unread") {
      return items.filter((it) => !it.read || it.notif_id === expandedId);
    }
    if (tab === "schedule") return items.filter((it) => it.category === "schedule");
    if (tab === "platform") {
      return items.filter((it) => it.category === "platform" || it.category === "security");
    }
    return items;
  }, [items, tab, expandedId]);

  const tabCategoryUnread = useMemo(() => {
    if (tab === "schedule") {
      return items.filter((it) => it.category === "schedule" && !it.read).length;
    }
    if (tab === "platform") {
      return items.filter(
        (it) => (it.category === "platform" || it.category === "security") && !it.read
      ).length;
    }
    return unreadCount;
  }, [items, tab, unreadCount]);

  const handleMarkOneRead = async (item: UserNotificationItem) => {
    if (item.read) return;
    setItems((prev) =>
      prev.map((x) =>
        x.notif_id === item.notif_id
          ? { ...x, read: true, read_at: new Date().toISOString() }
          : x
      )
    );
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      const res = await api.markNotificationRead(item.notif_id);
      if (typeof res?.unread_count === "number") {
        setUnreadCount(res.unread_count);
      }
    } catch {
      // ignore rollback noise; next sync refreshes cleanly
    }
  };

  const handleMarkAllRead = async (scopedCategory?: "schedule" | "platform") => {
    setMarkingAll(true);
    try {
      let res;
      if (scopedCategory === "platform") {
        await api.markAllNotificationsRead("platform");
        res = await api.markAllNotificationsRead("security");
      } else {
        res = await api.markAllNotificationsRead(scopedCategory);
      }
      const nowIso = new Date().toISOString();
      setItems((prev) =>
        prev.map((x) => {
          if (scopedCategory === "schedule" && x.category !== "schedule") return x;
          if (
            scopedCategory === "platform" &&
            x.category !== "platform" &&
            x.category !== "security"
          ) {
            return x;
          }
          return { ...x, read: true, read_at: x.read_at || nowIso };
        })
      );
      if (typeof res?.unread_count === "number") {
        setUnreadCount(res.unread_count);
      } else if (!scopedCategory) {
        setUnreadCount(0);
      }
    } catch {
      // ignore
    } finally {
      setMarkingAll(false);
    }
  };

  const handleAction = (item: UserNotificationItem) => {
    const meta = getNotificationActionMeta(item);
    if (!meta) return;
    if (!item.read) {
      void handleMarkOneRead(item);
    }
    setOpen(false);
    setExpandedId(null);
    if (meta.kind === "task" && item.action_target_id) {
      openInspector(item.action_target_id);
    } else if (meta.kind === "inbox") {
      setActiveNav("inbox");
    } else if (meta.kind === "facts") {
      setActiveNav("facts");
    } else if (meta.kind === "account") {
      openSettings("account");
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setExpandedId(null);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t("notifications.title")}
          title={t("notifications.title")}
          className="relative inline-flex items-center justify-center rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-xs text-[#475569] transition-colors hover:border-[#CBD5E1] hover:text-[#0F172A]"
        >
          <Bell className="h-3.5 w-3.5" />
          {unreadCount > 0 && (
            <span
              data-testid="notification-unread-badge"
              className="font-mono-num -right-1.5 -top-1.5 absolute flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#DC2626] px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white"
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-[70] w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-[0_16px_40px_rgba(15,23,42,0.12)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">{t("notifications.title")}</span>
              {unreadCount > 0 && (
                <span className="font-mono-num rounded-full bg-[#FEF2F2] px-2 py-0.5 text-[10px] font-medium text-[#DC2626]">
                  {t("notifications.unreadBadge", { count: unreadCount })}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {desktopSupported && (
                <button
                  type="button"
                  title={
                    desktopEnabled && desktopPerm === "granted"
                      ? t("notifications.desktopDisableTitle")
                      : t("notifications.desktopEnableTitle")
                  }
                  onClick={async () => {
                    if (desktopEnabled && desktopPerm === "granted") {
                      setDesktopNotificationEnabled(false);
                      setDesktopEnabled(false);
                      pushToast({ message: t("notifications.desktopDisabledToast"), tone: "info" });
                      return;
                    }
                    const nextPerm = await requestDesktopNotificationPermission();
                    setDesktopPerm(nextPerm);
                    const nextEnabled = getDesktopNotificationEnabled();
                    setDesktopEnabled(nextEnabled);
                    if (nextPerm === "granted") {
                      pushToast({ message: t("notifications.desktopEnabledToast"), tone: "success" });
                    } else if (nextPerm === "denied") {
                      pushToast({
                        message: t("notifications.desktopDeniedToast"),
                        tone: "warn",
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                >
                  {desktopEnabled && desktopPerm === "granted" ? (
                    <Bell className="h-3.5 w-3.5 text-[#0E7490]" />
                  ) : (
                    <BellOff className="h-3.5 w-3.5 text-[#64748B]" />
                  )}
                  <span>
                    {desktopEnabled && desktopPerm === "granted"
                      ? t("notifications.desktopOn")
                      : t("notifications.desktopOff")}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={markingAll || unreadCount === 0}
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#0E7490] hover:bg-[#ECFEFF] disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                {t("notifications.markAllRead")}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
            <div className="flex flex-wrap items-center gap-1">
              {getFilterTabs().map((ft) => (
                <button
                  key={ft.id}
                  type="button"
                  onClick={() => {
                    setTab(ft.id);
                    setExpandedId(null);
                  }}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    tab === ft.id
                      ? "bg-[#0F172A] text-white"
                      : "text-[#64748B] hover:bg-[#E2E8F0]/60 hover:text-[#0F172A]"
                  }`}
                >
                  {ft.label}
                </button>
              ))}
            </div>
            {(tab === "schedule" || tab === "platform") && tabCategoryUnread > 0 && (
              <button
                type="button"
                disabled={markingAll}
                onClick={() => void handleMarkAllRead(tab)}
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-[#0E7490] hover:bg-[#ECFEFF] disabled:opacity-40"
              >
                {t("notifications.markCategoryRead")}
              </button>
            )}
          </div>

          <div className="max-h-[380px] overflow-y-auto divide-y divide-[#F1F5F9]">
            {loading && items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#64748B]">
                {t("notifications.loading")}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[#64748B]">
                {tab === "unread" ? t("notifications.emptyUnread") : t("notifications.emptyCategory")}
              </div>
            ) : (
              filteredItems.map((item) => (
                <NotificationItem
                  key={item.notif_id}
                  item={item}
                  expanded={expandedId === item.notif_id}
                  scopesById={scopesById}
                  onToggleExpand={(it) => {
                    setExpandedId(expandedId === it.notif_id ? null : it.notif_id);
                    void handleMarkOneRead(it);
                  }}
                  onAction={handleAction}
                />
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
