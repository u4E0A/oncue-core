import type { CoachId, CoachTriggerReason } from "../../lib/gestureCoach";

export const COACH_META: Record<
  CoachId,
  { caption: string; retryCaption: string }
> = {
  week_drag_reschedule: {
    caption: "拖动卡片改期 · 停顿预览影响",
    retryCaption: "按住拖到目标时段 · 停顿预览影响",
  },
  week_resize_duration: {
    caption: "拖底边调整预计时长",
    retryCaption: "贴近卡片下边缘上下拉动",
  },
  week_other_card_locked: {
    caption: "他人任务点开申请改期",
    retryCaption: "他人任务无法拖动 · 点开申请改期",
  },
  review_bidirectional_link: {
    caption: "悬停对照原文 · 点标签改指派",
    retryCaption: "点右侧标签改指派，或点「+ 补录」",
  },
  task_lock_guard: {
    caption: "锁定个人重要时段",
    retryCaption: "仅负责人可锁定时间",
  },
};

export function getCoachCaption(id: CoachId, reason: CoachTriggerReason): string {
  return reason === "struggle" ? COACH_META[id].retryCaption : COACH_META[id].caption;
}
