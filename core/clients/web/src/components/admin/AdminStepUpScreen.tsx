import type { FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import type { User } from "../../lib/types";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";

interface AdminStepUpScreenProps {
  user: User | null;
  userLoading: boolean;
  stepUpChecking: boolean;
  adminEnabled: boolean;
  stepUpPassword: string;
  setStepUpPassword: (v: string) => void;
  stepUpError: string | null;
  stepUpSubmitting: boolean;
  onStepUp: (e: FormEvent) => Promise<void>;
  onBackWorkspace: () => void;
  onGoLogin: () => void;
}

export function AdminStepUpScreen({
  user,
  userLoading,
  stepUpChecking,
  adminEnabled,
  stepUpPassword,
  setStepUpPassword,
  stepUpError,
  stepUpSubmitting,
  onStepUp,
  onBackWorkspace,
  onGoLogin,
}: AdminStepUpScreenProps) {
  if (userLoading || stepUpChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] text-xs text-[#6B7280]">
        加载中…
      </div>
    );
  }

  if (!adminEnabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">
          管理后台未启用（ONCUE_ADMIN_ENABLED=false）
        </p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">请先登录管理员账号</p>
        <button
          type="button"
          onClick={onGoLogin}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          前往登录
        </button>
      </div>
    );
  }

  if (!user.is_instance_admin) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-4 text-xs text-[#4B5563]">
        <p className="text-sm font-medium text-[#111827]">当前账号无实例管理权限</p>
        <button
          type="button"
          onClick={onBackWorkspace}
          className="rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white"
        >
          返回工作台
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] px-4">
      <div className="w-full max-w-[360px] rounded-xl border border-[#E5E7EB] bg-white p-6 shadow-xs">
        <div className="mb-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#6B7280]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#111827]" />
              <span>OnCue Admin</span>
            </div>
            <LanguageSwitcher variant="compact" />
          </div>
          <h1 className="mt-2 text-base font-semibold tracking-tight text-[#111827]">
            确认管理员身份
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-[#6B7280]">
            请输入 @{user.username} 的登录密码以继续访问管理后台。
          </p>
        </div>

        <form onSubmit={(e) => void onStepUp(e)} className="flex flex-col gap-3 text-xs">
          <label className="text-[#374151]">
            登录密码
            <input
              required
              autoFocus
              type="password"
              value={stepUpPassword}
              onChange={(e) => setStepUpPassword(e.target.value)}
              placeholder="输入密码"
              className="mt-1.5 w-full rounded-md border border-[#D1D5DB] px-3 py-2 text-sm text-[#111827] outline-none focus:border-[#111827]"
            />
          </label>
          {stepUpError && (
            <div role="alert" className="rounded-md bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
              {stepUpError}
            </div>
          )}
          <button
            type="submit"
            disabled={stepUpSubmitting || !stepUpPassword}
            className="mt-1 rounded-md bg-[#111827] py-2 text-xs font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
          >
            {stepUpSubmitting ? "验证中…" : "继续"}
          </button>
        </form>

        <button
          type="button"
          onClick={onBackWorkspace}
          className="mt-4 inline-flex items-center gap-1 text-xs text-[#6B7280] hover:text-[#111827]"
        >
          <ArrowLeft className="h-3 w-3" />
          返回工作台
        </button>
      </div>
    </div>
  );
}
