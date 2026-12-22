import { useCallback, useState } from "react";
import { Check, Download, Send } from "lucide-react";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useSettingsForm } from "../../hooks/useSettingsForm";
import { adminApi } from "../../lib/adminApi";
import { IANA_TIMEZONE_OPTIONS } from "../../lib/dateUtils";
import type { AdminSettings, AdminStats, NotificationCategory } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";
import { InlineConfirm } from "../ui/InlineConfirm";
import { formatBytes } from "./adminShared";

interface SiteSettingsDraft {
  publicBaseUrl: string;
  siteName: string;
  siteSubtitle: string;
  announcementBanner: string;
  footerText: string;
  icpNumber: string;
  icpUrl: string;
  defaultTimezone: string;
}

const toSiteDraft = (s: AdminSettings): SiteSettingsDraft => ({
  publicBaseUrl: s.public_base_url || "",
  siteName: s.site_name || "OnCue",
  siteSubtitle: s.site_subtitle ?? "团队协作与日程协调系统",
  announcementBanner: s.announcement_banner || "",
  footerText: s.footer_text || "",
  icpNumber: s.icp_number || "",
  icpUrl: s.icp_url || "",
  defaultTimezone: s.default_timezone || "Asia/Shanghai",
});

const isSiteDirty = (d: SiteSettingsDraft, s: AdminSettings) =>
  d.publicBaseUrl.trim().replace(/\/+$/, "") !== (s.public_base_url || "") ||
  (d.siteName.trim() || "OnCue") !== (s.site_name || "OnCue") ||
  d.siteSubtitle.trim() !== (s.site_subtitle ?? "团队协作与日程协调系统") ||
  d.announcementBanner.trim() !== (s.announcement_banner || "") ||
  d.footerText.trim() !== (s.footer_text || "") ||
  d.icpNumber.trim() !== (s.icp_number || "") ||
  d.icpUrl.trim().replace(/\/+$/, "") !== (s.icp_url || "") ||
  d.defaultTimezone !== (s.default_timezone || "Asia/Shanghai");

interface SiteSettingsTabProps {
  stats: AdminStats;
  settings: AdminSettings;
  storageBackend?: "sqlite" | "postgresql" | "mysql";
  onSettingsSaved: (nextSettings: AdminSettings) => Promise<void> | void;
  onBroadcastDone: () => Promise<void>;
}

export function SiteSettingsTab({
  stats,
  settings,
  storageBackend = "sqlite",
  onSettingsSaved,
  onBroadcastDone,
}: SiteSettingsTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const { busyKey, run } = useAsyncRunner("操作失败");
  const savingSite = busyKey === "save";
  const sendingNotice = busyKey === "broadcast";
  const downloadingBackup = busyKey === "backup";

  const [notifyOnBanner, setNotifyOnBanner] = useState(false);
  const [noticeTitle, setNoticeTitle] = useState("");
  const [noticeBody, setNoticeBody] = useState("");
  const [noticeCategory, setNoticeCategory] = useState<NotificationCategory>("platform");
  const [confirmBroadcast, setConfirmBroadcast] = useState(false);

  const { draft, setDraft, dirty: siteDirty, resetFrom } = useSettingsForm(
    settings,
    useCallback(toSiteDraft, []),
    useCallback(isSiteDirty, [])
  );

  const browserOrigin =
    typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : "";
  const normalizedBaseUrl = draft.publicBaseUrl.trim().replace(/\/+$/, "");
  const timezoneOptions = IANA_TIMEZONE_OPTIONS.includes(
    draft.defaultTimezone as (typeof IANA_TIMEZONE_OPTIONS)[number]
  )
    ? [...IANA_TIMEZONE_OPTIONS]
    : [draft.defaultTimezone, ...IANA_TIMEZONE_OPTIONS];

  const handleSaveSite = async () => {
    await run(
      async () => {
        const res = await adminApi.patchSettings({
          public_base_url: draft.publicBaseUrl,
          site_name: draft.siteName,
          site_subtitle: draft.siteSubtitle,
          announcement_banner: draft.announcementBanner,
          footer_text: draft.footerText,
          icp_number: draft.icpNumber,
          icp_url: draft.icpUrl,
          default_timezone: draft.defaultTimezone,
          notify_users_on_banner: notifyOnBanner,
        });
        resetFrom(res.settings);
        setNotifyOnBanner(false);
        await onSettingsSaved(res.settings);
        pushToast({ message: "站点设置已保存", tone: "success" });
      },
      { key: "save", errorFallback: "保存失败" }
    );
  };

  const handleBroadcast = async () => {
    const title = noticeTitle.trim();
    if (!title) return;
    await run(
      async () => {
        const res = await adminApi.broadcastNotification({
          title,
          body: noticeBody.trim(),
          category: noticeCategory,
        });
        setNoticeTitle("");
        setNoticeBody("");
        await onBroadcastDone();
        pushToast({ message: `已向 ${res.sent_count} 位成员推送站内通知`, tone: "success" });
      },
      { key: "broadcast", errorFallback: "发送站内通知失败" }
    );
  };

  const handleDownloadBackup = async () => {
    await run(
      async () => {
        const res = await adminApi.downloadBackup();
        await onBroadcastDone();
        pushToast({
          message: `已下载数据库热备份 ${res.filename}（${formatBytes(res.size)}）`,
          tone: "success",
        });
      },
      { key: "backup", errorFallback: "下载备份失败" }
    );
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">站点域名与访问地址</h2>
          <p className="mt-0.5 text-[#6B7280]">
            配置对外访问域名后，邮箱验证链接、团队成员邀请链接（/?invite=...）以及日历订阅（.ics）地址将统一使用该公开地址。
          </p>
        </div>

        <div className="rounded-lg border border-[#E5E7EB] p-4">
          <label className="block text-[#374151]">
            站点公开域名 / 访问地址
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={draft.publicBaseUrl}
                onChange={(e) => setDraft((p) => ({ ...p, publicBaseUrl: e.target.value }))}
                placeholder="https://oncue.example.com（留空则跟随浏览器当前访问地址）"
                className="font-mono-num min-w-[240px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
              {browserOrigin && (
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, publicBaseUrl: browserOrigin }))}
                  className="shrink-0 rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#374151] hover:bg-[#F9FAFB]"
                >
                  填入当前访问地址
                </button>
              )}
            </div>
          </label>

          {normalizedBaseUrl && browserOrigin && normalizedBaseUrl !== browserOrigin && (
            <div className="mt-3 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E]">
              当前浏览器访问地址为 <code className="font-mono-num">{browserOrigin}</code>，与所设公开域名不一致；反代上线后系统链接将按所设公开域名生成。
            </div>
          )}
          {normalizedBaseUrl && browserOrigin && normalizedBaseUrl === browserOrigin && (
            <div className="mt-3 rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] text-[#047857]">
              公开访问域名与当前浏览器访问地址一致。
            </div>
          )}
          <p className="mt-2.5 text-[11px] text-[#6B7280]">
            当用户经由 HTTPS 或反向代理（<code className="font-mono-num">X-Forwarded-Proto: https</code>）访问时，系统会自动为会话 Cookie 启用 <code className="font-mono-num">Secure</code> 安全标记。
          </p>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">站点品牌、公告与默认区域</h2>
          <p className="mt-0.5 text-[#6B7280]">
            自定义工作台名称、登录页文案、顶部常驻公告与新注册成员默认时区；保存后通过实时事件通道同步至所有在线端。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
          <label className="text-[#374151]">
            站点名称
            <input
              type="text"
              maxLength={40}
              value={draft.siteName}
              onChange={(e) => setDraft((p) => ({ ...p, siteName: e.target.value }))}
              placeholder="OnCue"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            新用户默认时区
            <CueSelect
              ariaLabel="新用户默认时区"
              size="sm"
              value={draft.defaultTimezone}
              onValueChange={(v) => setDraft((p) => ({ ...p, defaultTimezone: v }))}
              options={timezoneOptions.map((tz) => ({ value: tz, label: tz }))}
              className="mt-1 w-full"
            />
          </label>
          <label className="text-[#374151] sm:col-span-2">
            登录页副标题
            <input
              type="text"
              maxLength={80}
              value={draft.siteSubtitle}
              onChange={(e) => setDraft((p) => ({ ...p, siteSubtitle: e.target.value }))}
              placeholder="团队协作与日程协调系统"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <div className="sm:col-span-2">
            <label className="block text-[#374151]">
              全站公告横幅（留空不显示）
              <input
                type="text"
                maxLength={240}
                value={draft.announcementBanner}
                onChange={(e) => setDraft((p) => ({ ...p, announcementBanner: e.target.value }))}
                placeholder="例如：本周五 22:00 进行例行维护升级"
                className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#4B5563]">
              <input
                type="checkbox"
                checked={notifyOnBanner}
                onChange={(e) => setNotifyOnBanner(e.target.checked)}
                className="accent-[#111827]"
              />
              <span>变更公告内容时，同时向成员通知中心推送一条消息</span>
            </label>
          </div>
          <label className="text-[#374151] sm:col-span-2">
            登录页页脚文案（选填）
            <input
              type="text"
              maxLength={160}
              value={draft.footerText}
              onChange={(e) => setDraft((p) => ({ ...p, footerText: e.target.value }))}
              placeholder="例如：内部协作排期系统 · 仅供团队成员使用"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            网站备案号（选填）
            <input
              type="text"
              maxLength={64}
              value={draft.icpNumber}
              onChange={(e) => setDraft((p) => ({ ...p, icpNumber: e.target.value }))}
              placeholder="例如：京ICP备2026000001号"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            备案跳转链接（选填）
            <input
              type="url"
              maxLength={200}
              value={draft.icpUrl}
              onChange={(e) => setDraft((p) => ({ ...p, icpUrl: e.target.value }))}
              placeholder="https://beian.miit.gov.cn/"
              className="font-mono-num mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
        </div>

        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={!siteDirty || savingSite}
            onClick={() => void handleSaveSite()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            {savingSite ? "保存中…" : "保存站点设置"}
          </button>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">发送平台站内通知</h2>
          <p className="mt-0.5 text-[#6B7280]">
            独立向全站成员通知中心（顶栏铃铛）推送版本更新、运维窗口或重要提醒，支持已读追踪。
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-lg border border-[#E5E7EB] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
            <label className="text-[#374151]">
              通知标题
              <input
                type="text"
                maxLength={80}
                value={noticeTitle}
                onChange={(e) => setNoticeTitle(e.target.value)}
                placeholder="例如：系统版本更新说明"
                className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="text-[#374151]">
              通知分类
              <CueSelect
                ariaLabel="平台通知分类"
                size="sm"
                value={noticeCategory}
                onValueChange={(v) => setNoticeCategory(v as NotificationCategory)}
                options={[
                  { value: "platform", label: "平台通知" },
                  { value: "security", label: "安全提醒" },
                ]}
                className="mt-1 w-full"
              />
            </label>
          </div>
          <label className="text-[#374151]">
            详细内容（选填）
            <textarea
              rows={3}
              maxLength={1000}
              value={noticeBody}
              onChange={(e) => setNoticeBody(e.target.value)}
              placeholder="补充详细说明、时间窗口或操作指引…"
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <InlineConfirm
              confirming={confirmBroadcast}
              onConfirmingChange={setConfirmBroadcast}
              onConfirm={handleBroadcast}
              disabled={!noticeTitle.trim() || sendingNotice}
              busy={sendingNotice}
              promptText="确认向全体活跃用户推送此通知？"
              promptClassName="text-[11px] text-[#78350F]"
              cancelLabel="取消"
              cancelClassName="rounded-md px-2.5 py-1.5 text-xs text-[#4B5563] hover:bg-[#F3F4F6]"
              confirmLabel={sendingNotice ? "发送中…" : "确认推送"}
              confirmIcon={<Send className="h-3.5 w-3.5" />}
              confirmClassName="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
              confirmWrapperClassName="contents"
              triggerLabel={sendingNotice ? "发送中…" : "推送站内通知"}
              triggerIcon={<Send className="h-3.5 w-3.5" />}
              triggerClassName="inline-flex items-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-3.5 py-1.5 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
            />
          </div>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#E5E7EB] p-4">
          <div>
            <div className="font-medium text-[#111827]">
              {storageBackend === "sqlite" ? "数据库在线热备份" : "外部数据库备份指引"}
            </div>
            {storageBackend === "sqlite" ? (
              <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                通过 SQLite Online Backup API 在服务不停机的情况下导出一致的数据库快照（当前体积{" "}
                <span className="font-mono-num text-[#111827]">{formatBytes(stats.db_size_bytes)}</span>
                ）。建议定期下载归档。
              </p>
            ) : (
              <div className="mt-1 space-y-1.5 text-[11px] leading-relaxed text-[#6B7280]">
                <p>
                  当前运行于{" "}
                  <span className="font-medium text-[#111827]">
                    {storageBackend === "postgresql" ? "PostgreSQL" : "MySQL"}
                  </span>
                  （当前占用 <span className="font-mono-num text-[#111827]">{formatBytes(stats.db_size_bytes)}</span>
                  ），请使用数据库原生快照工具进行一致备份：
                </p>
                <code className="block rounded bg-[#F3F4F6] px-2.5 py-1.5 font-mono-num text-[11px] text-[#111827]">
                  {storageBackend === "postgresql"
                    ? 'pg_dump "$ONCUE_DATABASE_URL" > oncue-backup.sql'
                    : "mysqldump --single-transaction -h <host> -u <user> -p <db> > oncue-backup.sql"}
                </code>
              </div>
            )}
          </div>
          {storageBackend === "sqlite" && (
            <button
              type="button"
              disabled={downloadingBackup}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-3.5 py-2 font-medium text-[#111827] hover:bg-[#F9FAFB] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingBackup ? "打包备份中…" : "下载数据库热备份 (.db)"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
