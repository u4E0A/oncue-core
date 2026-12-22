import { useState } from "react";
import { Shield } from "lucide-react";
import { useT } from "../../../i18n";
import { api, formatFriendlyError } from "../../../lib/api";
import type { Scope, ScopeGovernanceMode } from "../../../lib/types";
import { useUIStore } from "../../../store/uiStore";
import { CueSegmented } from "../../ui/CueSegmented";
import { CueSwitch } from "../../ui/CueSwitch";

interface ScopeGovernanceSectionProps {
  activeScope: Scope;
  canManageGovernance: boolean;
  onChanged: () => void;
}

export function ScopeGovernanceSection({
  activeScope,
  canManageGovernance,
  onChanged,
}: ScopeGovernanceSectionProps) {
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const [savingGov, setSavingGov] = useState(false);

  const governance = activeScope.governance || {
    mode: "FLAT" as ScopeGovernanceMode,
    allow_subordinate_direct_decline: true,
    allow_member_assign_others: true,
    allow_subordinate_cancel_superior_task: true,
  };

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
          <Shield className="h-4 w-4 text-[#0E7490]" />
          <span>{t("settings.gov.heading")}</span>
        </div>
        {!canManageGovernance && (
          <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[10px] text-[#64748B]">
            {t("settings.gov.readonlyHint")}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#475569]">{t("settings.gov.modeLabel")}</span>
        <CueSegmented<ScopeGovernanceMode>
          ariaLabel={t("settings.gov.modeAria")}
          size="sm"
          disabled={!canManageGovernance || savingGov}
          value={governance.mode}
          onValueChange={async (mode) => {
            setSavingGov(true);
            try {
              await api.updateScope(activeScope.scope_id, { governance_mode: mode });
              pushToast({
                message:
                  mode === "HIERARCHICAL"
                    ? t("settings.gov.switchedHierarchical")
                    : t("settings.gov.switchedFlat"),
                tone: "success",
              });
              onChanged();
            } catch (err) {
              pushToast({
                message: formatFriendlyError(err, t("settings.gov.modeFailed")),
                tone: "warn",
              });
            } finally {
              setSavingGov(false);
            }
          }}
          options={[
            { value: "FLAT", label: t("settings.gov.modeFlat") },
            { value: "HIERARCHICAL", label: t("settings.gov.modeHierarchical") },
          ]}
        />
      </div>

      <div className="mt-3 flex flex-col gap-2 border-t border-[#E2E8F0] pt-2.5">
        {(
          [
            {
              key: "allow_subordinate_direct_decline" as const,
              label: t("settings.gov.declineLabel"),
              hint: t("settings.gov.declineHint"),
              checked: governance.allow_subordinate_direct_decline,
            },
            {
              key: "allow_member_assign_others" as const,
              label: t("settings.gov.assignLabel"),
              hint: t("settings.gov.assignHint"),
              checked: governance.allow_member_assign_others,
            },
            {
              key: "allow_subordinate_cancel_superior_task" as const,
              label: t("settings.gov.cancelLabel"),
              hint: t("settings.gov.cancelHint"),
              checked: governance.allow_subordinate_cancel_superior_task,
            },
          ] as const
        ).map((sw) => (
          <div key={sw.key} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#0F172A]">{sw.label}</div>
              <div className="text-[11px] text-[#64748B]">{sw.hint}</div>
            </div>
            <CueSwitch
              checked={sw.checked}
              ariaLabel={sw.label}
              disabled={!canManageGovernance || savingGov}
              className="mt-0.5"
              onCheckedChange={async (checked) => {
                setSavingGov(true);
                try {
                  await api.updateScope(activeScope.scope_id, { [sw.key]: checked });
                  pushToast({ message: t("settings.gov.switchUpdated"), tone: "success" });
                  onChanged();
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, t("settings.gov.switchFailed")),
                    tone: "warn",
                  });
                } finally {
                  setSavingGov(false);
                }
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
