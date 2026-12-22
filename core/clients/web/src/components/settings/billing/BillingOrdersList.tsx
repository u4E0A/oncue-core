import { formatBillingPrice } from "../../../lib/billingApi";
import { ORDER_STATUS_LABELS } from "../../../lib/billingLabels";
import type { BillingCurrency, BillingOrderItem } from "../../../lib/types";

interface BillingOrdersListProps {
  orders: BillingOrderItem[];
  currencies: BillingCurrency[];
}

export function BillingOrdersList({ orders, currencies }: BillingOrdersListProps) {
  if (orders.length === 0) return null;

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white p-4">
      <div className="mb-2.5 font-semibold text-[#0F172A]">历史订单</div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]">
          <thead>
            <tr className="border-b border-[#E2E8F0] text-[#64748B]">
              <th className="py-1.5 pr-3 font-medium">订单号</th>
              <th className="py-1.5 pr-3 font-medium">方案</th>
              <th className="py-1.5 pr-3 font-medium">金额</th>
              <th className="py-1.5 pr-3 font-medium">状态</th>
              <th className="py-1.5 font-medium">创建时间</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F1F5F9]">
            {orders.map((o) => (
              <tr key={o.order_id}>
                <td className="font-mono-num py-2 pr-3 text-[#0F172A]">{o.order_id}</td>
                <td className="py-2 pr-3">
                  {o.plan_name_snapshot} · {o.billing_cycle === "yearly" ? "年付" : "月付"}
                </td>
                <td className="font-mono-num py-2 pr-3">
                  {formatBillingPrice(o.amount_cents, o.currency, currencies)}
                </td>
                <td className="py-2 pr-3">{ORDER_STATUS_LABELS[o.status]}</td>
                <td className="font-mono-num py-2 text-[#64748B]">
                  {o.created_at ? new Date(o.created_at).toLocaleString("zh-CN") : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
