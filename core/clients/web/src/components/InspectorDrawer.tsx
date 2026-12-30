import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRightLeft,
  Ban,
  CalendarClock,
  Copy,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { formatIntlList, useT } from "../i18n";
import { api, formatFriendlyError, resolvePublicBaseUrl } from "../lib/api";
import { copyTextWithToast } from "../lib/clipboard";
import { canAcceptTask, STATE_META } from "../lib/dateUtils";
import { formatDiffValue } from "../lib/format";
import { SPRING_DRAWER } from "../lib/motion";
import { formatModShortcut } from "../lib/platform";
import { visualWidth } from "../lib/textWidth";
import type {
  Capabilities,
  Scope,
  ScopeMember,
  TaskAction,
  TaskCard,
} from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { InspectorChecklistSection } from "./inspector/InspectorChecklistSection";
import { InspectorDependenciesSection } from "./inspector/InspectorDependenciesSection";
import { InspectorScheduleSection } from "./inspector/InspectorScheduleSection";
import { InspectorSubForms } from "./inspector/InspectorSubForms";
import { TaskHistory } from "./inspector/TaskHistory";
import { TaskNegotiations, type ResolveNegotiation } from "./inspector/TaskNegotiations";
import { useInspectorForm } from "./inspector/useInspectorForm";
import { CueSelect } from "./ui/CueSelect";

interface InspectorDrawerProps {
  task: TaskCard | null;
  loading?: boolean;
  scope: Scope | undefined;
  members: ScopeMember[];
  scopeTasks?: TaskCard[];
  currentUserId: string;
  capabilities?: Capabilities;
  publicBaseUrl?: string;
  onPatchTask: (
    taskId: string,
    payload: Record<string, unknown>,
    version: number
  ) => Promise<TaskCard | boolean | void> | void;
  onAction: (
    task: TaskCard,
    action: TaskAction,
    payload?: Record<string, unknown>
  ) => Promise<boolean | void> | void;
  onAckFact: (taskId: string, factId: string) => Promise<boolean | void> | void;
  onOpenNegotiate?: (task: TaskCard) => void;
  onResolveNegotiation?: ResolveNegotiation;
}

const DIFF_FIELD_KEYS = new Set([
  "title",
  "checklist",
  "deliverable",
  "due_at",
  "duration_minutes",
  "time_mode",
  "depends_on",
  "rigidity",
]);

export function InspectorDrawer({
  task,
  loading = false,
  scope,
  members,
  scopeTasks = [],
  currentUserId,
  capabilities,
  publicBaseUrl,
  onPatchTask,
  onAction,
  onAckFact,
  onOpenNegotiate,
  onResolveNegotiation,
}: InspectorDrawerProps) {
  const { t } = useT();
  const getDiffFieldLabel = (field: string) =>
    DIFF_FIELD_KEYS.has(field) ? t(`inspector.diff.${field}`) : field;
  const { inspectedTaskId, openInspector, closeInspector, pushToast } = useUIStore(
    useShallow((s) => ({
      inspectedTaskId: s.inspectedTaskId,
      openInspector: s.openInspector,
      closeInspector: s.closeInspector,
      pushToast: s.pushToast,
    }))
  );

  const form = useInspectorForm({
    task,
    loading,
    capabilities,
    onPatchTask: async (id, payload, ver) => await onPatchTask(id, payload, ver ?? 0),
    onAction: async (t, act, payload) => await onAction(t, act, payload),
    openInspector,
    closeInspector,
    pushToast,
  });

  const isOpen = !!inspectedTaskId && (!!task || loading);
  const isPersonal = task ? task.scope_id.startsWith("personal/") : false;
  const isAssignee = task ? task.assignee_id === currentUserId : false;
  const membersRecord = Object.fromEntries(members.map((m) => [m.user_id, m]));
  const scopeTasksById = useMemo(() => {
    const map: Record<string, TaskCard> = {};
    for (const st of scopeTasks) map[st.task_id] = st;
    return map;
  }, [scopeTasks]);
  const canAccept = task ? canAcceptTask(task, currentUserId, membersRecord) : false;
  const meta = (task && STATE_META[task.state]) || STATE_META.READY;
  const accent = scope?.accent_color || "#0E7490";

  const memberOptions = useMemo(
    () =>
      members.map((m) => ({
        value: m.user_id,
        label: m.display_name,
        avatarText: m.display_name.slice(0, 1),
        badge: m.status === "SHADOW" ? t("inspector.shadowBadge") : undefined,
      })),
    [members, t]
  );

  const availableDepCandidates = useMemo(() => {
    if (!task) return [];
    const linked = new Set([task.task_id, ...form.dependsOn]);
    return scopeTasks
      .filter((t) => !linked.has(t.task_id) && t.state !== "CANCELLED_NOTICE")
      .map((t) => ({ value: t.task_id, label: t.title }));
  }, [task, form.dependsOn, scopeTasks]);

  const assigneeMember =
    task && task.assignee_id !== "UNASSIGNED"
      ? members.find((x) => x.user_id === task.assignee_id)
      : undefined;

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && form.requestClose()}>
      <AnimatePresence>
        {isOpen && (task || loading) && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-40 bg-[#0F172A]/25 backdrop-blur-[1.5px]"
              />
            </Dialog.Overlay>
            <Dialog.Content asChild>
              <motion.aside
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={SPRING_DRAWER}
                onKeyDown={
                  task
                    ? (e) => {
                        if (
                          (e.metaKey || e.ctrlKey) &&
                          e.key.toLowerCase() === "s" &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault();
                          if (form.isDirty) void form.saveEdits();
                        }
                      }
                    : undefined
                }
                className="fixed bottom-0 right-0 top-0 z-50 flex w-full max-w-[436px] flex-col border-l border-[#E2E8F0] bg-[#F8FAFC] shadow-[-8px_0_30px_rgba(15,23,42,0.12)] outline-none"
              >
                {!task ? (
                  <>
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-white px-5 py-3">
                      <div className="flex items-center gap-2 text-xs text-[#64748B]">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-[#0E7490]" />
                        <Dialog.Title className="m-0 text-xs font-medium text-[#475569]">
                          {t("inspector.loadingTitle")}
                        </Dialog.Title>
                      </div>
                      <button
                        type="button"
                        aria-label={t("inspector.closeAria")}
                        onClick={closeInspector}
                        className="rounded-md p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="flex flex-col gap-3 p-5" aria-busy="true">
                      <div className="h-24 animate-pulse rounded-xl bg-white" />
                      <div className="h-32 animate-pulse rounded-xl bg-white" />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-white px-5 py-3">
                      <div className="flex items-center gap-2 text-xs text-[#64748B]">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-[#0E7490]" />
                        <Dialog.Title className="m-0 text-xs font-medium text-[#475569]">
                          {t("inspector.title")}
                        </Dialog.Title>
                      </div>

                      <div className="flex items-center gap-1">
                        <Popover.Root open={form.moreMenuOpen} onOpenChange={form.setMoreMenuOpen}>
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              aria-label={t("inspector.moreActionsAria")}
                              className="rounded-md p-1.5 text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Content
                              align="end"
                              sideOffset={6}
                              onOpenAutoFocus={(e) => e.preventDefault()}
                              className="pointer-events-auto z-[90] flex w-52 flex-col gap-0.5 rounded-xl border border-[#CBD5E1] bg-white p-1.5 text-xs shadow-[0_12px_32px_rgba(15,23,42,0.14)] outline-none"
                            >
                              <button
                                type="button"
                                onClick={async () => {
                                  form.setMoreMenuOpen(false);
                                  const link = `${resolvePublicBaseUrl(publicBaseUrl)}/?task=${encodeURIComponent(task.task_id)}`;
                                  const ok = await copyTextWithToast(
                                    link,
                                    t("inspector.copyLinkLabel"),
                                    pushToast
                                  );
                                  if (!ok) {
                                    pushToast({
                                      message: t("inspector.copyLinkFallback", { url: link }),
                                      tone: "info",
                                    });
                                  }
                                }}
                                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F1F5F9]"
                              >
                                <Copy className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                                <span>{t("inspector.copyLink")}</span>
                              </button>
                              {task.state === "READY" && !isPersonal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    form.setMoreMenuOpen(false);
                                    form.setRelayAssignee(members[0]?.user_id || "");
                                    form.setActiveSubForm("relay");
                                  }}
                                  className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F1F5F9]"
                                >
                                  <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[#0E7490]" />
                                  <span>{t("inspector.completeAndRelay")}</span>
                                </button>
                              )}
                              {["PENDING_CONFIRM", "READY", "WAITING"].includes(task.state) &&
                                !isPersonal && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      form.setMoreMenuOpen(false);
                                      form.setActiveSubForm("reschedule");
                                    }}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#0F172A] hover:bg-[#F1F5F9]"
                                  >
                                    <CalendarClock className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
                                    <span>{t("inspector.requestReschedule")}</span>
                                  </button>
                                )}
                              {task.state !== "DONE" && task.state !== "CANCELLED_NOTICE" && (
                                <button
                                  type="button"
                                  disabled={task.permissions?.can_cancel === false}
                                  title={task.permissions?.cancel_block_reason || undefined}
                                  onClick={() => {
                                    form.setMoreMenuOpen(false);
                                    form.setActiveSubForm("cancel");
                                  }}
                                  className="flex items-center gap-2 rounded-lg border-t border-[#F1F5F9] px-2.5 pb-1.5 pt-2 text-left text-[#DC2626] hover:bg-[#FEF2F2] disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {task.permissions?.can_cancel === false
                                      ? t("inspector.cannotCancel")
                                      : t("inspector.cancelTask")}
                                  </span>
                                </button>
                              )}
                            </Popover.Content>
                          </Popover.Portal>
                        </Popover.Root>

                        <button
                          type="button"
                          aria-label={t("inspector.closeAria")}
                          onClick={form.requestClose}
                          className="rounded-md p-1.5 text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {form.externalUpdateAvailable && (
                      <div className="flex items-center justify-between gap-2 border-b border-[#FDE68A] bg-[#FFFBEB] px-5 py-2 text-xs text-[#78350F]">
                        <span className="flex items-center gap-1.5">
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                          <span>{t("inspector.externalUpdate", { version: task.version })}</span>
                        </span>
                        <button
                          type="button"
                          disabled={form.busyAction === "save"}
                          onClick={form.dismissExternalUpdate}
                          className="shrink-0 font-semibold text-[#B45309] underline"
                        >
                          {t("inspector.loadLatest")}
                        </button>
                      </div>
                    )}

                    <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
                      <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 shadow-2xs">
                        <div className="mb-1.5 flex items-center gap-2 text-xs">
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: accent }} />
                          <span className="font-medium" style={{ color: accent }}>
                            {isPersonal
                              ? t("workspace.toolbar.personalShort")
                              : scope?.name || task.scope_id}
                          </span>
                          <span className="text-[#94A3B8]">·</span>
                          <span className={`font-medium ${meta.textClass}`}>{meta.label}</span>
                        </div>

                        <div className="cue-inline-title group flex items-center gap-2 rounded-lg px-2 py-1">
                          <input
                            type="text"
                            aria-label={t("inspector.taskTitleAria")}
                            maxLength={form.maxTitleUnits}
                            value={form.title}
                            disabled={form.editingDisabled}
                            onChange={(e) => form.setTitle(e.target.value)}
                            className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-[#0F172A] outline-none"
                          />
                          <Pencil className="h-3.5 w-3.5 shrink-0 text-[#94A3B8] transition-all group-hover:text-[#0E7490] group-focus-within:hidden" />
                          <span
                            className={`font-mono-num shrink-0 text-[10px] transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${
                              visualWidth(form.title) > form.maxTitleUnits
                                ? "font-semibold text-[#E11D48] opacity-100"
                                : "text-[#64748B] opacity-70"
                            }`}
                          >
                            {visualWidth(form.title)}/{form.maxTitleUnits}
                          </span>
                        </div>

                        {members.length > 0 && !isPersonal && (
                          task.assignee_id === "UNASSIGNED" ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-[#FFF1F2]/75 px-2.5 py-1.5 text-xs">
                              <span className="font-medium text-[#BE123C]">
                                {t("inspector.unassigned")}
                              </span>
                              {task.permissions?.can_assign_others !== false && !form.editingDisabled && (
                                  <CueSelect
                                    ariaLabel={t("inspector.reassignAria")}
                                    size="sm"
                                    value=""
                                    placeholder={t("inspector.reassignPlaceholder")}
                                    onValueChange={(nextUid) => {
                                      if (!nextUid) return;
                                      void onPatchTask(
                                        task.task_id,
                                        { assignee_id: nextUid },
                                        task.version
                                      );
                                    }}
                                    options={memberOptions}
                                  />
                                )}
                            </div>
                          ) : assigneeMember ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2 px-1 text-xs text-[#475569]">
                              <span>
                                {t("inspector.assigneeLabel", {
                                  name: assigneeMember.display_name,
                                })}
                              </span>
                              {assigneeMember.status === "SHADOW" && (
                                <>
                                  <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] text-[#92400E]">
                                    {t("inspector.shadowBadge")}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const inv = await api.createInvite(
                                          task.scope_id,
                                          assigneeMember.user_id
                                        );
                                        const url = `${resolvePublicBaseUrl(publicBaseUrl)}/?invite=${inv.invite_code}`;
                                        await navigator.clipboard?.writeText(url).catch(() => {});
                                        pushToast({
                                          message: t("inspector.inviteCopied", {
                                            name: assigneeMember.display_name,
                                            url,
                                          }),
                                          tone: "success",
                                        });
                                      } catch (err) {
                                        pushToast({
                                          message: formatFriendlyError(
                                            err,
                                            t("inspector.inviteFailed")
                                          ),
                                          tone: "warn",
                                        });
                                      }
                                    }}
                                    className="text-[11px] font-medium text-[#0E7490] hover:underline"
                                  >
                                    {t("inspector.createInvite")}
                                  </button>
                                </>
                              )}
                            </div>
                          ) : null
                        )}

                        {task.locked_fields.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[10px] text-[#64748B]">
                            <span>
                              {t("inspector.lockedFields", {
                                fields: formatIntlList(task.locked_fields.map(getDiffFieldLabel)),
                              })}
                            </span>
                            <button
                              type="button"
                              disabled={form.editingDisabled}
                              onClick={() =>
                                void onPatchTask(
                                  task.task_id,
                                  { unlock_fields: task.locked_fields },
                                  task.version
                                )
                              }
                              className="underline hover:text-[#0F172A]"
                            >
                              {t("inspector.unlockFields")}
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {task.state === "READY" && (
                            <button
                              type="button"
                              disabled={form.busyAction !== null}
                              onClick={async () => {
                                const ok = await form.runTaskAction("complete");
                                if (ok) closeInspector();
                              }}
                              className="rounded-lg bg-[#157347] px-4 py-1.5 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-[#115E3A] disabled:opacity-45"
                            >
                              {t("inspector.markDone")}
                            </button>
                          )}

                          {task.state === "PENDING_CONFIRM" &&
                            (canAccept ? (
                              <button
                                type="button"
                                disabled={form.busyAction !== null}
                                onClick={() => void form.runTaskAction("accept")}
                                className="rounded-lg bg-[#0F172A] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-45"
                              >
                                {task.pending_handoff_to === currentUserId
                                  ? t("inspector.acceptHandoff")
                                  : task.pending_diff.length > 0
                                    ? t("inspector.acceptChanges")
                                    : t("inspector.accept")}
                              </button>
                            ) : (
                              <span className="inline-block rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] px-3 py-1.5 text-xs font-medium text-[#64748B]">
                                {t("inspector.awaitingReply")}
                              </span>
                            ))}

                          {(task.state === "PENDING_CONFIRM" || task.state === "CONFLICT") &&
                            ((task.permissions?.can_direct_decline ??
                              (isAssignee || task.pending_handoff_to === currentUserId)) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  form.setActiveSubForm((cur) =>
                                    cur === "decline" ? null : "decline"
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-medium text-[#BE123C] hover:bg-[#FFF1F2]"
                              >
                                <Ban className="h-3.5 w-3.5" />
                                {t("inspector.decline")}
                              </button>
                            ) : (
                              task.permissions?.decline_block_reason && (
                                <button
                                  type="button"
                                  disabled
                                  title={task.permissions.decline_block_reason}
                                  className="inline-flex cursor-not-allowed items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#94A3B8]"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  {t("inspector.cannotDecline")}
                                </button>
                              )
                            ))}

                          {onOpenNegotiate &&
                            (task.permissions?.can_negotiate ??
                              ((isAssignee || task.pending_handoff_to === currentUserId) &&
                                task.creator_id !== currentUserId &&
                                task.state !== "DONE" &&
                                task.state !== "CANCELLED_NOTICE")) && (
                              <button
                                type="button"
                                onClick={() => onOpenNegotiate(task)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#A5F3FC] bg-[#ECFEFF] px-3 py-1.5 text-xs font-medium text-[#0E7490] hover:bg-[#CFFAFE]"
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                                {t("inspector.proposeChange")}
                              </button>
                            )}

                          {task.state === "CANCELLED_NOTICE" && (
                            <button
                              type="button"
                              disabled={form.busyAction !== null}
                              onClick={async () => {
                                const ok = await form.runTaskAction("ack_cancel");
                                if (ok) closeInspector();
                              }}
                              className="rounded-lg bg-[#B45309] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-45"
                            >
                              {t("inspector.ackCancel")}
                            </button>
                          )}
                        </div>

                        {(isAssignee || isPersonal) &&
                          (task.state === "PENDING_CONFIRM" ||
                            task.state === "WAITING" ||
                            task.state === "READY") && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={task.rigidity === "HARD_LOCK"}
                              aria-label={t("inspector.toggleLockAria")}
                              disabled={form.busyAction !== null}
                              onClick={() => void form.runTaskAction("toggle_rigidity")}
                              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors disabled:opacity-45 ${
                                task.rigidity === "HARD_LOCK"
                                  ? "bg-[#0F172A] text-white hover:bg-[#1E293B]"
                                  : "border border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1] hover:text-[#0F172A]"
                              }`}
                            >
                              {task.rigidity === "HARD_LOCK" ? (
                                <>
                                  <Lock className="h-3 w-3" />
                                  <span>{t("common.rigidity.HARD_LOCK")}</span>
                                </>
                              ) : (
                                <>
                                  <Unlock className="h-3 w-3" />
                                  <span>{t("common.rigidity.NEGOTIABLE")}</span>
                                </>
                              )}
                            </button>
                          )}
                      </div>

                      <InspectorSubForms
                        task={task}
                        subFormsRef={form.subFormsRef}
                        busyAction={form.busyAction}
                        memberOptions={memberOptions}
                        activeSubForm={form.activeSubForm}
                        onCloseSubForm={() => form.setActiveSubForm(null)}
                        declineReason={form.declineReason}
                        onDeclineReasonChange={form.setDeclineReason}
                        relayAssignee={form.relayAssignee}
                        onRelayAssigneeChange={form.setRelayAssignee}
                        relayTitle={form.relayTitle}
                        onRelayTitleChange={form.setRelayTitle}
                        rescheduleReason={form.rescheduleReason}
                        onRescheduleReasonChange={form.setRescheduleReason}
                        onRunTaskAction={form.runTaskAction}
                        onCloseInspector={closeInspector}
                      />

                      {task.pending_diff.length > 0 && (
                        <div className="rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/70 p-3 text-xs">
                          <div className="mb-1.5 font-semibold text-[#3B5BDB]">
                            {t("inspector.pendingDiffTitle")}
                          </div>
                          <div className="flex flex-col gap-1">
                            {task.pending_diff.map((d) => (
                              <div key={d.field_name} className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-medium text-[#475569]">
                                  {getDiffFieldLabel(d.field_name)}:
                                </span>
                                <span className="text-[#B91C1C] line-through">
                                  {formatDiffValue(d.field_name, d.before, {
                                    membersMap: membersRecord,
                                    tasksMap: scopeTasksById,
                                  })}
                                </span>
                                <span>→</span>
                                <span className="font-medium text-[#157347]">
                                  {formatDiffValue(d.field_name, d.after, {
                                    membersMap: membersRecord,
                                    tasksMap: scopeTasksById,
                                  })}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <fieldset disabled={form.busyAction === "save"} className="contents">
                        <InspectorChecklistSection
                          task={task}
                          capabilities={capabilities}
                          scopeMembers={members}
                          organizationId={scope?.organization_id}
                          currentUserId={currentUserId}
                          isScopeAdmin={Boolean(
                            members.some(
                              (m) =>
                                m.user_id === currentUserId &&
                                m.status === "ACTIVE" &&
                                (m.role === "OWNER" || m.role === "ADMIN")
                            )
                          )}
                          checklist={form.checklist}
                          setChecklist={form.setChecklist}
                          draftStep={form.draftStep}
                          setDraftStep={form.setDraftStep}
                          effectiveChecklistCount={form.effectiveChecklist.length}
                          maxChecklistItems={form.maxChecklistItems}
                          maxChecklistItemVisualUnits={form.maxChecklistItemVisualUnits}
                          ghostInputRef={form.ghostInputRef}
                          onCommitDraftStep={form.commitDraftStep}
                          deliverable={form.deliverable}
                          setDeliverable={form.setDeliverable}
                          onAttachmentsChanged={() => form.setHistoryRevision((r) => r + 1)}
                        />

                        <fieldset disabled={form.editingDisabled} className="contents">
                          <InspectorScheduleSection
                            task={task}
                            timeMode={form.timeMode}
                            setTimeMode={form.setTimeMode}
                            dueLocal={form.dueLocal}
                            setDueLocal={form.setDueLocal}
                            flexWindowEndLocal={form.flexWindowEndLocal}
                            setFlexWindowEndLocal={form.setFlexWindowEndLocal}
                            durationMin={form.durationMin}
                            setDurationMin={form.setDurationMin}
                            onEndTimeErrorChange={form.setEndTimeInvalid}
                            ripple={form.ripple}
                            resetTick={form.formResetTick}
                          />
                        </fieldset>

                        <InspectorDependenciesSection
                          task={task}
                          isPersonal={isPersonal}
                          currentUserId={currentUserId}
                          members={members}
                          memberOptions={memberOptions}
                          scopeTasksById={scopeTasksById}
                          busyAction={form.busyAction}
                          slotDrafts={form.slotDrafts}
                          setSlotDrafts={form.setSlotDrafts}
                          slotSaveAsFact={form.slotSaveAsFact}
                          setSlotSaveAsFact={form.setSlotSaveAsFact}
                          handoffTarget={form.handoffTarget}
                          setHandoffTarget={form.setHandoffTarget}
                          handoffRadar={form.handoffRadar}
                          dependsOn={form.dependsOn}
                          setDependsOn={form.setDependsOn}
                          availableDepCandidates={availableDepCandidates}
                          onRunTaskAction={form.runTaskAction}
                          onNavigateToDependency={form.navigateToDependency}
                          onAckFact={onAckFact}
                        />
                      </fieldset>
                      <TaskNegotiations
                        key={"negotiations-" + task.task_id}
                        task={task}
                        members={members}
                        currentUserId={currentUserId}
                        onResolveNegotiation={onResolveNegotiation}
                      />

                      <TaskHistory key={task.task_id} task={task} revision={form.historyRevision} />
                    </div>

                    {form.discardConfirmOpen && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#FDE68A] bg-[#FFFBEB] px-5 py-2.5 text-xs">
                        <span className="font-medium text-[#78350F]">
                          {t("inspector.discardPrompt")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => form.setDiscardConfirmOpen(false)}
                            className="rounded-md px-2 py-1 text-[#78350F] hover:bg-[#FEF3C7]"
                          >
                            {t("inspector.keepEditing")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              form.setDiscardConfirmOpen(false);
                              closeInspector();
                            }}
                            className="rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-[#B91C1C] hover:bg-[#FEF2F2]"
                          >
                            {t("inspector.discardAndClose")}
                          </button>
                          <button
                            type="button"
                            disabled={form.saveDisabled}
                            onClick={async () => {
                              const ok = await form.saveEdits();
                              if (ok) closeInspector();
                            }}
                            className="rounded-md bg-[#0E7490] px-2.5 py-1 font-medium text-white hover:bg-[#155E75] disabled:opacity-45"
                          >
                            {t("inspector.saveAndClose")}
                          </button>
                        </div>
                      </div>
                    )}

                    <AnimatePresence initial={false}>
                      {form.isDirty && (
                        <motion.div
                          initial={{ opacity: 0, y: 12 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: 12 }}
                          transition={{ duration: 0.14 }}
                          className="flex flex-wrap items-center justify-between gap-2 border-t border-[#CBD5E1] bg-white px-5 py-3 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
                        >
                          <span className="text-[11px] font-medium text-[#0E7490]">
                            {t("inspector.unsavedChanges")}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                form.dismissExternalUpdate();
                                form.setDiscardConfirmOpen(false);
                              }}
                              className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#475569] hover:bg-[#F1F5F9]"
                            >
                              {t("inspector.discard")}
                            </button>
                            <button
                              type="button"
                              disabled={form.saveDisabled}
                              onClick={() => void form.saveEdits()}
                              className="rounded-lg bg-[#0E7490] px-4 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-[#155E75] disabled:opacity-45"
                            >
                              {form.busyAction === "save"
                                ? t("common.action.saving")
                                : t("inspector.saveChanges", {
                                    shortcut: formatModShortcut("S"),
                                  })}
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                )}
              </motion.aside>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
