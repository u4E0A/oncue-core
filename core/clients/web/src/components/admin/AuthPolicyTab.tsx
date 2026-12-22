import { useCallback } from "react";
import { Check } from "lucide-react";
import { useT } from "../../i18n";
import { adminApi } from "../../lib/adminApi";
import type { AdminSettings } from "../../lib/types";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { useSettingsForm } from "../../hooks/useSettingsForm";
import { useUIStore } from "../../store/uiStore";
import { CueSwitch } from "../ui/CueSwitch";
import type { AdminNav } from "./adminShared";

interface AuthPolicyDraft {
  regMode: AdminSettings["registration_mode"];
  emailVerifReq: boolean;
}

const toAuthDraft = (s: AdminSettings): AuthPolicyDraft => ({
  regMode: s.registration_mode,
  emailVerifReq: s.email_verification_required,
});

const isAuthDirty = (d: AuthPolicyDraft, s: AdminSettings) =>
  d.regMode !== s.registration_mode || d.emailVerifReq !== s.email_verification_required;

interface AuthPolicyTabProps {
  settings: AdminSettings;
  onSettingsSaved: (nextSettings: AdminSettings) => Promise<void> | void;
  onNavigate: (nav: AdminNav) => void;
}

export function AuthPolicyTab({ settings, onSettingsSaved, onNavigate }: AuthPolicyTabProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const { busy: savingAuth, run } = useAsyncRunner(t("admin.err.saveFailed"));

  const {
    draft: { regMode, emailVerifReq },
    setDraft,
    dirty: authDirty,
    resetFrom,
  } = useSettingsForm(settings, useCallback(toAuthDraft, []), useCallback(isAuthDirty, []));

  const handleSaveAuth = async () => {
    await run(async () => {
      const res = await adminApi.patchSettings({
        registration_mode: regMode,
        email_verification_required: emailVerifReq,
      });
      resetFrom(res.settings);
      await onSettingsSaved(res.settings);
      pushToast({ message: t("admin.auth.saved"), tone: "success" });
    });
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6 text-xs">
      <section>
        <h2 className="mb-1 text-sm font-semibold text-[#111827]">{t("admin.auth.regHeading")}</h2>
        <p className="mb-3 text-[#6B7280]">{t("admin.auth.regDesc")}</p>
        <div className="divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB]">
          {(
            [
              {
                value: "open",
                title: t("admin.auth.openTitle"),
                desc: t("admin.auth.openDesc"),
              },
              {
                value: "invite_only",
                title: t("admin.auth.inviteTitle"),
                desc: t("admin.auth.inviteDesc"),
              },
              {
                value: "closed",
                title: t("admin.auth.closedTitle"),
                desc: t("admin.auth.closedDesc"),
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
                onChange={() => setDraft((p) => ({ ...p, regMode: opt.value }))}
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
            <div className="font-medium text-[#111827]">{t("admin.auth.emailVerifTitle")}</div>
            <p className="mt-1 text-[11px] leading-relaxed text-[#6B7280]">
              {t("admin.auth.emailVerifDesc")}
            </p>
            {!settings.smtp_configured && (
              <div className="mt-2 flex items-center gap-2 text-[11px] text-[#B45309]">
                <span>{t("admin.auth.emailVerifNeedSmtp")}</span>
                <button
                  type="button"
                  onClick={() => onNavigate("mail")}
                  className="font-medium text-[#0E7490] hover:underline"
                >
                  {t("admin.auth.goMail")}
                </button>
              </div>
            )}
          </div>
          <CueSwitch
            checked={emailVerifReq}
            onCheckedChange={(checked) => setDraft((p) => ({ ...p, emailVerifReq: checked }))}
            disabled={!settings.smtp_configured && !emailVerifReq}
            ariaLabel={t("admin.auth.emailVerifAria")}
            tone="ink"
          />
        </div>
      </section>

      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] pt-4">
        <button
          type="button"
          disabled={!authDirty || savingAuth}
          onClick={() => void handleSaveAuth()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-2 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
        >
          <Check className="h-3.5 w-3.5" />
          {savingAuth ? t("common.action.saving") : t("admin.auth.saveBtn")}
        </button>
      </div>
    </div>
  );
}
