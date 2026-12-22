import type { Dispatch, SetStateAction } from "react";
import { GitBranch, HelpCircle, X } from "lucide-react";
import { formatShortDateTime, STATE_META } from "../../lib/dateUtils";
import type { RadarSnapshot, ScopeMember, TaskAction, TaskCard } from "../../lib/types";
import { CueSelect, type CueSelectOption } from "../ui/CueSelect";

interface InspectorDependenciesSectionProps {
  task: TaskCard;
  isPersonal: boolean;
  currentUserId: string;
  members: ScopeMember[];
  memberOptions: CueSelectOption[];
  scopeTasksById: Record<string, TaskCard>;
  busyAction: string | null;
  slotDrafts: Record<string, string>;
  setSlotDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  slotSaveAsFact: Record<string, boolean>;
  setSlotSaveAsFact: Dispatch<SetStateAction<Record<string, boolean>>>;
  handoffTarget: string;
  setHandoffTarget: (uid: string) => void;
  handoffRadar: RadarSnapshot | null;
  dependsOn: string[];
  setDependsOn: Dispatch<SetStateAction<string[]>>;
  availableDepCandidates: Array<{ value: string; label: string }>;
  onRunTaskAction: (
    action: TaskAction,
    payload?: Record<string, unknown>,
    key?: string
  ) => Promise<boolean>;
  onNavigateToDependency: (depId: string) => void;
  onAckFact: (taskId: string, factId: string) => Promise<boolean | void> | void;
}

export function InspectorDependenciesSection({
  task,
  isPersonal,
  currentUserId,
  members,
  memberOptions,
  scopeTasksById,
  busyAction,
  slotDrafts,
  setSlotDrafts,
  slotSaveAsFact,
  setSlotSaveAsFact,
  handoffTarget,
  setHandoffTarget,
  handoffRadar,
  dependsOn,
  setDependsOn,
  availableDepCandidates,
  onRunTaskAction,
  onNavigateToDependency,
  onAckFact,
}: InspectorDependenciesSectionProps) {
  const selectedHandoffMember = members.find((m) => m.user_id === handoffTarget);

  return (
    <>
      {task.missing_slots.length > 0 &&
        task.state !== "DONE" &&
        task.state !== "CANCELLED_NOTICE" && (
          <div className="flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-[#475569]">
              <HelpCircle className="h-3.5 w-3.5 text-[#D97706]" />
              <span>待补充信息（{task.missing_slots.length}）</span>
            </div>
            {task.missing_slots.map((ms) => {
              const draft = slotDrafts[ms.slot_id] ?? "";
              const asFact = Boolean(slotSaveAsFact[ms.slot_id]);
              return (
                <div
                  key={ms.slot_id}
                  className="flex flex-col gap-1.5 rounded-lg border border-[#F1F5F9] bg-[#F8FAFC] p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#0F172A]">{ms.label}</span>
                    {ms.requested && (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                        已请求补充
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) =>
                        setSlotDrafts((p) => ({ ...p, [ms.slot_id]: e.target.value }))
                      }
                      placeholder={`填入「${ms.label}」…`}
                      className="cue-field min-w-0 flex-1 rounded-md px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busyAction !== null || !draft.trim()}
                      onClick={async () => {
                        const ok = await onRunTaskAction(
                          "fill_slot",
                          {
                            slot_id: ms.slot_id,
                            value: draft.trim(),
                            save_as_fact: !isPersonal && asFact,
                          },
                          `slot:${ms.slot_id}`
                        );
                        if (ok) {
                          setSlotDrafts((p) => ({ ...p, [ms.slot_id]: "" }));
                        }
                      }}
                      className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                    >
                      提交
                    </button>
                  </div>
                  {!isPersonal && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                      <label className="flex cursor-pointer items-center gap-1">
                        <input
                          type="checkbox"
                          checked={asFact}
                          onChange={(e) =>
                            setSlotSaveAsFact((p) => ({
                              ...p,
                              [ms.slot_id]: e.target.checked,
                            }))
                          }
                        />
                        <span>同时保存到项目资料</span>
                      </label>
                      {task.creator_id !== currentUserId && !ms.requested && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void onRunTaskAction(
                              "request_slot_fill",
                              { slot_id: ms.slot_id },
                              `reqslot:${ms.slot_id}`
                            )
                          }
                          className="font-medium text-[#0E7490] hover:underline disabled:opacity-45"
                        >
                          请求发起人补充
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

      {!isPersonal &&
        !task.contract_bridge_id &&
        members.length > 0 &&
        task.state !== "DONE" &&
        task.state !== "CANCELLED_NOTICE" &&
        task.permissions?.can_assign_others !== false && (
          <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
            <span className="font-medium text-[#475569]">负责人与转派</span>
            <CueSelect
              ariaLabel="负责人与转派"
              value={handoffTarget}
              onValueChange={setHandoffTarget}
              options={memberOptions}
              placeholder="选择成员…"
            />
            {handoffTarget && handoffTarget !== task.assignee_id && (
              <div className="rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 p-2.5 text-xs">
                <div className="text-[#164E63]">
                  {handoffRadar
                    ? `${selectedHandoffMember?.display_name || "对方"}当前进行中 ${handoffRadar.active_task_count} 项${
                        handoffRadar.suggested_slots[0]
                          ? ` · 最近空档 ${formatShortDateTime(handoffRadar.suggested_slots[0].start_at)}`
                          : ""
                      }`
                    : `准备转派给「${selectedHandoffMember?.display_name || "对方"}」`}
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setHandoffTarget(task.assignee_id)}
                    className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void onRunTaskAction("handoff", { to_user_id: handoffTarget })
                    }
                    className="rounded-lg bg-[#0E7490] px-3 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                  >
                    确认转派给 {selectedHandoffMember?.display_name || "对方"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

      {(dependsOn.length > 0 ||
        (availableDepCandidates.length > 0 &&
          task.state !== "DONE" &&
          task.state !== "CANCELLED_NOTICE")) && (
        <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-[#475569]">
            <GitBranch className="h-3.5 w-3.5 text-[#0E7490]" />
            <span>前置依赖（{dependsOn.length}）</span>
          </div>
          {dependsOn.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {dependsOn.map((depId) => {
                const depTask = scopeTasksById[depId];
                const depState = depTask ? STATE_META[depTask.state] : null;
                return (
                  <div
                    key={depId}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigateToDependency(depId)}
                      className="font-medium text-[#0F172A] hover:text-[#0E7490] hover:underline"
                    >
                      {depTask?.title || "查看前置任务"}
                    </button>
                    {depState && (
                      <span className={`text-[10px] ${depState.textClass}`}>
                        {depState.label}
                      </span>
                    )}
                    {task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                      <button
                        type="button"
                        aria-label={`移除前置依赖 ${depTask?.title || depId}`}
                        onClick={() =>
                          setDependsOn((prev) => prev.filter((id) => id !== depId))
                        }
                        className="rounded p-0.5 text-[#94A3B8] hover:text-[#DC2626]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {availableDepCandidates.length > 0 &&
            task.state !== "DONE" &&
            task.state !== "CANCELLED_NOTICE" && (
              <CueSelect
                ariaLabel="添加前置依赖"
                size="sm"
                value=""
                placeholder="添加前置依赖…"
                onValueChange={(nextDepId) => {
                  if (!nextDepId || dependsOn.includes(nextDepId)) return;
                  setDependsOn((prev) => [...prev, nextDepId]);
                }}
                options={availableDepCandidates}
              />
            )}
        </div>
      )}

      {task.linked_facts.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-[#E2E8F0] pt-3.5 text-xs">
          <div className="font-medium text-[#475569]">关联项目资料</div>
          {task.linked_facts.map((f) => (
            <div
              key={f.fact_id}
              className="rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#0F172A]">
                  {f.label}{" "}
                  <span className="font-mono-num text-[10px] text-[#94A3B8]">
                    v{f.version}
                  </span>
                </span>
                {f.semantic_change_pending && (
                  <button
                    type="button"
                    onClick={() => void onAckFact(task.task_id, f.fact_id)}
                    className="rounded bg-[#D97706] px-2 py-0.5 text-[10px] font-medium text-white"
                  >
                    确认已核对
                  </button>
                )}
              </div>
              <div className="font-mono-num mt-1 break-all text-[11px] text-[#475569]">
                {f.value}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
