import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowUpRight,
  Bell,
  BellOff,
  CalendarClock,
  CheckCheck,
  ChevronRight,
  Megaphone,
  ShieldAlert,
} from "lucide-react";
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

type FilterTab = "all" | "unread" | "schedule" | "platform";

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: "all", label: "全部" },
  { id: "unread", label: "未读" },
  { id: "schedule", label: "日程任务" },
  { id: "platform", label: "系统通知" },
];

const KIND_LABELS: Record<string, string> = {
  due_soon_worker: "定时提醒",
  due_soon: "即将开始",
  task_due_soon: "即将开始",
  "task.created": "任务新建",
  "task.assigned": "任务指派",
  "task.accepted": "任务确认",
  "task.declined": "任务拒绝",
  "task.completed": "任务完成",
  "task.cancelled": "任务取消",
  "task.unlocked": "任务解锁",
  "task.slot_requested": "待补充信息",
  "task.negotiation_submitted": "协商调整",
  "task.negotiation_resolved": "协商处理",
  "fact.definition_changed": "资料说明变更",
  "rebalance.requested": "排期协调",
  "rebalance.resolved": "协调完成",
  platform_notice: "系统通知",
  task_negotiation: "协商更新",
  task_assigned: "任务指派",
  task_cancelled: "任务取消",
  rebalance: "排期协调",
  fact_updated: "项目资料更新",
  slot_request: "待补充信息",
  announcement: "全站公告",
};

const SOURCE_LABELS: Record<string, string> = {
  due_soon: "定时提醒",
  due_soon_worker: "定时提醒",
  scheduler: "排期调度",
  admin: "管理员",
  system: "系统",
};

const TRIGGER_KIND_LABELS: Record<string, string> = {
  due_soon: "临近截止提醒",
  before_start: "临近开始提醒",
};

const DETAIL_KEY_LABELS: Record<string, string> = {
  sender: "发布人",
  actor: "操作人",
  source: "触发来源",
  trigger_kind: "提醒类型",
  scope_id: "工作区",
  due_at: "开始时间",
  label: "项目资料",
  task_title: "关联任务",
  reason: "原因说明",
};

function formatNotifTime(iso: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getActionMeta(
  item: UserNotificationItem
): { kind: "task" | "inbox" | "facts" | "account"; label: string } | null {
  const act = item.action_type;
  if ((act === "task" || act === "open_task") && item.action_target_id) {
    return { kind: "task", label: "查看任务" };
  }
  if (act === "inbox" || act === "open_inbox") {
    return { kind: "inbox", label: "前往待处理" };
  }
  if (act === "facts" || act === "open_facts") {
    return { kind: "facts", label: "查看项目资料" };
  }
  if (act === "settings_account" || act === "open_settings_account") {
    return { kind: "account", label: "查看账号安全" };
  }
  return null;
}

export function NotificationBell({ scopes = [] }: { scopes?: Scope[] }) {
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

  const formatDetailValue = (key: string, value: unknown): string => {
    const raw = String(value);
    if (key === "source") return SOURCE_LABELS[raw] || raw;
    if (key === "trigger_kind") return TRIGGER_KIND_LABELS[raw] || raw;
    if (key === "due_at") return formatNotifTime(raw);
    if (key === "scope_id") {
      if (raw.startsWith("personal/")) return "个人空间";
      return scopesById[raw]?.name || "工作区";
    }
    return raw;
  };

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
      const res = await api.markAllNotificationsRead(scopedCategory);
      const nowIso = new Date().toISOString();
      setItems((prev) =>
        prev.map((x) => {
          if (
            scopedCategory === "schedule" &&
            x.category !== "schedule"
          ) {
            return x;
          }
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
    const meta = getActionMeta(item);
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
          aria-label="通知中心"
          title="通知中心"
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
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">通知中心</span>
              {unreadCount > 0 && (
                <span className="font-mono-num rounded-full bg-[#FEF2F2] px-2 py-0.5 text-[10px] font-medium text-[#DC2626]">
                  {unreadCount} 未读
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {desktopSupported && (
                <button
                  type="button"
                  title={
                    desktopEnabled && desktopPerm === "granted"
                      ? "点击关闭浏览器桌面提醒"
                      : "点击开启浏览器桌面提醒"
                  }
                  onClick={async () => {
                    if (desktopEnabled && desktopPerm === "granted") {
                      setDesktopNotificationEnabled(false);
                      setDesktopEnabled(false);
                      pushToast({ message: "已关闭桌面提醒", tone: "info" });
                      return;
                    }
                    const nextPerm = await requestDesktopNotificationPermission();
                    setDesktopPerm(nextPerm);
                    const nextEnabled = getDesktopNotificationEnabled();
                    setDesktopEnabled(nextEnabled);
                    if (nextPerm === "granted") {
                      pushToast({ message: "已开启桌面提醒", tone: "success" });
                    } else if (nextPerm === "denied") {
                      pushToast({
                        message: "浏览器已拦截通知权限，请在浏览器设置中允许",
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
                  <span>{desktopEnabled && desktopPerm === "granted" ? "桌面已开启" : "桌面提醒"}</span>
                </button>
              )}
              <button
                type="button"
                disabled={markingAll || unreadCount === 0}
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#0E7490] hover:bg-[#ECFEFF] disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                全部已读
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
            <div className="flex items-center gap-1">
              {FILTER_TABS.map((ft) => (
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
                仅标本类已读
              </button>
            )}
          </div>

          <div className="max-h-[380px] overflow-y-auto divide-y divide-[#F1F5F9]">
            {loading && items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[#64748B]">
                正在加载通知…
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[#64748B]">
                {tab === "unread" ? "暂无未读通知" : "暂无该分类通知"}
              </div>
            ) : (
              filteredItems.map((item) => {
                const expanded = expandedId === item.notif_id;
                const actionMeta = getActionMeta(item);
                const detailEntries = Object.entries(item.detail || {}).filter(
                  ([k, v]) =>
                    Object.hasOwn(DETAIL_KEY_LABELS, k) &&
                    v !== null &&
                    v !== undefined &&
                    typeof v !== "object" &&
                    String(v).trim() !== ""
                );

                return (
                  <div
                    key={item.notif_id}
                    className={`px-4 py-3 transition-colors ${
                      item.read ? "bg-white" : "bg-[#ECFEFF]/35"
                    } hover:bg-[#F8FAFC]`}
                  >
                    <div className="flex items-start gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedId(expanded ? null : item.notif_id);
                          void handleMarkOneRead(item);
                        }}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                      >
                        <span
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                            item.category === "security"
                              ? "bg-[#FEF2F2] text-[#DC2626]"
                              : item.category === "platform"
                                ? "bg-[#ECFEFF] text-[#0E7490]"
                                : "bg-[#F1F5F9] text-[#475569]"
                          }`}
                        >
                          {item.category === "security" ? (
                            <ShieldAlert className="h-3.5 w-3.5" />
                          ) : item.category === "platform" ? (
                            <Megaphone className="h-3.5 w-3.5" />
                          ) : (
                            <CalendarClock className="h-3.5 w-3.5" />
                          )}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 truncate text-xs font-semibold text-[#0F172A]">
                              {!item.read && (
                                <span
                                  aria-label="未读标记"
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0E7490]"
                                />
                              )}
                              <span className="truncate">{item.title}</span>
                            </span>
                            <span className="font-mono-num shrink-0 text-[10px] text-[#64748B]">
                              {formatNotifTime(item.created_at)}
                            </span>
                          </div>
                          {item.body ? (
                            <p
                              className={`mt-0.5 text-[11px] leading-relaxed text-[#475569] ${
                                expanded ? "" : "line-clamp-2"
                              }`}
                            >
                              {item.body}
                            </p>
                          ) : null}
                        </div>
                      </button>

                      {actionMeta && !expanded && (
                        <button
                          type="button"
                          aria-label={`直达${actionMeta.label}`}
                          title={actionMeta.label}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAction(item);
                          }}
                          className="mt-0.5 shrink-0 rounded-md p-1 text-[#0E7490] hover:bg-[#ECFEFF]"
                        >
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {expanded && (
                      <div className="mt-2.5 ml-8.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-[11px]">
                        <div className="flex items-center justify-between text-[10px] text-[#64748B]">
                          <span>
                            分类：
                            {item.category === "security"
                              ? "安全提醒"
                              : item.category === "platform"
                                ? "系统通知"
                                : "日程任务"}
                          </span>
                          {KIND_LABELS[item.kind.toLowerCase()] ? (
                            <span>{KIND_LABELS[item.kind.toLowerCase()]}</span>
                          ) : null}
                        </div>

                        {detailEntries.length > 0 && (
                          <div className="mt-2 flex flex-col gap-1 border-t border-[#E2E8F0] pt-2">
                            {detailEntries.map(([k, v]) => (
                              <div
                                key={k}
                                className="flex items-baseline justify-between gap-2 text-[10px]"
                              >
                                <span className="shrink-0 text-[#64748B]">
                                  {DETAIL_KEY_LABELS[k] || k}
                                </span>
                                <span className="font-mono-num truncate text-[#0F172A]">
                                  {formatDetailValue(k, v)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {actionMeta && (
                          <div className="mt-2 flex justify-end border-t border-[#E2E8F0] pt-2">
                            <button
                              type="button"
                              onClick={() => handleAction(item)}
                              className="inline-flex items-center gap-0.5 rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75]"
                            >
                              {actionMeta.label}
                              <ChevronRight className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
