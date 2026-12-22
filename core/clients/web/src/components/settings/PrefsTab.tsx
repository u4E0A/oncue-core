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
import type { User } from "../../lib/types";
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
    setDesktopEnabled(getDesktopNotificationEnabled());
    setDesktopPerm(getDesktopNotificationPermission());
  }, [open, user.preferences]);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[#475569]">
          默认作息节奏
          <CueSelect
            ariaLabel="默认作息节奏"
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
              { value: "STANDARD_9_18", label: "朝九晚六（09:00–18:00）" },
              { value: "DEV_10_20", label: "弹性研发（10:00–20:00）" },
              { value: "CUSTOM", label: "自定义起止时间" },
            ]}
          />
        </label>
        <label className="text-[#475569]">
          本地时区
          <CueSelect
            ariaLabel="本地时区"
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
              <span>
                检测到浏览器时区为 <code className="font-mono-num font-medium">{browserTz}</code>，与当前账号时区不同
              </span>
              <button
                type="button"
                onClick={() => setTimezone(browserTz)}
                className="rounded bg-white px-2.5 py-0.5 font-medium text-[#0E7490] shadow-2xs hover:bg-[#F8FAFC]"
              >
                同步为浏览器时区
              </button>
            </div>
          );
        })()}
        <label className="text-[#475569]">
          工作开始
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
          工作结束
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
          免打扰开始（选填）
          <input
            type="time"
            value={quietStart}
            onChange={(e) => setQuietStart(e.target.value)}
            className="cue-field font-mono-num mt-1 w-full rounded-lg px-2.5 py-2"
          />
        </label>
        <label className="text-[#475569]">
          免打扰结束（选填）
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
          连环催促冷却窗口（分钟）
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
          开始前提醒时间
          <CueSelect
            ariaLabel="开始前提醒时间"
            className="mt-1 w-full"
            value={String(dueSoonMinutes)}
            onValueChange={(v) => setDueSoonMinutes(Number(v))}
            options={[
              { value: "0", label: "关闭开始前提醒" },
              { value: "15", label: "开始前 15 分钟" },
              { value: "30", label: "开始前 30 分钟" },
              { value: "60", label: "开始前 1 小时" },
              { value: "120", label: "开始前 2 小时" },
              { value: "240", label: "开始前 4 小时" },
            ]}
          />
        </label>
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
              <div className="font-semibold text-[#0F172A]">桌面通知</div>
              <div className="mt-0.5 text-[11px] text-[#64748B]">
                日程开始前或前置任务就绪时，通过浏览器发送桌面通知（遵循免打扰时段）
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
              ? "当前环境不支持"
              : desktopPerm === "denied"
                ? "通知权限已禁用"
                : desktopEnabled && desktopPerm === "granted"
                  ? "已开启"
                  : "未开启"}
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
                  pushToast({ message: "已关闭桌面通知", tone: "info" });
                  return;
                }
                const perm = await requestDesktopNotificationPermission();
                setDesktopPerm(perm);
                if (perm === "granted") {
                  setDesktopNotificationEnabled(true);
                  setDesktopEnabled(true);
                  pushToast({ message: "已开启桌面通知", tone: "success" });
                } else if (perm === "denied") {
                  pushToast({
                    message: "浏览器已拦截通知权限，请在浏览器站点设置中允许",
                    tone: "warn",
                  });
                }
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[11px] font-medium text-[#0F172A] hover:border-[#0E7490]"
            >
              {desktopEnabled && desktopPerm === "granted"
                ? "关闭桌面通知"
                : "开启桌面通知"}
            </button>
          )}

          {desktopEnabled && desktopPerm === "granted" && (
            <button
              type="button"
              onClick={() => {
                const sent = showDesktopNotification({
                  title: "OnCue 日程提醒测试",
                  body: "日程开始前与前置任务就绪时将通过桌面通知提醒你",
                  onlyWhenHidden: false,
                });
                if (sent) {
                  pushToast({ message: "已发送测试通知", tone: "success" });
                } else {
                  pushToast({ message: "桌面通知未能弹出，请检查系统勿扰模式", tone: "warn" });
                }
              }}
              className="rounded-lg bg-[#0E7490] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#155E75]"
            >
              发送测试通知
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
        <div>
          <div className="font-semibold text-[#0F172A]">界面外观</div>
          <div className="mt-0.5 text-[11px] text-[#64748B]">
            支持浅色、深色或跟随系统外观自动切换
          </div>
        </div>
        <CueSegmented<ThemePreference>
          ariaLabel="界面外观"
          size="sm"
          value={themePref}
          onValueChange={setThemePref}
          options={[
            { value: "light", label: "浅色" },
            { value: "dark", label: "深色" },
            { value: "system", label: "跟随系统" },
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
              });
              pushToast({ message: "偏好设置已保存", tone: "success" });
              onChanged();
            } catch (err) {
              pushToast({
                message: formatFriendlyError(err, "保存偏好设置失败"),
                tone: "warn",
              });
            }
          }}
          className="rounded-lg bg-[#0F172A] px-4 py-2 font-medium text-white hover:bg-[#1E293B]"
        >
          保存偏好
        </button>
      </div>
    </div>
  );
}
