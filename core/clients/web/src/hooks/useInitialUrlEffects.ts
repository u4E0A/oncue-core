import { useEffect, useRef, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { ensureOptionalNamespace, t } from "../i18n";
import { api, formatFriendlyError, setStoredToken, setUnauthorizedHandler } from "../lib/api";
import { resetClientSessionState } from "../lib/sessionReset";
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
      resetClientSessionState(qc);
      void qc.invalidateQueries({ queryKey: ["me"] });
      const now = Date.now();
      if (now - lastUnauthorizedAtRef.current > 3000) {
        lastUnauthorizedAtRef.current = now;
        pushToast({ message: t("workspace.sessionExpired"), tone: "warn" });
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
        pushToast({ message: t("workspace.verifyEmailSuccess"), tone: "success" });
        void qc.invalidateQueries({ queryKey: ["me"] });
      })
      .catch((err) => {
        if (cancelled) return;
        pushToast({
          message: formatFriendlyError(err, t("workspace.verifyEmailInvalid")),
          tone: "warn",
        });
      })
      .finally(() => {
        if (cancelled) return;
        setInitialVerifyToken("");
        if (typeof window !== "undefined") {
          const next = new URLSearchParams(window.location.search);
          next.delete("token");
          next.delete("verify_token");
          const qs = next.toString();
          const targetPath = window.location.pathname === "/verify-email" ? "/" : window.location.pathname;
          window.history.replaceState({}, "", `${targetPath}${qs ? `?${qs}` : ""}`);
          if (targetPath === "/") setPathname("/");
        } else {
          setPathname("/");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, pathname, initialVerifyToken, qc, pushToast, setPathname]);

  useEffect(() => {
    if (!authenticated) return;
    const params = new URLSearchParams(window.location.search);
    let storedCode = "";
    try {
      storedCode = window.sessionStorage.getItem("oncue.pending_invite_code") || "";
    } catch {
      storedCode = "";
    }
    const code = (params.get("invite") || storedCode).trim();
    if (!code || handledInviteCodeRef.current === code) return;
    handledInviteCodeRef.current = code;
    try {
      window.sessionStorage.removeItem("oncue.pending_invite_code");
    } catch {
      // ignore storage errors
    }
    let cancelled = false;
    const stripInviteParam = () => {
      const next = new URLSearchParams(window.location.search);
      next.delete("invite");
      const qs = next.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    };
    api
      .previewInvite(code)
      .then((preview) => {
        if (cancelled) return;
        stripInviteParam();
        setPendingInvite({ code, preview });
      })
      .catch((err) => {
        if (cancelled) return;
        stripInviteParam();
        pushToast({
          message: formatFriendlyError(err, t("workspace.inviteInvalid")),
          tone: "warn",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, pushToast]);

  useEffect(() => {
    if (!authenticated || !billingEnabled) return;
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("billing_order");
    const resultFlag = params.get("billing_result");
    if (!orderId && !resultFlag) return;
    params.delete("billing_order");
    params.delete("billing_result");
    const nextQs = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${nextQs ? `?${nextQs}` : ""}`);
    let cancelled = false;
    if (orderId) {
      void Promise.all([
        ensureOptionalNamespace("billing"),
        import("../lib/billingApi"),
      ]).then(([, { billingApi }]) =>
        billingApi
          .getOrder(orderId)
          .then((res) => {
            if (cancelled) return;
            if (res.order.status === "paid") {
              if (res.order.deferred_conflict) {
                pushToast({
                  message: res.order.conflict_message || t("billing.return.deferredConflict"),
                  tone: "warn",
                });
              } else {
                pushToast({ message: t("billing.return.paid"), tone: "success" });
              }
            } else if (resultFlag === "cancel") {
              pushToast({ message: t("billing.return.cancelled"), tone: "info" });
            } else {
              pushToast({ message: t("billing.return.pending"), tone: "info" });
            }
            void qc.invalidateQueries();
          })
          .catch(() => {})
      );
    } else if (resultFlag === "cancel") {
      void ensureOptionalNamespace("billing").then(() => {
        if (cancelled) return;
        pushToast({ message: t("billing.return.cancelled"), tone: "info" });
      });
    }
    return () => {
      cancelled = true;
    };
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
