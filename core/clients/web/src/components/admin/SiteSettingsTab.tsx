import { useCallback, useState } from "react";
import { Check, Download, Send } from "lucide-react";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useSettingsForm } from "../../hooks/useSettingsForm";
import { LOCALE_ENDONYMS, SUPPORTED_LOCALES, useT } from "../../i18n";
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
  defaultLocale: string;
}

const toSiteDraft = (s: AdminSettings): SiteSettingsDraft => ({
  publicBaseUrl: s.public_base_url || "",
  siteName: s.site_name || "OnCue",
  siteSubtitle: s.site_subtitle ?? "",
  announcementBanner: s.announcement_banner || "",
  footerText: s.footer_text || "",
  icpNumber: s.icp_number || "",
  icpUrl: s.icp_url || "",
  defaultTimezone: s.default_timezone || "UTC",
  defaultLocale: s.default_locale || "en",
});

const isSiteDirty = (d: SiteSettingsDraft, s: AdminSettings) =>
  d.publicBaseUrl.trim().replace(/\/+$/, "") !== (s.public_base_url || "") ||
  (d.siteName.trim() || "OnCue") !== (s.site_name || "OnCue") ||
  d.siteSubtitle.trim() !== (s.site_subtitle ?? "") ||
  d.announcementBanner.trim() !== (s.announcement_banner || "") ||
  d.footerText.trim() !== (s.footer_text || "") ||
  d.icpNumber.trim() !== (s.icp_number || "") ||
  d.icpUrl.trim().replace(/\/+$/, "") !== (s.icp_url || "") ||
  d.defaultTimezone !== (s.default_timezone || "UTC") ||
  d.defaultLocale !== (s.default_locale || "en");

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
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const { busyKey, run } = useAsyncRunner(t("admin.err.actionFailed"));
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
          default_locale: draft.defaultLocale,
          notify_users_on_banner: notifyOnBanner,
        });
        resetFrom(res.settings);
        setNotifyOnBanner(false);
        await onSettingsSaved(res.settings);
        pushToast({ message: t("admin.site.siteSaved"), tone: "success" });
      },
      { key: "save", errorFallback: t("admin.err.saveFailed") }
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
        pushToast({
          message: tPlural("admin.site.broadcastSent", res.sent_count),
          tone: "success",
        });
      },
      { key: "broadcast", errorFallback: t("admin.site.broadcastFailed") }
    );
  };

  const handleDownloadBackup = async () => {
    await run(
      async () => {
        const res = await adminApi.downloadBackup();
        await onBroadcastDone();
        pushToast({
          message: t("admin.site.backupDownloaded", {
            filename: res.filename,
            size: formatBytes(res.size),
          }),
          tone: "success",
        });
      },
      { key: "backup", errorFallback: t("admin.err.backupFailed") }
    );
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">{t("admin.site.domainHeading")}</h2>
          <p className="mt-0.5 text-[#6B7280]">{t("admin.site.domainDesc")}</p>
        </div>

        <div className="rounded-lg border border-[#E5E7EB] p-4">
          <label className="block text-[#374151]">
            {t("admin.site.publicUrlLabel")}
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={draft.publicBaseUrl}
                onChange={(e) => setDraft((p) => ({ ...p, publicBaseUrl: e.target.value }))}
                placeholder={t("admin.site.publicUrlPlaceholder")}
                className="font-mono-num min-w-[240px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
              {browserOrigin && (
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, publicBaseUrl: browserOrigin }))}
                  className="shrink-0 rounded-md border border-[#D1D5DB] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#374151] hover:bg-[#F9FAFB]"
                >
                  {t("admin.site.useCurrentOrigin")}
                </button>
              )}
            </div>
          </label>

          {normalizedBaseUrl && browserOrigin && normalizedBaseUrl !== browserOrigin && (
            <div className="mt-3 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E]">
              {t("admin.site.originMismatch", { origin: browserOrigin })}
            </div>
          )}
          {normalizedBaseUrl && browserOrigin && normalizedBaseUrl === browserOrigin && (
            <div className="mt-3 rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-[11px] text-[#047857]">
              {t("admin.site.originMatch")}
            </div>
          )}
          <p className="mt-2.5 text-[11px] text-[#6B7280]">{t("admin.site.httpsCookieNote")}</p>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">{t("admin.site.brandHeading")}</h2>
          <p className="mt-0.5 text-[#6B7280]">{t("admin.site.brandDesc")}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#E5E7EB] p-4 sm:grid-cols-2">
          <label className="text-[#374151]">
            {t("admin.site.siteName")}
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
            {t("admin.site.defaultTimezone")}
            <CueSelect
              ariaLabel={t("admin.site.defaultTimezone")}
              size="sm"
              value={draft.defaultTimezone}
              onValueChange={(v) => setDraft((p) => ({ ...p, defaultTimezone: v }))}
              options={timezoneOptions.map((tz) => ({ value: tz, label: tz }))}
              className="mt-1 w-full"
            />
          </label>
          <label className="text-[#374151]">
            {t("admin.site.defaultLocale")}
            <CueSelect
              ariaLabel={t("admin.site.defaultLocale")}
              size="sm"
              value={draft.defaultLocale}
              onValueChange={(v) => setDraft((p) => ({ ...p, defaultLocale: v }))}
              options={SUPPORTED_LOCALES.map((loc) => ({
                value: loc,
                label: LOCALE_ENDONYMS[loc],
              }))}
              className="mt-1 w-full"
            />
          </label>
          <label className="text-[#374151]">
            {t("admin.site.subtitle")}
            <input
              type="text"
              maxLength={80}
              value={draft.siteSubtitle}
              onChange={(e) => setDraft((p) => ({ ...p, siteSubtitle: e.target.value }))}
              placeholder={t("auth.defaultSubtitle")}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <div className="sm:col-span-2">
            <label className="block text-[#374151]">
              {t("admin.site.banner")}
              <input
                type="text"
                maxLength={240}
                value={draft.announcementBanner}
                onChange={(e) => setDraft((p) => ({ ...p, announcementBanner: e.target.value }))}
                placeholder={t("admin.site.bannerPlaceholder")}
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
              <span>{t("admin.site.notifyOnBanner")}</span>
            </label>
          </div>
          <label className="text-[#374151] sm:col-span-2">
            {t("admin.site.footerText")}
            <input
              type="text"
              maxLength={160}
              value={draft.footerText}
              onChange={(e) => setDraft((p) => ({ ...p, footerText: e.target.value }))}
              placeholder={t("admin.site.footerPlaceholder")}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            {t("admin.site.icpNumber")}
            <input
              type="text"
              maxLength={64}
              value={draft.icpNumber}
              onChange={(e) => setDraft((p) => ({ ...p, icpNumber: e.target.value }))}
              placeholder={t("admin.site.icpPlaceholder")}
              className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
            />
          </label>
          <label className="text-[#374151]">
            {t("admin.site.icpUrl")}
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
            {savingSite ? t("common.action.saving") : t("admin.site.saveSite")}
          </button>
        </div>
      </section>

      <section className="border-t border-[#E5E7EB] pt-6">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[#111827]">
            {t("admin.site.broadcastHeading")}
          </h2>
          <p className="mt-0.5 text-[#6B7280]">{t("admin.site.broadcastDesc")}</p>
        </div>
        <div className="flex flex-col gap-3 rounded-lg border border-[#E5E7EB] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
            <label className="text-[#374151]">
              {t("admin.site.noticeTitle")}
              <input
                type="text"
                maxLength={80}
                value={noticeTitle}
                onChange={(e) => setNoticeTitle(e.target.value)}
                placeholder={t("admin.site.noticeTitlePlaceholder")}
                className="mt-1 w-full rounded-md border border-[#D1D5DB] px-3 py-1.5"
              />
            </label>
            <label className="text-[#374151]">
              {t("admin.site.noticeCategory")}
              <CueSelect
                ariaLabel={t("admin.site.noticeCategory")}
                size="sm"
                value={noticeCategory}
                onValueChange={(v) => setNoticeCategory(v as NotificationCategory)}
                options={[
                  { value: "platform", label: t("admin.site.catPlatform") },
                  { value: "security", label: t("admin.site.catSecurity") },
                ]}
                className="mt-1 w-full"
              />
            </label>
          </div>
          <label className="text-[#374151]">
            {t("admin.site.noticeBody")}
            <textarea
              rows={3}
              maxLength={1000}
              value={noticeBody}
              onChange={(e) => setNoticeBody(e.target.value)}
              placeholder={t("admin.site.noticeBodyPlaceholder")}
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
              promptText={t("admin.site.broadcastPrompt")}
              promptClassName="text-[11px] text-[#78350F]"
              cancelLabel={t("common.action.cancel")}
              cancelClassName="rounded-md px-2.5 py-1.5 text-xs text-[#4B5563] hover:bg-[#F3F4F6]"
              confirmLabel={
                sendingNotice ? t("admin.mail.testSending") : t("admin.site.broadcastConfirm")
              }
              confirmIcon={<Send className="h-3.5 w-3.5" />}
              confirmClassName="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-3.5 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
              confirmWrapperClassName="contents"
              triggerLabel={
                sendingNotice ? t("admin.mail.testSending") : t("admin.site.broadcastTrigger")
              }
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
              {storageBackend === "sqlite"
                ? t("admin.site.backupHeadingSqlite")
                : t("admin.site.backupHeadingExternal")}
            </div>
            {storageBackend === "sqlite" ? (
              <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
                {t("admin.site.backupDescSqlite", { size: formatBytes(stats.db_size_bytes) })}
              </p>
            ) : (
              <div className="mt-1 space-y-1.5 text-[11px] leading-relaxed text-[#6B7280]">
                <p>
                  {t("admin.site.backupDescExternal", {
                    engine: storageBackend === "postgresql" ? "PostgreSQL" : "MySQL",
                    size: formatBytes(stats.db_size_bytes),
                  })}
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
              {downloadingBackup
                ? t("admin.site.backupDownloading")
                : t("admin.site.backupDownload")}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
