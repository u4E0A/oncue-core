import { Check, CreditCard, ExternalLink, QrCode, RefreshCw } from "lucide-react";
import { billingApi } from "../../../lib/billingApi";
import { ORDER_STATUS_LABELS } from "../../../lib/billingLabels";
import type { BillingCheckoutResponse } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";

export interface ActiveCheckoutState {
  orderId: string;
  planName: string;
  amountLabel: string;
  channelId: string;
  res: BillingCheckoutResponse;
  paid: boolean;
}

interface BillingCheckoutModalProps {
  activeCheckout: ActiveCheckoutState;
  onClose: () => void;
  onPaid: () => void;
}

export function BillingCheckoutModal({
  activeCheckout,
  onClose,
  onPaid,
}: BillingCheckoutModalProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const handleRefreshStatus = async () => {
    const res = await billingApi.getOrder(activeCheckout.orderId);
    if (res.order.status === "paid") {
      onPaid();
    } else {
      pushToast({
        message: `当前订单状态：${ORDER_STATUS_LABELS[res.order.status]}`,
        tone: "info",
      });
    }
  };

  return (
    <div className="rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/55 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          {activeCheckout.res.checkout_mode === "qrcode" ? (
            <QrCode className="h-4 w-4 text-[#0E7490]" />
          ) : (
            <CreditCard className="h-4 w-4 text-[#0E7490]" />
          )}
          <div>
            <div className="font-semibold text-[#0F172A]">
              {activeCheckout.paid
                ? `支付成功 · ${activeCheckout.planName}`
                : `待支付 · ${activeCheckout.planName}（${activeCheckout.amountLabel}）`}
            </div>
            <div className="font-mono-num text-[11px] text-[#64748B]">
              订单号：{activeCheckout.orderId}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
        >
          关闭
        </button>
      </div>

      {activeCheckout.paid ? (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-[#ECFDF5] px-3 py-2 text-[#047857]">
          <Check className="h-4 w-4" />
          <span>套餐订阅已激活，配额已实时更新</span>
        </div>
      ) : activeCheckout.res.checkout_mode === "qrcode" && activeCheckout.res.qr_code_url ? (
        <div className="mt-3 flex flex-col items-center gap-2.5 sm:flex-row">
          <img
            src={activeCheckout.res.qr_code_url}
            alt="支付二维码"
            className="h-44 w-44 rounded-lg border border-[#E2E8F0] bg-white p-2 shadow-2xs"
          />
          <div className="flex flex-col gap-2 text-[11px] text-[#475569]">
            <p>请使用对应应用扫码支付，完成后页面将自动刷新。</p>
            {activeCheckout.res.expires_at && (
              <p className="font-mono-num text-[#64748B]">
                二维码有效期至{" "}
                {new Date(activeCheckout.res.expires_at).toLocaleTimeString("zh-CN")}
              </p>
            )}
            <button
              type="button"
              onClick={() => void handleRefreshStatus()}
              className="inline-flex w-fit items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 font-medium text-[#0F172A]"
            >
              <RefreshCw className="h-3 w-3" />
              刷新支付状态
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
            前往支付收银台
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            onClick={() => void handleRefreshStatus()}
            className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-medium text-[#0F172A]"
          >
            已完成支付？刷新状态
          </button>
        </div>
      )}
    </div>
  );
}
