import { t } from "../../i18n";
import type { CoachId, CoachTriggerReason } from "../../lib/gestureCoach";

export const COACH_META: Record<
  CoachId,
  { get caption(): string; get retryCaption(): string }
> = {
  week_drag_reschedule: {
    get caption() {
      return t("common.coach.weekDrag.caption");
    },
    get retryCaption() {
      return t("common.coach.weekDrag.retry");
    },
  },
  week_resize_duration: {
    get caption() {
      return t("common.coach.weekResize.caption");
    },
    get retryCaption() {
      return t("common.coach.weekResize.retry");
    },
  },
  week_other_card_locked: {
    get caption() {
      return t("common.coach.weekOther.caption");
    },
    get retryCaption() {
      return t("common.coach.weekOther.retry");
    },
  },
  review_bidirectional_link: {
    get caption() {
      return t("common.coach.reviewLink.caption");
    },
    get retryCaption() {
      return t("common.coach.reviewLink.retry");
    },
  },
  task_lock_guard: {
    get caption() {
      return t("common.coach.taskLock.caption");
    },
    get retryCaption() {
      return t("common.coach.taskLock.retry");
    },
  },
};

export function getCoachCaption(id: CoachId, reason: CoachTriggerReason): string {
  return reason === "struggle" ? COACH_META[id].retryCaption : COACH_META[id].caption;
}
