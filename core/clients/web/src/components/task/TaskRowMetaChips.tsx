import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { FileCheck2, Link2 } from "lucide-react";
import { formatIntlList, useT } from "../../i18n";
import type { TaskAction, TaskCard } from "../../lib/types";

interface TaskRowMetaChipsProps {
  task: TaskCard;
  isWaiting: boolean;
  upstreamTasks: TaskCard[];
  doneDeps: number;
  pendingNames: string[];
  getUserLabel: (uid: string) => string;
  pendingAction: TaskAction | null;
  onRunAction: (action: TaskAction, payload?: Record<string, unknown>) => Promise<boolean | void>;
}

export function TaskRowMetaChips({
  task,
  isWaiting,
  upstreamTasks,
  doneDeps,
  pendingNames,
  getUserLabel,
  pendingAction,
  onRunAction,
}: TaskRowMetaChipsProps) {
  const { t } = useT();
  const [slotPopoverId, setSlotPopoverId] = useState<string | null>(null);
  const [slotValue, setSlotValue] = useState("");
  const [saveAsFact, setSaveAsFact] = useState(true);

  if (
    !task.deliverable &&
    !isWaiting &&
    task.linked_facts.length === 0 &&
    task.missing_slots.length === 0 &&
    !task.upstream_cancelled
  ) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {task.deliverable && (
        <span className="inline-flex max-w-[220px] items-center gap-1 truncate rounded-md bg-[#F4F7FA] px-2 py-0.5 text-[11px] text-[#475569]">
          <FileCheck2 className="h-3 w-3 shrink-0 text-[#64748B]" />
          <span className="truncate">
            {t("workspace.task.deliverablePrefix", { text: task.deliverable })}
          </span>
        </span>
      )}
      {task.upstream_cancelled && (
        <span className="rounded bg-[#FFF1F2] px-2 py-0.5 text-[11px] font-medium text-[#BE123C]">
          {t("workspace.task.upstreamCancelled")}
        </span>
      )}

      {isWaiting && task.depends_on.length > 0 && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[11px] text-[#64748B] hover:text-[#0F172A]"
            >
              {t("workspace.task.waitingOn", {
                names: pendingNames.length > 0 ? formatIntlList(pendingNames) : t("common.role.prerequisite"),
                done: doneDeps,
                total: task.depends_on.length,
              })}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              sideOffset={6}
              className="z-50 w-64 rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg"
            >
              <div className="mb-1.5 font-semibold text-[#0F172A]">
                {t("workspace.task.upstreamProgress")}
              </div>
              <div className="flex flex-col gap-1.5">
                {upstreamTasks.map((u) => (
                  <div key={u.task_id} className="flex items-center justify-between gap-2">
                    <span className="truncate text-[#475569]">{u.title}</span>
                    <span className="shrink-0 text-[11px] text-[#64748B]">
                      {u.state === "DONE" ? t("common.state.DONE") : getUserLabel(u.assignee_id)}
                    </span>
                  </div>
                ))}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      {task.linked_facts.map((f) => (
        <Popover.Root key={f.fact_id}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md bg-[#F4F7FA] px-2 py-0.5 text-[11px] text-[#475569] transition-colors hover:bg-[#ECFEFF] hover:text-[#0E7490]"
            >
              <Link2 className="h-3 w-3 text-[#94A3B8]" />
              <span>{f.label}</span>
              {f.recently_updated && (
                <span className="font-semibold text-[#157347]">
                  {t("workspace.task.factUpdated")}
                </span>
              )}
              {f.semantic_change_pending && (
                <span className="font-semibold text-[#B45309]">
                  {t("workspace.task.factSemanticPending")}
                </span>
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              sideOffset={6}
              className="z-50 w-72 rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs shadow-lg"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#0F172A]">{f.label}</span>
                <span className="font-mono-num rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] text-[#64748B]">
                  v{f.version}
                </span>
              </div>
              <div className="font-mono-num mt-1.5 rounded-md bg-[#F4F7FA] px-2.5 py-1.5 text-[11px] font-medium text-[#0F172A]">
                {f.value}
              </div>
              <p className="mt-1.5 text-[11px] text-[#64748B]">{f.definition}</p>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ))}

      {task.missing_slots.map((slot) => (
        <Popover.Root
          key={slot.slot_id}
          open={slotPopoverId === slot.slot_id}
          onOpenChange={(open) => {
            setSlotPopoverId(open ? slot.slot_id : null);
            setSlotValue("");
          }}
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-2 py-0.5 text-[11px] text-[#475569] transition-colors hover:border-[#0E7490] hover:bg-[#ECFEFF] hover:text-[#155E75]"
            >
              <span>{t("workspace.task.addSlot", { label: slot.label })}</span>
              {slot.requested && (
                <span className="text-[10px] text-[#0E7490]">
                  {t("workspace.task.slotRequested")}
                </span>
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              sideOffset={6}
              className="z-50 w-72 rounded-xl border border-[#E2E8F0] bg-white p-3.5 text-xs shadow-lg"
            >
              <div className="mb-2 font-semibold text-[#0F172A]">
                {t("workspace.task.slotDialogTitle", { label: slot.label })}
              </div>
              <input
                type="text"
                value={slotValue}
                onChange={(e) => setSlotValue(e.target.value)}
                placeholder={t("workspace.task.slotPlaceholder", { label: slot.label })}
                className="w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs outline-none focus:border-[#0E7490]"
              />
              {!task.scope_id.startsWith("personal/") && (
                <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-[#475569]">
                  <input
                    type="checkbox"
                    checked={saveAsFact}
                    onChange={(e) => setSaveAsFact(e.target.checked)}
                    className="accent-[#0E7490]"
                  />
                  {t("workspace.task.saveAsFact")}
                </label>
              )}
              <div className="mt-3 flex justify-end gap-2">
                {!task.scope_id.startsWith("personal/") && (
                  <button
                    type="button"
                    disabled={pendingAction !== null}
                    onClick={async () => {
                      await onRunAction("request_slot_fill", { slot_id: slot.slot_id });
                      setSlotPopoverId(null);
                    }}
                    className="rounded-md border border-[#E2E8F0] px-2.5 py-1 text-[11px] text-[#475569] hover:bg-[#F4F7FA] disabled:opacity-50"
                  >
                    {t("workspace.task.requestSlot")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!slotValue.trim() || pendingAction !== null}
                  onClick={async () => {
                    await onRunAction("fill_slot", {
                      slot_id: slot.slot_id,
                      value: slotValue.trim(),
                      save_as_fact: !task.scope_id.startsWith("personal/") && saveAsFact,
                    });
                    setSlotPopoverId(null);
                  }}
                  className="rounded-md bg-[#0F172A] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  {t("common.action.save")}
                </button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ))}
    </div>
  );
}
