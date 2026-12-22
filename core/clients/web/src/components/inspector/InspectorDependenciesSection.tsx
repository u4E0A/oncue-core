import type { Dispatch, SetStateAction } from "react";
import { GitBranch, HelpCircle, X } from "lucide-react";
import { useT } from "../../i18n";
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
  const { t, tPlural } = useT();
  const selectedHandoffMember = members.find((m) => m.user_id === handoffTarget);
  const selectedName = selectedHandoffMember?.display_name || t("common.role.collaborator");

  return (
    <>
      {task.missing_slots.length > 0 &&
        task.state !== "DONE" &&
        task.state !== "CANCELLED_NOTICE" && (
          <div className="flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-[#475569]">
              <HelpCircle className="h-3.5 w-3.5 text-[#D97706]" />
              <span>{t("inspector.deps.missingHeading", { count: task.missing_slots.length })}</span>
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
                        {t("inspector.deps.requested")}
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
                      placeholder={t("inspector.deps.slotPlaceholder", { label: ms.label })}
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
                      {t("common.action.submit")}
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
                        <span>{t("inspector.deps.saveAsFact")}</span>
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
                          {t("inspector.deps.requestSlot")}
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
            <span className="font-medium text-[#475569]">
              {t("inspector.deps.assigneeHandoff")}
            </span>
            <CueSelect
              ariaLabel={t("inspector.deps.assigneeHandoff")}
              value={handoffTarget}
              onValueChange={setHandoffTarget}
              options={memberOptions}
              placeholder={t("inspector.deps.selectMember")}
            />
            {handoffTarget && handoffTarget !== task.assignee_id && (
              <div className="rounded-xl border border-[#A5F3FC] bg-[#ECFEFF]/75 p-2.5 text-xs">
                <div className="text-[#164E63]">
                  {handoffRadar
                    ? `${tPlural("inspector.deps.radarStatus", handoffRadar.active_task_count, {
                        name: selectedName,
                      })}${
                        handoffRadar.suggested_slots[0]
                          ? t("inspector.deps.radarNextFree", {
                              time: formatShortDateTime(handoffRadar.suggested_slots[0].start_at),
                            })
                          : ""
                      }`
                    : t("inspector.deps.handoffReady", { name: selectedName })}
                </div>
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setHandoffTarget(task.assignee_id)}
                    className="rounded-md px-2.5 py-1 text-[#475569] hover:bg-white"
                  >
                    {t("common.action.cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void onRunTaskAction("handoff", { to_user_id: handoffTarget })
                    }
                    className="rounded-lg bg-[#0E7490] px-3 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                  >
                    {t("inspector.deps.handoffConfirm", { name: selectedName })}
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
            <span>{t("inspector.deps.heading", { count: dependsOn.length })}</span>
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
                      {depTask?.title || t("inspector.deps.openFallback")}
                    </button>
                    {depState && (
                      <span className={`text-[10px] ${depState.textClass}`}>
                        {depState.label}
                      </span>
                    )}
                    {task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                      <button
                        type="button"
                        aria-label={t("inspector.deps.removeAria", {
                          title: depTask?.title || depId,
                        })}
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
                ariaLabel={t("inspector.deps.addPlaceholder")}
                size="sm"
                value=""
                placeholder={t("inspector.deps.addPlaceholder")}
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
          <div className="font-medium text-[#475569]">{t("inspector.deps.linkedFacts")}</div>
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
                    {t("inspector.deps.ackFact")}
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
