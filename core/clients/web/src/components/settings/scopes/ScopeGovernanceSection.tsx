import { useState } from "react";
import { Shield } from "lucide-react";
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
          <span>成员权限设置</span>
        </div>
        {!canManageGovernance && (
          <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[10px] text-[#64748B]">
            仅所有者 / 负责人可调整
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#475569]">协作结构模式</span>
        <CueSegmented<ScopeGovernanceMode>
          ariaLabel="团队协作结构模式"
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
                    ? "已切换为「上下级权责」默认策略"
                    : "已切换为「平级协作」默认策略",
                tone: "success",
              });
              onChanged();
            } catch (err) {
              pushToast({ message: formatFriendlyError(err, "更新权限模式失败"), tone: "warn" });
            } finally {
              setSavingGov(false);
            }
          }}
          options={[
            { value: "FLAT", label: "平级协作" },
            { value: "HIERARCHICAL", label: "上下级权责" },
          ]}
        />
      </div>

      <div className="mt-3 flex flex-col gap-2 border-t border-[#E2E8F0] pt-2.5">
        {(
          [
            {
              key: "allow_subordinate_direct_decline" as const,
              label: "允许成员直接拒绝上级指派的任务",
              hint: "关闭后，成员不可直接拒绝，可通过「协商」说明原因或替代方案",
              checked: governance.allow_subordinate_direct_decline,
            },
            {
              key: "allow_member_assign_others" as const,
              label: "允许普通成员将任务委派或转派给他人",
              hint: "关闭后，普通成员仅可处理自己的任务，跨人指派需由管理员或所有者发起",
              checked: governance.allow_member_assign_others,
            },
            {
              key: "allow_subordinate_cancel_superior_task" as const,
              label: "允许成员直接取消上级发起的任务",
              hint: "关闭后，仅任务发起人或管理员可取消，负责人可通过协商建议取消",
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
                  pushToast({ message: "权限细项开关已更新", tone: "success" });
                  onChanged();
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, "更新权限失败"),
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
