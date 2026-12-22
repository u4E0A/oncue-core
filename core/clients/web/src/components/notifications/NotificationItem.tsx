import {
  ArrowUpRight,
  CalendarClock,
  ChevronRight,
  Megaphone,
  ShieldAlert,
} from "lucide-react";
import { useT } from "../../i18n";
import type { Scope, UserNotificationItem } from "../../lib/types";
import {
  DETAIL_KEYS,
  formatNotifTime,
  formatNotificationDetailValue,
  getDetailKeyLabel,
  getKindLabel,
  getNotificationActionMeta,
  getNotificationDisplayTitle,
} from "./notificationMeta";

interface NotificationItemProps {
  item: UserNotificationItem;
  expanded: boolean;
  scopesById: Record<string, Scope>;
  onToggleExpand: (item: UserNotificationItem) => void;
  onAction: (item: UserNotificationItem) => void;
}

export function NotificationItem({
  item,
  expanded,
  scopesById,
  onToggleExpand,
  onAction,
}: NotificationItemProps) {
  const { t } = useT();
  const actionMeta = getNotificationActionMeta(item);
  const displayTitle = getNotificationDisplayTitle(item);
  const kindLabel = getKindLabel(item.kind);
  const detailEntries = Object.entries(item.detail || {}).filter(
    ([k, v]) =>
      (DETAIL_KEYS as readonly string[]).includes(k) &&
      v !== null &&
      v !== undefined &&
      typeof v !== "object" &&
      String(v).trim() !== ""
  );

  return (
    <div
      className={`px-4 py-3 transition-colors ${
        item.read ? "bg-white" : "bg-[#ECFEFF]/35"
      } hover:bg-[#F8FAFC]`}
    >
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          onClick={() => onToggleExpand(item)}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          <span
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
              item.category === "security"
                ? "bg-[#FEF2F2] text-[#DC2626]"
                : item.category === "platform"
                  ? "bg-[#EEF2FF] text-[#3B5BDB]"
                  : "bg-[#ECFEFF] text-[#0E7490]"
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
                    aria-label={t("notifications.unreadDot")}
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0E7490]"
                  />
                )}
                <span className="truncate">{displayTitle}</span>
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
            aria-label={t("notifications.actionAria", { label: actionMeta.label })}
            title={actionMeta.label}
            onClick={(e) => {
              e.stopPropagation();
              onAction(item);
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
              {t("notifications.categoryLabel")}:{" "}
              {item.category === "security"
                ? t("notifications.cat.security")
                : item.category === "platform"
                  ? t("notifications.cat.platform")
                  : t("notifications.cat.schedule")}
            </span>
            {kindLabel ? <span>{kindLabel}</span> : null}
          </div>

          {detailEntries.length > 0 && (
            <div className="mt-2 flex flex-col gap-1 border-t border-[#E2E8F0] pt-2">
              {detailEntries.map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-2 text-[10px]">
                  <span className="shrink-0 text-[#64748B]">{getDetailKeyLabel(k)}</span>
                  <span className="font-mono-num truncate text-[#0F172A]">
                    {formatNotificationDetailValue(k, v, scopesById)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {actionMeta && (
            <div className="mt-2 flex justify-end border-t border-[#E2E8F0] pt-2">
              <button
                type="button"
                onClick={() => onAction(item)}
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
}
