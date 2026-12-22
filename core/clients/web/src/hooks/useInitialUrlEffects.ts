import { useEffect, useRef, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { api, formatFriendlyError, setStoredToken, setUnauthorizedHandler } from "../lib/api";
import type { InvitePreview } from "../lib/types";
import type { ToastItem } from "../store/uiStore";

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

interface UseInitialUrlEffectsOptions {
  qc: QueryClient;
  authenticated: boolean;
  pathname: string;
  setPathname: (next: string) => void;
  billingEnabled: boolean;
  pushToast: PushToastFn;
}

export function useInitialUrlEffects({
  qc,
  authenticated,
  pathname,
  setPathname,
  billingEnabled,
  pushToast,
}: UseInitialUrlEffectsOptions) {
  const [initialVerifyToken, setInitialVerifyToken] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname === "/verify-email"
      ? params.get("token") || ""
      : params.get("verify_token") || "";
  });
  const [initialResetToken, setInitialResetToken] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname === "/reset-password"
      ? params.get("token") || ""
      : params.get("reset_token") || "";
  });
  const [pendingInvite, setPendingInvite] = useState<{
    code: string;
    preview: InvitePreview;
  } | null>(null);
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  const handledInviteCodeRef = useRef<string | null>(null);
  const lastUnauthorizedAtRef = useRef(0);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setStoredToken(null);
      void qc.invalidateQueries({ queryKey: ["me"] });
      const now = Date.now();
      if (now - lastUnauthorizedAtRef.current > 3000) {
        lastUnauthorizedAtRef.current = now;
        pushToast({ message: "登录状态已失效，请重新登录", tone: "warn" });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [qc, pushToast]);

  useEffect(() => {
    const cleanTok = initialVerifyToken.trim();
    if (!authenticated || pathname !== "/verify-email" || !cleanTok) return;
    let cancelled = false;
    api
      .verifyEmail(cleanTok)
      .then(() => {
        if (cancelled) return;
        pushToast({ message: "绑定邮箱验证成功", tone: "success" });
        void qc.invalidateQueries({ queryKey: ["me"] });
      })
      .catch((err) => {
        if (cancelled) return;
        pushToast({
          message: formatFriendlyError(err, "邮箱验证链接无效或已过期"),
          tone: "warn",
        });
      })
      .finally(() => {
        if (cancelled) return;
        setInitialVerifyToken("");
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", "/");
        }
        setPathname("/");
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, pathname, initialVerifyToken, qc, pushToast, setPathname]);

  useEffect(() => {
    if (!authenticated) return;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get("invite") || "").trim();
    if (!code || handledInviteCodeRef.current === code) return;
    handledInviteCodeRef.current = code;
    api
      .previewInvite(code)
      .then((preview) => {
        window.history.replaceState({}, "", window.location.pathname);
        setPendingInvite({ code, preview });
      })
      .catch((err) => {
        window.history.replaceState({}, "", window.location.pathname);
        pushToast({
          message: formatFriendlyError(err, "邀请链接无效或已过期"),
          tone: "warn",
        });
      });
  }, [authenticated, pushToast]);

  useEffect(() => {
    if (!authenticated || !billingEnabled) return;
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("billing_order");
    const resultFlag = params.get("billing_result");
    if (!orderId && !resultFlag) return;
    window.history.replaceState({}, "", window.location.pathname);
    if (orderId) {
      void import("../lib/billingApi").then(({ billingApi }) =>
        billingApi
          .getOrder(orderId)
          .then((res) => {
            if (res.order.status === "paid") {
              pushToast({ message: "支付成功，套餐已生效", tone: "success" });
            } else if (resultFlag === "cancel") {
              pushToast({ message: "已取消支付", tone: "info" });
            } else {
              pushToast({ message: "正在确认支付结果，请稍后在「套餐与账单」查看", tone: "info" });
            }
            void qc.invalidateQueries();
          })
          .catch(() => {})
      );
    } else if (resultFlag === "cancel") {
      pushToast({ message: "已取消支付", tone: "info" });
    }
  }, [authenticated, billingEnabled, qc, pushToast]);

  return {
    initialVerifyToken,
    setInitialVerifyToken,
    initialResetToken,
    setInitialResetToken,
    pendingInvite,
    setPendingInvite,
    acceptingInvite,
    setAcceptingInvite,
  };
}
