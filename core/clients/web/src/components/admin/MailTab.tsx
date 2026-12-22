import { useState } from "react";
import { adminApi } from "../../lib/adminApi";
import { formatFriendlyError } from "../../lib/api";
import type { AdminSettings } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import type { AdminNav } from "./adminShared";

interface MailTabProps {
  settings: AdminSettings;
  smtpHost: string;
  setSmtpHost: (v: string) => void;
  smtpPort: string;
  setSmtpPort: (v: string) => void;
  smtpUsername: string;
  setSmtpUsername: (v: string) => void;
  smtpPassword: string;
  setSmtpPassword: (v: string) => void;
  clearSmtpPassword: boolean;
  setClearSmtpPassword: (v: boolean) => void;
  smtpFrom: string;
  setSmtpFrom: (v: string) => void;
  smtpUseTls: boolean;
  setSmtpUseTls: (v: boolean) => void;
  mailDirty: boolean;
  savingMail: boolean;
  onSaveMail: () => Promise<void>;
  onNavigate: (nav: AdminNav) => void;
}

export function MailTab({
  settings,
  smtpHost,
  setSmtpHost,
  smtpPort,
  setSmtpPort,
  smtpUsername,
  setSmtpUsername,
  smtpPassword,
  setSmtpPassword,
  clearSmtpPassword,
  setClearSmtpPassword,
  smtpFrom,
  setSmtpFrom,
  smtpUseTls,
  setSmtpUseTls,
  mailDirty,
  savingMail,
  onSaveMail,
  onNavigate,
}: MailTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const [testEmailTo, setTestEmailTo] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">SMTP 发信配置</h2>
            <p className="mt-0.5 text-[#6B7280]">用于发送注册邮箱验证链接等系统事务邮件。</p>
          </div>
          {settings.has_smtp_password && !clearSmtpPassword && (
            <span className="text-[11px] text-[#047857]">已加密存储密码</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
          <label className="text-[#374151]">
            SMTP 主机
            <input
              type="text"
              value={smtpHost}
              onChange={(e) => setSmtpHost(e.target.value)}
              placeholder="smtp.example.com"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            端口
            <input
              type="number"
              value={smtpPort}
              onChange={(e) => setSmtpPort(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            发件人地址 (From)
            <input
              type="email"
              value={smtpFrom}
              onChange={(e) => setSmtpFrom(e.target.value)}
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
              value={smtpUsername}
              onChange={(e) => setSmtpUsername(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            密码 / 授权码
            <input
              type="password"
              value={smtpPassword}
              onChange={(e) => {
                setSmtpPassword(e.target.value);
                setClearSmtpPassword(false);
              }}
              placeholder={settings.has_smtp_password ? "留空保持原密码" : "输入密码"}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="flex items-center gap-2 text-[#374151] sm:col-span-2">
            <input
              type="checkbox"
              checked={smtpUseTls}
              onChange={(e) => setSmtpUseTls(e.target.checked)}
            />
            {smtpPort.trim() === "465"
              ? "端口 465 自动使用隐式 SSL/TLS 加密"
              : "启用 STARTTLS 传输加密"}
          </label>
        </div>

        <div className="mt-3 flex items-center justify-end gap-3">
          {settings.has_smtp_password && !clearSmtpPassword && (
            <button
              type="button"
              onClick={() => {
                setClearSmtpPassword(true);
                setSmtpPassword("");
              }}
              className="text-[#6B7280] hover:text-[#B91C1C]"
            >
              清除已保存密码
            </button>
          )}
          <button
            type="button"
            disabled={!mailDirty || savingMail}
            onClick={() => void onSaveMail()}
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
              (!settings.smtp_configured && (!smtpHost.trim() || !smtpFrom.trim()))
            }
            onClick={async () => {
              setTestingSmtp(true);
              try {
                const res = await adminApi.testSmtp(testEmailTo.trim(), {
                  smtp_host: smtpHost.trim(),
                  smtp_port: Number(smtpPort) || 587,
                  smtp_username: smtpUsername.trim(),
                  smtp_password: smtpPassword || undefined,
                  clear_smtp_password: clearSmtpPassword,
                  smtp_from: smtpFrom.trim(),
                  smtp_use_tls: smtpUseTls,
                });
                pushToast({
                  message: `已投递至 ${res.sent_to} (${res.latency_ms} ms)`,
                  tone: "success",
                });
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, "发送测试失败"),
                  tone: "warn",
                });
              } finally {
                setTestingSmtp(false);
              }
            }}
            className="rounded-md border border-[#D1D5DB] bg-white px-3.5 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
          >
            {testingSmtp ? "发送中…" : "发送测试邮件"}
          </button>
        </div>
      </section>
    </div>
  );
}
