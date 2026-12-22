import { useCallback, useState } from "react";
import { adminApi } from "../../lib/adminApi";
import type { AdminSettings } from "../../lib/types";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useSettingsForm } from "../../hooks/useSettingsForm";
import { useUIStore } from "../../store/uiStore";
import type { AdminNav } from "./adminShared";

interface MailDraft {
  smtpHost: string;
  smtpPort: string;
  smtpUsername: string;
  smtpPassword: string;
  clearSmtpPassword: boolean;
  smtpFrom: string;
  smtpUseTls: boolean;
}

const toMailDraft = (s: AdminSettings): MailDraft => ({
  smtpHost: s.smtp_host,
  smtpPort: String(s.smtp_port || 587),
  smtpUsername: s.smtp_username,
  smtpPassword: "",
  clearSmtpPassword: false,
  smtpFrom: s.smtp_from,
  smtpUseTls: s.smtp_use_tls,
});

const isMailDirty = (d: MailDraft, s: AdminSettings) =>
  d.smtpHost.trim() !== s.smtp_host ||
  (Number(d.smtpPort) || 587) !== s.smtp_port ||
  d.smtpUsername.trim() !== s.smtp_username ||
  d.smtpFrom.trim() !== s.smtp_from ||
  d.smtpUseTls !== s.smtp_use_tls ||
  d.smtpPassword.trim().length > 0 ||
  d.clearSmtpPassword;

interface MailTabProps {
  settings: AdminSettings;
  onSettingsSaved: (nextSettings: AdminSettings) => Promise<void> | void;
  onNavigate: (nav: AdminNav) => void;
}

export function MailTab({ settings, onSettingsSaved, onNavigate }: MailTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const { busyKey, run } = useAsyncRunner("操作失败");
  const savingMail = busyKey === "save";
  const testingSmtp = busyKey === "test";
  const [testEmailTo, setTestEmailTo] = useState("");

  const { draft, setDraft, dirty: mailDirty, resetFrom } = useSettingsForm(
    settings,
    useCallback(toMailDraft, []),
    useCallback(isMailDirty, [])
  );

  const handleSaveMail = async () => {
    await run(
      async () => {
        const res = await adminApi.patchSettings({
          smtp_host: draft.smtpHost,
          smtp_port: Number(draft.smtpPort) || 587,
          smtp_username: draft.smtpUsername,
          smtp_password: draft.smtpPassword || undefined,
          clear_smtp_password: draft.clearSmtpPassword,
          smtp_from: draft.smtpFrom,
          smtp_use_tls: draft.smtpUseTls,
        });
        resetFrom(res.settings);
        await onSettingsSaved(res.settings);
        pushToast({ message: "邮件服务配置已保存", tone: "success" });
      },
      { key: "save", errorFallback: "保存失败" }
    );
  };

  const handleTestSmtp = async () => {
    await run(
      async () => {
        const res = await adminApi.testSmtp(testEmailTo.trim(), {
          smtp_host: draft.smtpHost.trim(),
          smtp_port: Number(draft.smtpPort) || 587,
          smtp_username: draft.smtpUsername.trim(),
          smtp_password: draft.smtpPassword || undefined,
          clear_smtp_password: draft.clearSmtpPassword,
          smtp_from: draft.smtpFrom.trim(),
          smtp_use_tls: draft.smtpUseTls,
        });
        pushToast({
          message: `已投递至 ${res.sent_to} (${res.latency_ms} ms)`,
          tone: "success",
        });
      },
      { key: "test", errorFallback: "发送测试失败" }
    );
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">SMTP 发信配置</h2>
            <p className="mt-0.5 text-[#6B7280]">用于发送注册邮箱验证链接等系统事务邮件。</p>
          </div>
          {settings.has_smtp_password && !draft.clearSmtpPassword && (
            <span className="text-[11px] text-[#047857]">已加密存储密码</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
          <label className="text-[#374151]">
            SMTP 主机
            <input
              type="text"
              value={draft.smtpHost}
              onChange={(e) => setDraft((p) => ({ ...p, smtpHost: e.target.value }))}
              placeholder="smtp.example.com"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            端口
            <input
              type="number"
              value={draft.smtpPort}
              onChange={(e) => setDraft((p) => ({ ...p, smtpPort: e.target.value }))}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            发件人地址 (From)
            <input
              type="email"
              value={draft.smtpFrom}
              onChange={(e) => setDraft((p) => ({ ...p, smtpFrom: e.target.value }))}
              placeholder="noreply@example.com"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <div className="flex flex-col justify-between rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2 text-[#4B5563]">
            <div className="flex items-center justify-between gap-2">
              <span>验证邮件链接域名</span>
              <button
                type="button"
                onClick={() => onNavigate("site")}
                className="font-medium text-[#0E7490] hover:underline"
              >
                前往站点设置 →
              </button>
            </div>
            <div className="font-mono-num mt-1 truncate text-[11px] text-[#111827]">
              {settings.public_base_url || "未固定（跟随浏览器访问地址）"}
            </div>
          </div>
          <label className="text-[#374151]">
            用户名
            <input
              type="text"
              value={draft.smtpUsername}
              onChange={(e) => setDraft((p) => ({ ...p, smtpUsername: e.target.value }))}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            密码 / 授权码
            <input
              type="password"
              value={draft.smtpPassword}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  smtpPassword: e.target.value,
                  clearSmtpPassword: false,
                }))
              }
              placeholder={settings.has_smtp_password ? "留空保持原密码" : "输入密码"}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="flex items-center gap-2 text-[#374151] sm:col-span-2">
            <input
              type="checkbox"
              checked={draft.smtpUseTls}
              onChange={(e) => setDraft((p) => ({ ...p, smtpUseTls: e.target.checked }))}
            />
            {draft.smtpPort.trim() === "465"
              ? "端口 465 自动使用隐式 SSL/TLS 加密"
              : "启用 STARTTLS 传输加密"}
          </label>
        </div>

        <div className="mt-3 flex items-center justify-end gap-3">
          {settings.has_smtp_password && !draft.clearSmtpPassword && (
            <button
              type="button"
              onClick={() =>
                setDraft((p) => ({ ...p, clearSmtpPassword: true, smtpPassword: "" }))
              }
              className="text-[#6B7280] hover:text-[#B91C1C]"
            >
              清除已保存密码
            </button>
          )}
          <button
            type="button"
            disabled={!mailDirty || savingMail}
            onClick={() => void handleSaveMail()}
            className="rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
          >
            {savingMail ? "保存中…" : "保存配置"}
          </button>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <h2 className="mb-1 text-sm font-semibold text-[#111827]">发信测试</h2>
        <p className="mb-3 text-[#6B7280]">
          支持直接使用当前表单参数测试连通性，确认无误后再保存。
        </p>
        <div className="flex items-center gap-2">
          <input
            type="email"
            value={testEmailTo}
            onChange={(e) => setTestEmailTo(e.target.value)}
            placeholder="收件人邮箱…"
            className="min-w-0 flex-1 max-w-xs rounded-md border border-[#D1D5DB] px-3 py-1.5"
          />
          <button
            type="button"
            disabled={
              testingSmtp ||
              !testEmailTo.trim() ||
              (!settings.smtp_configured && (!draft.smtpHost.trim() || !draft.smtpFrom.trim()))
            }
            onClick={() => void handleTestSmtp()}
            className="rounded-md border border-[#D1D5DB] bg-white px-3.5 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
          >
            {testingSmtp ? "发送中…" : "发送测试邮件"}
          </button>
        </div>
      </section>
    </div>
  );
}
