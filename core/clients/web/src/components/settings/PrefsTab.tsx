import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { api, formatFriendlyError } from "../../lib/api";
import { getAllIanaTimezones, getBrowserTimezone } from "../../lib/dateUtils";
import {
  type DesktopPermissionState,
  getDesktopNotificationEnabled,
  getDesktopNotificationPermission,
  isDesktopNotificationSupported,
  requestDesktopNotificationPermission,
  setDesktopNotificationEnabled,
  showDesktopNotification,
} from "../../lib/desktopNotifications";
import { type ThemePreference } from "../../lib/theme";
import type { DirectAddPolicy, SearchVisibility, User } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSegmented } from "../ui/CueSegmented";
import { CueSelect } from "../ui/CueSelect";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";
import { useT } from "../../i18n";

interface PrefsTabProps {
  user: User;
  open: boolean;
  onChanged: () => void;
}

function minsToTime(m: number | null): string {
  if (m === null) return "";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function timeToMins(t: string): number | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

export function PrefsTab({ user, open, onChanged }: PrefsTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const themePref = useUIStore((s) => s.themePref);
  const setThemePref = useUIStore((s) => s.setThemePref);

  const [preset, setPreset] = useState(user.preferences.work_preset);
  const [workStart, setWorkStart] = useState(minsToTime(user.preferences.work_start_min));
  const [workEnd, setWorkEnd] = useState(minsToTime(user.preferences.work_end_min));
  const [timezone, setTimezone] = useState(user.preferences.timezone);
  const [quietStart, setQuietStart] = useState(minsToTime(user.preferences.quiet_start_min));
  const [quietEnd, setQuietEnd] = useState(minsToTime(user.preferences.quiet_end_min));
  const [cooldown, setCooldown] = useState(user.preferences.cooldown_minutes);
  const [dueSoonMinutes, setDueSoonMinutes] = useState(user.preferences.due_soon_minutes ?? 120);
  const [searchVisibility, setSearchVisibility] = useState<SearchVisibility>(
    user.preferences.search_visibility ?? "exact_username"
  );
  const [directAddPolicy, setDirectAddPolicy] = useState<DirectAddPolicy>(
    user.preferences.direct_add_policy ?? "confirm_always"
  );
  const [desktopEnabled, setDesktopEnabled] = useState(() => getDesktopNotificationEnabled());
  const [desktopPerm, setDesktopPerm] = useState<DesktopPermissionState>(() =>
    getDesktopNotificationPermission()
  );

  useEffect(() => {
    if (!open) return;
    setPreset(user.preferences.work_preset);
    setWorkStart(minsToTime(user.preferences.work_start_min));
    setWorkEnd(minsToTime(user.preferences.work_end_min));
    setTimezone(user.preferences.timezone);
    setQuietStart(minsToTime(user.preferences.quiet_start_min));
    setQuietEnd(minsToTime(user.preferences.quiet_end_min));
    setCooldown(user.preferences.cooldown_minutes);
    setDueSoonMinutes(user.preferences.due_soon_minutes ?? 120);
    setSearchVisibility(user.preferences.search_visibility ?? "exact_username");
    setDirectAddPolicy(user.preferences.direct_add_policy ?? "confirm_always");
    setDesktopEnabled(getDesktopNotificationEnabled());
    setDesktopPerm(getDesktopNotificationPermission());
  }, [open, user.preferences]);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[#475569]">
          {t("settings.prefs.workPreset")}
          <CueSelect
            ariaLabel={t("settings.prefs.workPreset")}
            className="mt-1 w-full"
            value={preset}
            onValueChange={(v) => {
              setPreset(v);
              if (v === "STANDARD_9_18") {
                setWorkStart("09:00");
                setWorkEnd("18:00");
              } else if (v === "DEV_10_20") {
                setWorkStart("10:00");
                setWorkEnd("20:00");
              }
            }}
            options={[
              { value: "STANDARD_9_18", label: t("settings.prefs.preset9to18") },
              { value: "DEV_10_20", label: t("settings.prefs.preset10to20") },
              { value: "CUSTOM", label: t("settings.prefs.presetCustom") },
            ]}
          />
        </label>
        <label className="text-[#475569]">
          {t("settings.prefs.timezone")}
          <CueSelect
            ariaLabel={t("settings.prefs.timezone")}
            className="mt-1 w-full"
            value={timezone}
            onValueChange={setTimezone}
            options={getAllIanaTimezones(timezone).map((tz) => ({ value: tz, label: tz }))}
          />
        </label>
        {(() => {
          const browserTz = getBrowserTimezone();
          if (!browserTz || browserTz === timezone) return null;
          return (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/75 px-3 py-2 text-[11px] text-[#155E75] sm:col-span-2">
              <span>{t("settings.prefs.tzMismatch", { tz: browserTz })}</span>
              <button
                type="button"
                onClick={() => setTimezone(browserTz)}
                className="rounded bg-white px-2.5 py-0.5 font-medium text-[#0E7490] shadow-2xs hover:bg-[#F8FAFC]"
              >
                {t("settings.prefs.syncTz")}
              </button>
            </div>
          );
        })()}
        <label className="text-[#475569]">
          {t("settings.prefs.workStart")}
          <input
            type="time"
            value={workStart}
            onChange={(e) => {
              setPreset("CUSTOM");
              setWorkStart(e.target.value);
            }}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
        <label className="text-[#475569]">
          {t("settings.prefs.workEnd")}
          <input
            type="time"
            value={workEnd}
            onChange={(e) => {
              setPreset("CUSTOM");
              setWorkEnd(e.target.value);
            }}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
        <label className="text-[#475569]">
          {t("settings.prefs.quietStart")}
          <input
            type="time"
            value={quietStart}
            onChange={(e) => setQuietStart(e.target.value)}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
        <label className="text-[#475569]">
          {t("settings.prefs.quietEnd")}
          <input
            type="time"
            value={quietEnd}
            onChange={(e) => setQuietEnd(e.target.value)}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[#475569]">
          {t("settings.prefs.cooldown")}
          <input
            type="number"
            min={0}
            max={1440}
            value={cooldown}
            onChange={(e) => setCooldown(Number(e.target.value) || 0)}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
        <label className="text-[#475569]">
          {t("settings.prefs.dueSoon")}
          <CueSelect
            ariaLabel={t("settings.prefs.dueSoon")}
            className="mt-1 w-full"
            value={String(dueSoonMinutes)}
            onValueChange={(v) => setDueSoonMinutes(Number(v))}
            options={[
              { value: "0", label: t("settings.prefs.dueSoonOff") },
              { value: "15", label: t("settings.prefs.dueSoon15") },
              { value: "30", label: t("settings.prefs.dueSoon30") },
              { value: "60", label: t("settings.prefs.dueSoon60") },
              { value: "120", label: t("settings.prefs.dueSoon120") },
              { value: "240", label: t("settings.prefs.dueSoon240") },
            ]}
          />
        </label>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
        <div className="font-semibold text-[#0F172A]">{t("settings.prefs.privacyHeading")}</div>
        <div className="mt-0.5 text-[11px] text-[#64748B]">{t("settings.prefs.privacyDesc")}</div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-[#475569]">
            {t("settings.prefs.searchVisibility")}
            <CueSelect<SearchVisibility>
              ariaLabel={t("settings.prefs.searchVisibility")}
              className="mt-1 w-full"
              value={searchVisibility}
              onValueChange={setSearchVisibility}
              options={[
                { value: "exact_username", label: t("settings.prefs.visExact") },
                { value: "shared_scope_only", label: t("settings.prefs.visShared") },
                { value: "public", label: t("settings.prefs.visPublic") },
                { value: "hidden", label: t("settings.prefs.visHidden") },
              ]}
            />
          </label>
          <label className="text-[#475569]">
            {t("settings.prefs.directAddPolicy")}
            <CueSelect<DirectAddPolicy>
              ariaLabel={t("settings.prefs.directAddPolicy")}
              className="mt-1 w-full"
              value={directAddPolicy}
              onValueChange={setDirectAddPolicy}
              options={[
                { value: "confirm_always", label: t("settings.prefs.addConfirmAlways") },
                { value: "shared_scope_only", label: t("settings.prefs.addSharedOnly") },
                { value: "anyone", label: t("settings.prefs.addAnyone") },
                { value: "self_join_only", label: t("settings.prefs.addSelfJoinOnly") },
              ]}
            />
          </label>
        </div>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {desktopEnabled && desktopPerm === "granted" ? (
              <Bell className="h-4 w-4 text-[#0E7490]" />
            ) : (
              <BellOff className="h-4 w-4 text-[#64748B]" />
            )}
            <div>
              <div className="font-semibold text-[#0F172A]">{t("settings.prefs.desktopTitle")}</div>
              <div className="mt-0.5 text-[11px] text-[#64748B]">
                {t("settings.prefs.desktopDesc")}
              </div>
            </div>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              desktopPerm === "unsupported"
                ? "bg-[#F1F5F9] text-[#64748B]"
                : desktopPerm === "denied"
                  ? "bg-[#FEF2F2] text-[#DC2626]"
                  : desktopEnabled && desktopPerm === "granted"
                    ? "bg-[#ECFDF5] text-[#047857]"
                    : "bg-[#F1F5F9] text-[#475569]"
            }`}
          >
            {desktopPerm === "unsupported"
              ? t("settings.prefs.desktopUnsupported")
              : desktopPerm === "denied"
                ? t("settings.prefs.desktopDenied")
                : desktopEnabled && desktopPerm === "granted"
                  ? t("settings.prefs.desktopOn")
                  : t("settings.prefs.desktopOff")}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {isDesktopNotificationSupported() && (
            <button
              type="button"
              onClick={async () => {
                if (desktopEnabled && desktopPerm === "granted") {
                  setDesktopNotificationEnabled(false);
                  setDesktopEnabled(false);
                  pushToast({ message: t("settings.prefs.desktopDisabledToast"), tone: "info" });
                  return;
                }
                const perm = await requestDesktopNotificationPermission();
                setDesktopPerm(perm);
                if (perm === "granted") {
                  setDesktopNotificationEnabled(true);
                  setDesktopEnabled(true);
                  pushToast({ message: t("settings.prefs.desktopEnabledToast"), tone: "success" });
                } else if (perm === "denied") {
                  pushToast({
                    message: t("settings.prefs.desktopDeniedToast"),
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490]"
            >
              {desktopEnabled && desktopPerm === "granted"
                ? t("settings.prefs.desktopDisable")
                : t("settings.prefs.desktopEnable")}
            </button>
          )}

          {desktopEnabled && desktopPerm === "granted" && (
            <button
              type="button"
              onClick={() => {
                const sent = showDesktopNotification({
                  title: t("settings.prefs.desktopTestTitle"),
                  body: t("settings.prefs.desktopTestBody"),
                  onlyWhenHidden: false,
                });
                if (sent) {
                  pushToast({ message: t("settings.prefs.desktopTestSent"), tone: "success" });
                } else {
                  pushToast({ message: t("settings.prefs.desktopTestFailed"), tone: "warn" });
                }
              }}
              className="rounded-lg bg-[#0E7490] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#155E75]"
            >
              {t("settings.prefs.desktopTest")}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
        <div>
          <div className="font-semibold text-[#0F172A]">{t("common.theme.label")}</div>
          <div className="mt-0.5 text-[11px] text-[#64748B]">
            {t("settings.prefs.themeDesc")}
          </div>
        </div>
        <CueSegmented<ThemePreference>
          ariaLabel={t("common.theme.label")}
          size="sm"
          value={themePref}
          onValueChange={setThemePref}
          options={[
            { value: "light", label: t("common.theme.light") },
            { value: "dark", label: t("common.theme.dark") },
            { value: "system", label: t("common.theme.system") },
          ]}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
        <div>
          <div className="font-semibold text-[#0F172A]">{t("common.language.label")}</div>
        </div>
        <LanguageSwitcher
          variant="select"
          onLocaleSynced={async (effectiveLocale) => {
            try {
              await api.patchPreferences({ locale: effectiveLocale });
              onChanged();
            } catch {
              // ignore offline sync errors; local preference is saved
            }
          }}
        />
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={async () => {
            try {
              await api.patchPreferences({
                work_preset: preset,
                work_start_min: timeToMins(workStart) ?? 540,
                work_end_min: timeToMins(workEnd) ?? 1080,
                timezone,
                quiet_start_min: timeToMins(quietStart),
                quiet_end_min: timeToMins(quietEnd),
                clear_quiet_hours: !quietStart && !quietEnd,
                cooldown_minutes: cooldown,
                due_soon_minutes: dueSoonMinutes,
                search_visibility: searchVisibility,
                direct_add_policy: directAddPolicy,
              });
              pushToast({ message: t("settings.prefs.saved"), tone: "success" });
              onChanged();
            } catch (err) {
              pushToast({
                message: formatFriendlyError(err, t("settings.prefs.saveFailed")),
                tone: "warn",
              });
            }
          }}
          className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white hover:bg-[#1E293B]"
        >
          {t("settings.prefs.save")}
        </button>
      </div>
    </div>
  );
}
