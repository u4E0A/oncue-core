import { Check } from "lucide-react";
import type { AdminSettings } from "../../lib/types";
import type { AdminNav } from "./adminShared";

interface AuthPolicyTabProps {
  settings: AdminSettings;
  regMode: AdminSettings["registration_mode"];
  setRegMode: (m: AdminSettings["registration_mode"]) => void;
  emailVerifReq: boolean;
  setEmailVerifReq: (v: boolean | ((prev: boolean) => boolean)) => void;
  authDirty: boolean;
  savingAuth: boolean;
  onSaveAuth: () => Promise<void>;
  onNavigate: (nav: AdminNav) => void;
}

export function AuthPolicyTab({
  settings,
  regMode,
  setRegMode,
  emailVerifReq,
  setEmailVerifReq,
  authDirty,
  savingAuth,
  onSaveAuth,
  onNavigate,
}: AuthPolicyTabProps) {
  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <h2 className="mb-1 text-sm font-semibold text-[#111827]">注册策略</h2>
        <p className="mb-3 text-[#6B7280]">控制新用户如何创建账号加入本实例。</p>
        <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB]">
          {(
            [
              {
                value: "open",
                title: "开放注册",
                desc: "任何访问登录页的用户均可注册账号。",
              },
              {
                value: "invite_only",
                title: "仅限邀请",
                desc: "访客必须通过团队成员分享的邀请码才能注册。",
              },
              {
                value: "closed",
                title: "关闭注册",
                desc: "停止接收任何新账号注册，仅已有账号可登录。",
              },
            ] as const
          ).map((opt) => (
            <label
              key={opt.value}
              className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-[#F9FAFB]"
            >
              <input
                type="radio"
                name="registration_mode"
                value={opt.value}
                checked={regMode === opt.value}
                onChange={() => setRegMode(opt.value)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-[#111827]">{opt.title}</div>
                <div className="mt-0.5 text-[11px] text-[#6B7280]">{opt.desc}</div>
              </div>
            </label>
          ))}
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="flex items-start justify-between gap-4 rounded-lg border border-[#E5E7EB] p-4">
          <div>
            <div className="font-medium text-[#111827]">新用户注册需验证邮箱</div>
            <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
              开启后，新注册的非管理员用户需点击验证邮件中的链接完成激活后方可登录。
            </p>
            {!settings.smtp_configured && (
              <div className="mt-2 flex items-center gap-2 text-[11px] text-[#B45309]">
                <span>需先配置 SMTP 发信服务后开启</span>
                <button
                  type="button"
                  onClick={() => onNavigate("mail")}
                  className="font-medium text-[#0E7490] hover:underline"
                >
                  前往邮件服务 →
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={emailVerifReq}
            aria-label="开启注册邮箱验证"
            disabled={!settings.smtp_configured && !emailVerifReq}
            onClick={() => setEmailVerifReq((v) => !v)}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              emailVerifReq ? "bg-[#111827]" : "bg-[#D1D5DB]"
            }`}
          >
            <span
              className={`block h-4 w-4 translate-y-0.5 rounded-full bg-white shadow-2xs transition-transform ${
                emailVerifReq ? "translate-x-4.5" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
      </section>

      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] pt-4">
        <button
          type="button"
          disabled={!authDirty || savingAuth}
          onClick={() => void onSaveAuth()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          <Check className="h-3.5 w-3.5" />
          {savingAuth ? "保存中…" : "保存更改"}
        </button>
      </div>
    </div>
  );
}
