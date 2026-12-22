import type { FormEvent } from "react";

interface AuthForgotFormProps {
  smtpConfigured?: boolean;
  forgotIdent: string;
  setForgotIdent: (v: string) => void;
  forgotResult: string | null;
  error: string | null;
  submitting: boolean;
  onSubmit: (e: FormEvent) => Promise<void>;
  onBackLogin: () => void;
  onGoReset: () => void;
}

export function AuthForgotForm({
  smtpConfigured,
  forgotIdent,
  setForgotIdent,
  forgotResult,
  error,
  submitting,
  onSubmit,
  onBackLogin,
  onGoReset,
}: AuthForgotFormProps) {
  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-3 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-sm font-semibold text-[#0F172A]">找回密码</h2>
        <button
          type="button"
          onClick={onBackLogin}
          className="text-xs text-[#64748B] hover:text-[#0F172A]"
        >
          返回登录
        </button>
      </div>
      {smtpConfigured === false ? (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs leading-relaxed text-[#92400E]">
          当前站点尚未配置邮件发送服务，无法通过邮箱自助找回密码。请联系系统管理员在管理后台为您重设密码。
        </div>
      ) : (
        <>
          <p className="text-[11px] leading-relaxed text-[#64748B]">
            输入账号 ID 或绑定邮箱，系统将发送密码重置链接（1 小时内有效）。
          </p>
          <label className="text-[#475569]">
            <span>用户名或绑定邮箱</span>
            <input
              required
              type="text"
              value={forgotIdent}
              onChange={(e) => setForgotIdent(e.target.value)}
              placeholder="linxi 或 you@company.com"
              className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
            />
          </label>
          {forgotResult && (
            <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-xs text-[#065F46]">
              {forgotResult}
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={submitting || !forgotIdent.trim()}
            className="rounded-lg bg-[#0F172A] py-2.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
          >
            {submitting ? "发送中…" : "发送重置邮件"}
          </button>
          <button
            type="button"
            onClick={onGoReset}
            className="text-center text-[11px] text-[#0E7490] hover:underline"
          >
            已收到重置令牌？去设置新密码
          </button>
        </>
      )}
    </form>
  );
}
