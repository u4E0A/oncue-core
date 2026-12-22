import { useEffect, useState } from "react";
import { Copy, KeyRound, X } from "lucide-react";
import { useT } from "../../i18n";
import { adminApi } from "../../lib/adminApi";
import { copyTextWithToast } from "../../lib/clipboard";
import type { AdminUser, PlanTier } from "../../lib/types";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";
import { CueSwitch } from "../ui/CueSwitch";
import { InlineConfirm } from "../ui/InlineConfirm";
import { PLAN_LABELS, formatDateTime } from "./adminShared";

interface UserDrawerProps {
  selectedUser: AdminUser | null;
  currentUserId: string;
  quotaEnabled: boolean;
  onClose: () => void;
  onMutated: () => Promise<void>;
}

export function UserDrawer({
  selectedUser,
  currentUserId,
  quotaEnabled,
  onClose,
  onMutated,
}: UserDrawerProps) {
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const { busy: busyAction, run } = useAsyncRunner(t("admin.err.actionFailed"));
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPasswordVal, setResetPasswordVal] = useState("");
  const [confirmAdmin, setConfirmAdmin] = useState(false);

  useEffect(() => {
    setResetOpen(false);
    setResetPasswordVal("");
    setConfirmAdmin(false);
  }, [selectedUser?.user_id]);

  useEffect(() => {
    if (!selectedUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedUser, onClose]);

  if (!selectedUser) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div onClick={onClose} className="fixed inset-0 bg-black/15" aria-hidden="true" />
      <aside
        aria-label={t("admin.drawer.aria", { name: selectedUser.display_name })}
        className="relative z-10 flex h-full w-full max-w-[400px] flex-col border-l border-[#E5E7EB] bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[#E5E7EB] px-5 py-4">
          <div>
            <div className="text-sm font-semibold text-[#111827]">{selectedUser.display_name}</div>
            <div className="font-mono-num text-xs text-[#6B7280]">@{selectedUser.username}</div>
          </div>
          <button
            type="button"
            aria-label={t("admin.drawer.closeAria")}
            onClick={onClose}
            className="rounded-md p-1 text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-xs">
          <section className="pb-4">
            <h3 className="mb-2.5 font-semibold text-[#111827]">
              {t("admin.drawer.accountInfo")}
            </h3>
            <dl className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">{t("admin.drawer.internalId")}</dt>
                <dd className="flex items-center gap-1.5">
                  <code className="font-mono-num text-[11px] text-[#111827]">
                    {selectedUser.user_id}
                  </code>
                  <button
                    type="button"
                    aria-label={t("admin.drawer.copyIdAria")}
                    onClick={() =>
                      void copyTextWithToast(
                        selectedUser.user_id,
                        t("admin.drawer.copyIdLabel"),
                        pushToast
                      )
                    }
                    className="rounded p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">{t("admin.drawer.email")}</dt>
                <dd className="font-mono-num text-[#111827]">
                  {selectedUser.email || t("admin.drawer.unbound")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">{t("admin.drawer.createdAt")}</dt>
                <dd className="font-mono-num text-[#111827]">
                  {formatDateTime(selectedUser.created_at)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="border-t border-[#E5E7EB] py-4">
            <h3 className="mb-3 font-semibold text-[#111827]">
              {t("admin.drawer.permsHeading")}
            </h3>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-[#111827]">
                      {t("admin.drawer.adminToggle")}
                    </div>
                    <div className="text-[11px] text-[#6B7280]">
                      {t("admin.drawer.adminToggleHint")}
                    </div>
                  </div>
                  <CueSwitch
                    checked={selectedUser.is_instance_admin}
                    ariaLabel={t("admin.drawer.adminToggleAria")}
                    tone="ink"
                    disabled={busyAction || selectedUser.user_id === currentUserId}
                    onCheckedChange={() => setConfirmAdmin((v) => !v)}
                  />
                </div>
                {confirmAdmin && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#78350F]">
                    <span>
                      {selectedUser.is_instance_admin
                        ? t("admin.drawer.adminRevokePrompt")
                        : t("admin.drawer.adminGrantPrompt")}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() =>
                          void run(async () => {
                            await adminApi.patchUser(selectedUser.user_id, {
                              is_instance_admin: !selectedUser.is_instance_admin,
                            });
                            await onMutated();
                            setConfirmAdmin(false);
                            pushToast({
                              message: selectedUser.is_instance_admin
                                ? t("admin.drawer.adminRevoked")
                                : t("admin.drawer.adminGranted"),
                              tone: "success",
                            });
                          })
                        }
                        className="rounded bg-[#111827] px-2 py-0.5 font-medium text-white disabled:opacity-40"
                      >
                        {t("common.action.confirm")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAdmin(false)}
                        className="rounded px-1.5 py-0.5 text-[#78350F] hover:bg-[#FEF3C7]"
                      >
                        {t("common.action.cancel")}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-[#111827]">
                    {t("admin.drawer.emailVerified")}
                  </div>
                  <div className="text-[11px] text-[#6B7280]">
                    {selectedUser.email
                      ? t("admin.drawer.emailVerifiedHint")
                      : t("admin.drawer.emailMissingHint")}
                  </div>
                </div>
                <CueSwitch
                  checked={selectedUser.email_verified}
                  ariaLabel={t("admin.drawer.emailVerifiedAria")}
                  tone="ink"
                  disabled={busyAction || !selectedUser.email}
                  onCheckedChange={(checked) =>
                    void run(async () => {
                      await adminApi.patchUser(selectedUser.user_id, {
                        email_verified: checked,
                      });
                      await onMutated();
                      pushToast({
                        message: checked
                          ? t("admin.drawer.markedVerified")
                          : t("admin.drawer.markedUnverified"),
                        tone: "success",
                      });
                    })
                  }
                />
              </div>

              {quotaEnabled && (
                <div className="flex items-center justify-between gap-3 border-t border-[#F3F4F6] pt-3">
                  <div>
                    <div className="font-medium text-[#111827]">
                      {t("admin.drawer.planLabel")}
                    </div>
                    <div className="text-[11px] text-[#6B7280]">{t("admin.drawer.planHint")}</div>
                  </div>
                  <CueSelect
                    ariaLabel={t("admin.drawer.planAria")}
                    size="sm"
                    disabled={busyAction}
                    value={(selectedUser.plan_tier || "free") as PlanTier}
                    onValueChange={(nextTier) =>
                      void run(async () => {
                        await adminApi.patchUser(selectedUser.user_id, {
                          plan_tier: nextTier,
                        });
                        await onMutated();
                        pushToast({
                          message: t("admin.drawer.planUpdated", { tier: PLAN_LABELS[nextTier] }),
                          tone: "success",
                        });
                      })
                    }
                    options={[
                      { value: "free", label: PLAN_LABELS.free },
                      { value: "pro", label: PLAN_LABELS.pro },
                      { value: "unlimited", label: PLAN_LABELS.unlimited },
                    ]}
                    className="w-28"
                    align="end"
                  />
                </div>
              )}
            </div>
          </section>

          <section className="border-t border-[#E5E7EB] py-4">
            <h3 className="mb-3 font-semibold text-[#111827]">
              {t("admin.drawer.securityHeading")}
            </h3>
            <div className="flex flex-wrap gap-2">
              <InlineConfirm
                key={`${selectedUser.user_id}:sessions`}
                tone="danger"
                size="xs"
                variant="banner"
                busy={busyAction}
                triggerLabel={t("admin.drawer.revokeAll")}
                triggerClassName="rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-40"
                promptText={t("admin.drawer.revokePrompt")}
                confirmLabel={t("common.action.confirm")}
                onConfirm={async () => {
                  let ok = false;
                  await run(async () => {
                    const res = await adminApi.revokeUserSessions(selectedUser.user_id);
                    await onMutated();
                    pushToast({
                      message: tPlural("admin.drawer.revokedSessions", res.revoked_sessions),
                      tone: "success",
                    });
                    ok = true;
                  });
                  return ok;
                }}
              />
              <button
                type="button"
                onClick={() => {
                  setResetOpen((v) => !v);
                  setResetPasswordVal("");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB]"
              >
                <KeyRound className="h-3 w-3" />
                {t("admin.drawer.resetPwBtn")}
              </button>
            </div>

            {resetOpen && (
              <div className="mt-3 flex items-center gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-2.5">
                <input
                  type="password"
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  placeholder={t("admin.drawer.newPwPlaceholder")}
                  className="min-w-0 flex-1 rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  disabled={busyAction || resetPasswordVal.length < 6}
                  onClick={() =>
                    void run(
                      async () => {
                        const res = await adminApi.resetUserPassword(
                          selectedUser.user_id,
                          resetPasswordVal
                        );
                        setResetOpen(false);
                        setResetPasswordVal("");
                        await onMutated();
                        pushToast({
                          message: tPlural("admin.drawer.pwResetDone", res.revoked_sessions),
                          tone: "success",
                        });
                      },
                      { errorFallback: t("admin.drawer.resetFailed") }
                    )
                  }
                  className="rounded bg-[#111827] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  {t("common.action.confirm")}
                </button>
              </div>
            )}
          </section>

          <section className="border-t border-[#E5E7EB] pt-4">
            <h3 className="mb-2 font-semibold text-[#111827]">
              {t("admin.drawer.statusHeading")}
            </h3>
            {selectedUser.is_disabled ? (
              <button
                type="button"
                disabled={busyAction || selectedUser.user_id === currentUserId}
                onClick={() =>
                  void run(async () => {
                    await adminApi.patchUser(selectedUser.user_id, {
                      is_disabled: false,
                    });
                    await onMutated();
                    pushToast({ message: t("admin.drawer.restored"), tone: "success" });
                  })
                }
                className="rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
              >
                {t("admin.drawer.restore")}
              </button>
            ) : (
              <InlineConfirm
                key={`${selectedUser.user_id}:disable`}
                tone="danger"
                size="xs"
                variant="banner"
                disabled={selectedUser.user_id === currentUserId}
                busy={busyAction}
                triggerLabel={t("admin.drawer.disable")}
                triggerClassName="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 font-medium text-[#B91C1C] hover:bg-[#FEE2E2] disabled:opacity-40"
                promptText={t("admin.drawer.disablePrompt")}
                confirmLabel={t("admin.drawer.disable")}
                onConfirm={async () => {
                  let ok = false;
                  await run(async () => {
                    await adminApi.patchUser(selectedUser.user_id, {
                      is_disabled: true,
                    });
                    await onMutated();
                    pushToast({ message: t("admin.drawer.disabled"), tone: "success" });
                    ok = true;
                  });
                  return ok;
                }}
              />
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
