import type { FormEvent } from "react";

interface AuthResetFormProps {
  resetTokenInput: string;
  setResetTokenInput: (v: string) => void;
  resetNewPassword: string;
  setResetNewPassword: (v: string) => void;
  resetConfirmPassword: string;
  setResetConfirmPassword: (v: string) => void;
  error: string | null;
  submitting: boolean;
  onSubmit: (e: FormEvent) => Promise<void>;
  onBackLogin: () => void;
}

export function AuthResetForm({
  resetTokenInput,
  setResetTokenInput,
  resetNewPassword,
  setResetNewPassword,
  resetConfirmPassword,
  setResetConfirmPassword,
  error,
  submitting,
  onSubmit,
  onBackLogin,
}: AuthResetFormProps) {
  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-3 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-sm font-semibold text-[#0F172A]">重设密码</h2>
        <button
          type="button"
          onClick={onBackLogin}
          className="text-xs text-[#64748B] hover:text-[#0F172A]"
        >
          返回登录
        </button>
      </div>
      <label className="text-[#475569]">
        <span>重置令牌</span>
        <input
          required
          type="text"
          value={resetTokenInput}
          onChange={(e) => setResetTokenInput(e.target.value)}
          placeholder="oc_rst_..."
          className="font-mono-num mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs text-[#0F172A] outline-none focus:border-[#0E7490]"
        />
      </label>
      <label className="text-[#475569]">
        <span>新密码</span>
        <input
          required
          type="password"
          value={resetNewPassword}
          onChange={(e) => setResetNewPassword(e.target.value)}
          placeholder="至少 6 位"
          className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
        />
      </label>
      <label className="text-[#475569]">
        <span>确认新密码</span>
        <input
          required
          type="password"
          value={resetConfirmPassword}
          onChange={(e) => setResetConfirmPassword(e.target.value)}
          placeholder="再次输入新密码"
          className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] outline-none focus:border-[#0E7490]"
        />
      </label>
      {error && (
        <div role="alert" className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">
          {error}
        </div>
      )}
      <button
        type="submit"
        disabled={submitting}
        className="rounded-lg bg-[#0F172A] py-2.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50"
      >
        {submitting ? "提交中…" : "确认重设密码"}
      </button>
    </form>
  );
}
