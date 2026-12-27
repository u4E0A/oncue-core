import { useEffect, useRef } from "react";
import { AlertTriangle, Check, CreditCard, ExternalLink, QrCode, RefreshCw } from "lucide-react";
import { formatIntlDate, useT } from "../../../i18n";
import { formatFriendlyError } from "../../../lib/api";
import { billingApi } from "../../../lib/billingApi";
import { ORDER_STATUS_LABELS } from "../../../lib/billingLabels";
import type { BillingCheckoutResponse, BillingOrderItem } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";

export interface ActiveCheckoutState {
  orderId: string;
  planName: string;
  amountLabel: string;
  channelId: string;
  res: BillingCheckoutResponse;
  paid: boolean;
  deferredConflict?: boolean;
  conflictMessage?: string | null;
  terminalStatus?: BillingOrderItem["status"] | null;
}

interface BillingCheckoutModalProps {
  activeCheckout: ActiveCheckoutState;
  onClose: () => void;
  onPaid: () => void;
  onDeferredConflict?: (message?: string | null) => void;
  onTerminalStatus?: (status: BillingOrderItem["status"]) => void;
}

export function BillingCheckoutModal({
  activeCheckout,
  onClose,
  onPaid,
  onDeferredConflict,
  onTerminalStatus,
}: BillingCheckoutModalProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  const mountedRef = useRef(true);
  const orderIdRef = useRef(activeCheckout.orderId);
  orderIdRef.current = activeCheckout.orderId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleRefreshStatus = async () => {
    const reqOrderId = activeCheckout.orderId;
    try {
      const res = await billingApi.getOrder(reqOrderId);
      if (!mountedRef.current || orderIdRef.current !== reqOrderId) return;
      if (res.order.status === "paid") {
        if (res.order.deferred_conflict) {
          onDeferredConflict?.(res.order.conflict_message);
        } else {
          onPaid();
        }
      } else if (
        res.order.status === "failed" ||
        res.order.status === "expired" ||
        res.order.status === "refunded" ||
        res.order.status === "canceled"
      ) {
        onTerminalStatus?.(res.order.status);
        pushToast({
          message: t("billing.checkout.statusToast", {
            status: ORDER_STATUS_LABELS[res.order.status],
          }),
          tone: "info",
        });
      } else {
        pushToast({
          message: t("billing.checkout.statusToast", {
            status: ORDER_STATUS_LABELS[res.order.status],
          }),
          tone: "info",
        });
      }
    } catch (err) {
      if (!mountedRef.current || orderIdRef.current !== reqOrderId) return;
      pushToast({
        message: formatFriendlyError(err, t("billing.user.loadFailed")),
        tone: "warn",
      });
    }
  };

  return (
    <div
      className={`rounded-xl border p-4 ${
        activeCheckout.deferredConflict
          ? "border-[#FDE68A] bg-[#FFFBEB]/80"
          : "border-[#A5F3FC] bg-[#ECFEFF]/55"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          {activeCheckout.res.checkout_mode === "qrcode" ? (
            <QrCode className="h-4 w-4 text-[#0E7490]" />
          ) : (
            <CreditCard className="h-4 w-4 text-[#0E7490]" />
          )}
          <div>
            <div className="font-semibold text-[#0F172A]">
              {activeCheckout.deferredConflict
                ? t("billing.checkout.deferredTitle", { plan: activeCheckout.planName })
                : activeCheckout.paid
                  ? t("billing.checkout.paidTitle", { plan: activeCheckout.planName })
                  : t("billing.checkout.pendingTitle", {
                      plan: activeCheckout.planName,
                      amount: activeCheckout.amountLabel,
                    })}
            </div>
            <div className="font-mono-num text-[11px] text-[#64748B]">
              {t("billing.checkout.orderId", { id: activeCheckout.orderId })}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
        >
          {t("common.action.close")}
        </button>
      </div>

      {activeCheckout.deferredConflict ? (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#FDE68A] bg-[#FEF3C7]/70 px-3 py-2 text-[#92400E]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {activeCheckout.conflictMessage || t("billing.checkout.deferredDescFallback")}
          </span>
        </div>
      ) : activeCheckout.terminalStatus ? (
        <div className="mt-3 rounded-lg bg-[#F1F5F9] px-3 py-2 text-[#475569]">
          {t("billing.checkout.terminalDesc", {
            status: ORDER_STATUS_LABELS[activeCheckout.terminalStatus],
          })}
        </div>
      ) : activeCheckout.paid ? (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-[#ECFDF5] px-3 py-2 text-[#047857]">
          <Check className="h-4 w-4" />
          <span>{t("billing.checkout.paidDesc")}</span>
        </div>
      ) : activeCheckout.res.checkout_mode === "qrcode" && activeCheckout.res.qr_code_url ? (
        <div className="mt-3 flex flex-col items-center gap-2.5 sm:flex-row">
          <img
            src={activeCheckout.res.qr_code_url}
            alt={t("billing.checkout.qrAlt")}
            className="h-44 w-44 rounded-lg border border-[#E2E8F0] bg-white p-2 shadow-2xs"
          />
          <div className="flex flex-col gap-2 text-[11px] text-[#475569]">
            <p>{t("billing.checkout.qrHint")}</p>
            {activeCheckout.res.expires_at && (
              <p className="font-mono-num text-[#64748B]">
                {t("billing.checkout.qrExpires", {
                  time: formatIntlDate(new Date(activeCheckout.res.expires_at), {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: false,
                  }),
                })}
              </p>
            )}
            <button
              type="button"
              onClick={() => void handleRefreshStatus()}
              className="inline-flex w-fit items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 font-medium text-[#0F172A]"
            >
              <RefreshCw className="h-3 w-3" />
              {t("billing.checkout.refreshStatus")}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <a
            href={activeCheckout.res.checkout_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md bg-[#0E7490] px-3 py-1.5 font-medium text-white hover:bg-[#155E75]"
          >
            {t("billing.checkout.openPortal")}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            onClick={() => void handleRefreshStatus()}
            className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-medium text-[#0F172A]"
          >
            {t("billing.checkout.paidRefresh")}
          </button>
        </div>
      )}
    </div>
  );
}
