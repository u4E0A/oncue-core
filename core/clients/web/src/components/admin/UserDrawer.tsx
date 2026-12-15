import { useEffect, useState } from "react";
import { Copy, KeyRound, X } from "lucide-react";
import { adminApi } from "../../lib/adminApi";
import { formatFriendlyError } from "../../lib/api";
import type { AdminUser, PlanTier } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";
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
  const { pushToast } = useUIStore();
  const [busyAction, setBusyAction] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPasswordVal, setResetPasswordVal] = useState("");
  const [pendingConfirm, setPendingConfirm] = useState<"admin" | "sessions" | "disable" | null>(
    null
  );

  useEffect(() => {
    setResetOpen(false);
    setResetPasswordVal("");
    setPendingConfirm(null);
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
        aria-label={`用户管理抽屉：${selectedUser.display_name}`}
        className="relative z-10 flex h-full w-full max-w-[400px] flex-col border-l border-[#E5E7EB] bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[#E5E7EB] px-5 py-4">
          <div>
            <div className="text-sm font-semibold text-[#111827]">{selectedUser.display_name}</div>
            <div className="font-mono-num text-xs text-[#6B7280]">@{selectedUser.username}</div>
          </div>
          <button
            type="button"
            aria-label="关闭用户抽屉"
            onClick={onClose}
            className="rounded-md p-1 text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-xs">
          <section className="pb-4">
            <h3 className="mb-2.5 font-semibold text-[#111827]">账号信息</h3>
            <dl className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">内部 ID</dt>
                <dd className="flex items-center gap-1.5">
                  <code className="font-mono-num text-[11px] text-[#111827]">
                    {selectedUser.user_id}
                  </code>
                  <button
                    type="button"
                    aria-label="复制内部 ID"
                    onClick={() => {
                      void navigator.clipboard.writeText(selectedUser.user_id);
                      pushToast({ message: "已复制内部 ID", tone: "info" });
                    }}
                    className="rounded p-1 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">绑定邮箱</dt>
                <dd className="font-mono-num text-[#111827]">
                  {selectedUser.email || "未绑定"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#6B7280]">注册时间</dt>
                <dd className="font-mono-num text-[#111827]">
                  {formatDateTime(selectedUser.created_at)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="border-t border-[#E5E7EB] py-4">
            <h3 className="mb-3 font-semibold text-[#111827]">权限与认证</h3>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-[#111827]">系统管理员</div>
                    <div className="text-[11px] text-[#6B7280]">允许进入 /admin 并修改实例配置</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={selectedUser.is_instance_admin}
                    aria-label="系统管理员开关"
                    disabled={busyAction || selectedUser.user_id === currentUserId}
                    onClick={() => setPendingConfirm((p) => (p === "admin" ? null : "admin"))}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                      selectedUser.is_instance_admin ? "bg-[#111827]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <span
                      className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                        selectedUser.is_instance_admin ? "translate-x-4.5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
                {pendingConfirm === "admin" && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#78350F]">
                    <span>
                      {selectedUser.is_instance_admin
                        ? "确认撤销该账号的管理员权限？"
                        : "确认将该账号设为系统管理员？"}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={async () => {
                          setBusyAction(true);
                          try {
                            await adminApi.patchUser(selectedUser.user_id, {
                              is_instance_admin: !selectedUser.is_instance_admin,
                            });
                            await onMutated();
                            setPendingConfirm(null);
                            pushToast({
                              message: selectedUser.is_instance_admin
                                ? "已撤销管理员权限"
                                : "已设为管理员",
                              tone: "success",
                            });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, "操作失败"),
                              tone: "warn",
                            });
                          } finally {
                            setBusyAction(false);
                          }
                        }}
                        className="rounded bg-[#111827] px-2 py-0.5 font-medium text-white disabled:opacity-40"
                      >
                        确认
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingConfirm(null)}
                        className="rounded px-1.5 py-0.5 text-[#78350F] hover:bg-[#FEF3C7]"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-[#111827]">邮箱已验证</div>
                  <div className="text-[11px] text-[#6B7280]">
                    {selectedUser.email ? "管理员人工核验状态覆盖" : "该账号未绑定邮箱"}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={selectedUser.email_verified}
                  aria-label="邮箱已验证开关"
                  disabled={busyAction || !selectedUser.email}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      await adminApi.patchUser(selectedUser.user_id, {
                        email_verified: !selectedUser.email_verified,
                      });
                      await onMutated();
                      pushToast({
                        message: selectedUser.email_verified ? "已重置为未验证" : "已标记邮箱已验证",
                        tone: "success",
                      });
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, "操作失败"),
                        tone: "warn",
                      });
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                    selectedUser.email_verified ? "bg-[#111827]" : "bg-[#D1D5DB]"
                  }`}
                >
                  <span
                    className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                      selectedUser.email_verified ? "translate-x-4.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>

              {quotaEnabled && (
                <div className="flex items-center justify-between gap-3 border-t border-[#F3F4F6] pt-3">
                  <div>
                    <div className="font-medium text-[#111827]">AI 服务套餐</div>
                    <div className="text-[11px] text-[#6B7280]">调整该账号每日 AI 调用额度</div>
                  </div>
                  <CueSelect
                    ariaLabel="用户 AI 套餐等级"
                    size="sm"
                    disabled={busyAction}
                    value={(selectedUser.plan_tier || "free") as PlanTier}
                    onValueChange={async (nextTier) => {
                      setBusyAction(true);
                      try {
                        await adminApi.patchUser(selectedUser.user_id, {
                          plan_tier: nextTier,
                        });
                        await onMutated();
                        pushToast({
                          message: `已将 AI 套餐调整为「${PLAN_LABELS[nextTier]}」`,
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, "操作失败"),
                          tone: "warn",
                        });
                      } finally {
                        setBusyAction(false);
                      }
                    }}
                    options={[
                      { value: "free", label: "免费版" },
                      { value: "pro", label: "专业版" },
                      { value: "unlimited", label: "无限额" },
                    ]}
                    className="w-28"
                    align="end"
                  />
                </div>
              )}
            </div>
          </section>

          <section className="border-t border-[#E5E7EB] py-4">
            <h3 className="mb-3 font-semibold text-[#111827]">会话与安全</h3>
            <div className="flex flex-wrap gap-2">
              {pendingConfirm === "sessions" ? (
                <div className="flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1">
                  <span className="text-[11px] text-[#991B1B]">确认注销全部会话？</span>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={async () => {
                      setBusyAction(true);
                      try {
                        const res = await adminApi.revokeUserSessions(selectedUser.user_id);
                        await onMutated();
                        setPendingConfirm(null);
                        pushToast({
                          message: `已注销 ${res.revoked_sessions} 个活跃会话`,
                          tone: "success",
                        });
                      } catch (err) {
                        pushToast({
                          message: formatFriendlyError(err, "操作失败"),
                          tone: "warn",
                        });
                      } finally {
                        setBusyAction(false);
                      }
                    }}
                    className="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white disabled:opacity-40"
                  >
                    确认注销
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingConfirm(null)}
                    className="rounded px-1.5 py-0.5 text-[11px] text-[#4B5563] hover:bg-white"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => setPendingConfirm("sessions")}
                  className="rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB]"
                >
                  注销全部会话
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setResetOpen((v) => !v);
                  setResetPasswordVal("");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB]"
              >
                <KeyRound className="h-3 w-3" />
                重置密码
              </button>
            </div>

            {resetOpen && (
              <div className="mt-3 flex items-center gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] p-2.5">
                <input
                  type="password"
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  placeholder="新密码（至少 6 位）"
                  className="min-w-0 flex-1 rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  disabled={busyAction || resetPasswordVal.length < 6}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      const res = await adminApi.resetUserPassword(
                        selectedUser.user_id,
                        resetPasswordVal
                      );
                      setResetOpen(false);
                      setResetPasswordVal("");
                      await onMutated();
                      pushToast({
                        message: `密码已重置并吊销 ${res.revoked_sessions} 个会话`,
                        tone: "success",
                      });
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, "重置失败"),
                        tone: "warn",
                      });
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="rounded bg-[#111827] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  确认
                </button>
              </div>
            )}
          </section>

          <section className="border-t border-[#E5E7EB] pt-4">
            <h3 className="mb-2 font-semibold text-[#111827]">账号状态</h3>
            {selectedUser.is_disabled ? (
              <button
                type="button"
                disabled={busyAction || selectedUser.user_id === currentUserId}
                onClick={async () => {
                  setBusyAction(true);
                  try {
                    await adminApi.patchUser(selectedUser.user_id, {
                      is_disabled: false,
                    });
                    await onMutated();
                    pushToast({ message: "已恢复该账号", tone: "success" });
                  } catch (err) {
                    pushToast({
                      message: formatFriendlyError(err, "操作失败"),
                      tone: "warn",
                    });
                  } finally {
                    setBusyAction(false);
                  }
                }}
                className="rounded-md border border-[#E5E7EB] bg-white px-3 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
              >
                恢复此账号
              </button>
            ) : pendingConfirm === "disable" ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[11px]">
                <span className="font-medium text-[#991B1B]">确认禁用该账号并阻断登录？</span>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      await adminApi.patchUser(selectedUser.user_id, {
                        is_disabled: true,
                      });
                      await onMutated();
                      setPendingConfirm(null);
                      pushToast({ message: "已禁用该账号", tone: "success" });
                    } catch (err) {
                      pushToast({
                        message: formatFriendlyError(err, "操作失败"),
                        tone: "warn",
                      });
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="rounded bg-[#DC2626] px-2.5 py-1 font-medium text-white disabled:opacity-40"
                >
                  确认禁用
                </button>
                <button
                  type="button"
                  onClick={() => setPendingConfirm(null)}
                  className="rounded px-2 py-1 text-[#4B5563] hover:bg-white"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busyAction || selectedUser.user_id === currentUserId}
                onClick={() => setPendingConfirm("disable")}
                className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 font-medium text-[#B91C1C] hover:bg-[#FEE2E2] disabled:opacity-40"
              >
                禁用此账号
              </button>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
