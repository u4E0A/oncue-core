import { useState } from "react";
import { motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { Check, FileCheck2, Link2, Lock, PanelRightOpen, Unlock } from "lucide-react";
import { formatTimeRange, STATE_META } from "../lib/dateUtils";
import { useGestureCoach } from "../lib/gestureCoach";
import { SPRING_SNAPPY } from "../lib/motion";
import type { Scope, ScopeMember, TaskAction, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { GestureCoachPopover } from "./GestureCoach";

interface TaskCardRowProps {
  task: TaskCard;
  scope: Scope | undefined;
  allTasksById: Record<string, TaskCard>;
  membersMap: Record<string, ScopeMember>;
  currentUserId: string;
  showAssignee: boolean;
  onAction: (task: TaskCard, action: TaskAction, payload?: Record<string, unknown>) => Promise<void>;
}

export function TaskCardRow({
  task,
  scope,
  allTasksById,
  membersMap,
  currentUserId,
  showAssignee,
  onAction,
}: TaskCardRowProps) {
  const { openInspector, focusedTaskId } = useUIStore();
  const [slotPopoverId, setSlotPopoverId] = useState<string | null>(null);
  const [slotValue, setSlotValue] = useState("");
  const [saveAsFact, setSaveAsFact] = useState(true);
  const [lockPulse, setLockPulse] = useState(0);
  const lockCoach = useGestureCoach("task_lock_guard", { autoShow: false });

  const meta = STATE_META[task.state] || STATE_META.READY;
  const accent = scope?.accent_color || "#4F46E5";
  const isWaiting = task.state === "WAITING";
  const isFocused = focusedTaskId === task.task_id;
  const canToggleLock =
    task.assignee_id === currentUserId || task.scope_id.startsWith("personal/");

  const upstreamTasks = task.depends_on.map((id) => allTasksById[id]).filter(Boolean);
  const doneDeps = upstreamTasks.filter((u) => u.state === "DONE").length;
  const pendingNames = upstreamTasks
    .filter((u) => u.state !== "DONE")
    .map((u) => membersMap[u.assignee_id]?.display_name || "待确认");

  const getUserLabel = (uid: string) => {
    if (uid === "UNASSIGNED") return "待指定";
    return membersMap[uid]?.display_name || (uid === currentUserId ? "我" : uid);
  };

  let timingHint: { text: string; cls: string } | null = null;
  if (task.due_at && task.time_mode === "EXACT" && task.state !== "DONE" && task.state !== "CANCELLED_NOTICE") {
    const diffMs = new Date(task.due_at).getTime() - Date.now();
    if (diffMs < 0) {
      timingHint = { text: "已逾期", cls: "bg-[#FFFBEB] text-[#B45309]" };
    } else if (diffMs <= 2 * 60 * 60 * 1000) {
      timingHint = { text: "即将到期", cls: "bg-[#EEF2FF] text-[#4F46E5]" };
    }
  }

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginBottom: 0 }}
      transition={SPRING_SNAPPY}
      className="flex flex-col items-stretch gap-1.5 sm:flex-row sm:gap-4"
    >
      {/* Left Time + State Column */}
      <div className="flex shrink-0 items-center justify-between pt-1 sm:w-[108px] sm:flex-col sm:items-end sm:justify-start sm:gap-0.5 sm:pt-2.5">
        <button
          type="button"
          onClick={() => openInspector(task.task_id)}
          className="font-mono-num text-xs font-medium text-[#52525B] hover:text-[#4F46E5]"
        >
          {formatTimeRange(task.due_at, task.duration_minutes, task.time_mode)}
        </button>
        <span className={`text-[11px] font-medium ${meta.textClass}`}>
          {meta.label}
          {isWaiting && task.depends_on.length > 0 ? ` ${doneDeps}/${task.depends_on.length}` : ""}
        </span>
      </div>

      {/* Main 4-Element Micro Card */}
      <article
        className={`flex min-w-0 flex-1 overflow-hidden rounded-xl border transition-all ${
          isFocused
            ? "border-[#4F46E5] ring-2 ring-[#4F46E5]/15"
            : "border-[#EAEAEF] hover:border-[#D4D4D8] hover:shadow-[0_2px_10px_rgba(24,24,27,0.05)]"
        } ${isWaiting ? "bg-[#FAFAFB] opacity-75" : "bg-white"}`}
      >
        <div className="w-1 shrink-0" style={{ backgroundColor: accent }} />
        <div className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div
              role="button"
              tabIndex={0}
              onClick={() => openInspector(task.task_id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") openInspector(task.task_id);
              }}
              className="min-w-0 flex-1 cursor-pointer"
            >
              <div className="mb-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#71717A]">
                <span className="font-semibold" style={{ color: accent }}>
                  {scope?.effective_tier === "PERSONAL" ? "私事" : scope?.name || task.scope_id}
                </span>
                {(showAssignee ||
                  (task.assignee_id !== currentUserId &&
                    membersMap[task.assignee_id]?.status === "SHADOW")) && (
                  <>
                    <span>·</span>
                    <strong className="text-[#18181B]">{getUserLabel(task.assignee_id)}</strong>
                    {membersMap[task.assignee_id]?.status === "SHADOW" && (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                        未关联账号
                      </span>
                    )}
                  </>
                )}
                {task.pending_handoff_to && (
                  <span className="rounded bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] text-[#4F46E5]">
                    转派待 {getUserLabel(task.pending_handoff_to)} 确认
                  </span>
                )}
                {canToggleLock ? (
                  <motion.button
                    type="button"
                    key={lockPulse}
                    animate={lockPulse > 0 ? { scale: [1, 1.18, 1] } : undefined}
                    transition={{ duration: 0.15 }}
                    title={task.rigidity === "HARD_LOCK" ? "已锁定时间（点击解锁）" : "锁定时间"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setLockPulse((n) => n + 1);
                      lockCoach.recordSuccess();
                      void onAction(task, "toggle_rigidity");
                    }}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                      task.rigidity === "HARD_LOCK"
                        ? "bg-[#F4F4F5] font-medium text-[#18181B]"
                        : "text-[#A1A1AA] hover:bg-[#F7F7F8] hover:text-[#18181B]"
                    }`}
                  >
                    {task.rigidity === "HARD_LOCK" ? (
                      <Lock className="h-3 w-3" />
                    ) : (
                      <Unlock className="h-3 w-3" />
                    )}
                  </motion.button>
                ) : (
                  task.state !== "DONE" &&
                  task.state !== "CANCELLED_NOTICE" && (
                    <button
                      type="button"
                      aria-label="成员锁定说明"
                      onClick={(e) => {
                        e.stopPropagation();
                        lockCoach.recordFailure();
                      }}
                      className="inline-flex items-center rounded px-1 py-0.5 text-[11px] text-[#D4D4D8] transition-colors hover:text-[#A1A1AA]"
                    >
                      {task.rigidity === "HARD_LOCK" ? (
                        <Lock className="h-3 w-3" />
                      ) : (
                        <Unlock className="h-3 w-3" />
                      )}
                    </button>
                  )
                )}
              </div>
              {lockCoach.open && (
                <div onClick={(e) => e.stopPropagation()} className="relative z-40 mt-1">
                  <GestureCoachPopover coach={lockCoach} />
                </div>
              )}
              <h3 className="m-0 text-sm font-semibold text-[#18181B] hover:text-[#4F46E5]">
                {task.title}
              </h3>
            </div>

            {/* Single Primary Action per Card */}
            <div className="flex shrink-0 items-center gap-1.5">
              {timingHint && (
                <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${timingHint.cls}`}>
                  {timingHint.text}
                </span>
              )}
              {task.state === "PENDING_CONFIRM" && (
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  type="button"
                  onClick={() => void onAction(task, "accept")}
                  className="rounded-lg bg-[#18181B] px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                >
                  接受
                </motion.button>
              )}
              {task.state === "READY" && (
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  type="button"
                  onClick={() => void onAction(task, "complete")}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#F7F7F8] px-2.5 py-1.5 text-xs font-medium text-[#18181B] transition-colors hover:bg-[#ECFDF5] hover:text-[#047857]"
                >
                  <Check className="h-3.5 w-3.5" />
                  完成
                </motion.button>
              )}
              {task.state === "CANCELLED_NOTICE" && (
                <button
                  type="button"
                  onClick={() => void onAction(task, "ack_cancel")}
                  className="rounded-lg bg-[#B45309] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#92400E]"
                >
                  确认知晓
                </button>
              )}
              <button
                type="button"
                aria-label="展开右侧详情抽屉"
                onClick={() => openInspector(task.task_id)}
                className="rounded-md p-1.5 text-[#A1A1AA] hover:bg-[#F7F7F8] hover:text-[#18181B]"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {task.checklist.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-[#52525B]">
              {task.checklist.map((item, idx) => (
                <li key={idx} className="flex items-center gap-1.5">
                  <span className="h-1 w-1 rounded-full bg-[#D4D4D8]" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}

          {/* Element 3: Deliverable, Upstream Progress, Linked Facts, Ghost Slots */}
          {(task.deliverable || isWaiting || task.linked_facts.length > 0 || task.missing_slots.length > 0 || task.upstream_cancelled) && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {task.deliverable && (
                <span className="inline-flex max-w-[220px] items-center gap-1 truncate rounded-md bg-[#F7F7F8] px-2 py-0.5 text-[11px] text-[#52525B]">
                  <FileCheck2 className="h-3 w-3 shrink-0 text-[#71717A]" />
                  <span className="truncate">交付：{task.deliverable}</span>
                </span>
              )}
              {task.upstream_cancelled && (
                <span className="rounded bg-[#FEF2F2] px-2 py-0.5 text-[11px] font-medium text-[#B91C1C]">
                  前置已取消
                </span>
              )}

              {isWaiting && task.depends_on.length > 0 && (
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      className="rounded bg-[#F4F4F5] px-2 py-0.5 text-[11px] text-[#71717A] hover:text-[#18181B]"
                    >
                      等待 {pendingNames.join("、") || "前置"} ({doneDeps}/{task.depends_on.length})
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-64 rounded-xl border border-[#EAEAEF] bg-white p-3 text-xs shadow-lg"
                    >
                      <div className="mb-1.5 font-semibold text-[#18181B]">前置任务进度</div>
                      <div className="flex flex-col gap-1.5">
                        {upstreamTasks.map((u) => (
                          <div key={u.task_id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-[#52525B]">{u.title}</span>
                            <span className="shrink-0 text-[11px] text-[#71717A]">
                              {u.state === "DONE" ? "已完成" : getUserLabel(u.assignee_id)}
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
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#F7F7F8] px-2 py-0.5 text-[11px] text-[#52525B] transition-colors hover:bg-[#EEF2FF] hover:text-[#4338CA]"
                    >
                      <Link2 className="h-3 w-3 text-[#A1A1AA]" />
                      <span>{f.label}</span>
                      {f.recently_updated && (
                        <span className="font-semibold text-[#047857]">· 已更新</span>
                      )}
                      {f.semantic_change_pending && (
                        <span className="font-semibold text-[#B45309]">· 说明已变更</span>
                      )}
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-72 rounded-xl border border-[#EAEAEF] bg-white p-3 text-xs shadow-lg"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#18181B]">{f.label}</span>
                        <span className="font-mono-num rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] text-[#71717A]">
                          v{f.version}
                        </span>
                      </div>
                      <div className="font-mono-num mt-1.5 rounded-md bg-[#F7F7F8] px-2.5 py-1.5 text-[11px] font-medium text-[#18181B]">
                        {f.value}
                      </div>
                      <p className="mt-1.5 text-[11px] text-[#71717A]">{f.definition}</p>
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
                      className="inline-flex items-center gap-1 rounded-md border border-dashed border-[#D4D4D8] bg-[#FAFAFA] px-2 py-0.5 text-[11px] text-[#52525B] transition-colors hover:border-[#4F46E5] hover:bg-[#EEF2FF] hover:text-[#4338CA]"
                    >
                      <span>+ 补{slot.label}</span>
                      {slot.requested && (
                        <span className="text-[10px] text-[#4F46E5]">· 已请求</span>
                      )}
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      sideOffset={6}
                      className="z-50 w-72 rounded-xl border border-[#EAEAEF] bg-white p-3.5 text-xs shadow-lg"
                    >
                      <div className="mb-2 font-semibold text-[#18181B]">
                        补充信息：{slot.label}
                      </div>
                      <input
                        type="text"
                        value={slotValue}
                        onChange={(e) => setSlotValue(e.target.value)}
                        placeholder={`填入${slot.label}…`}
                        className="w-full rounded-lg border border-[#EAEAEF] px-2.5 py-1.5 text-xs outline-none focus:border-[#4F46E5]"
                      />
                      {!task.scope_id.startsWith("personal/") && (
                        <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-[#52525B]">
                          <input
                            type="checkbox"
                            checked={saveAsFact}
                            onChange={(e) => setSaveAsFact(e.target.checked)}
                            className="accent-[#4F46E5]"
                          />
                          同时沉淀到项目资料
                        </label>
                      )}
                      <div className="mt-3 flex justify-end gap-2">
                        {!task.scope_id.startsWith("personal/") && (
                          <button
                            type="button"
                            onClick={async () => {
                              await onAction(task, "request_slot_fill", { slot_id: slot.slot_id });
                              setSlotPopoverId(null);
                            }}
                            className="rounded-md border border-[#EAEAEF] px-2.5 py-1 text-[11px] text-[#52525B] hover:bg-[#F7F7F8]"
                          >
                            请求发起人补充
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!slotValue.trim()}
                          onClick={async () => {
                            await onAction(task, "fill_slot", {
                              slot_id: slot.slot_id,
                              value: slotValue.trim(),
                              save_as_fact: !task.scope_id.startsWith("personal/") && saveAsFact,
                            });
                            setSlotPopoverId(null);
                          }}
                          className="rounded-md bg-[#18181B] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                        >
                          填入卡片
                        </button>
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              ))}
            </div>
          )}
        </div>
      </article>
    </motion.div>
  );
}
