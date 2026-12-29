import { t } from "../i18n";
import { MAX_CHECKLIST_ITEM_VISUAL_UNITS, MAX_TITLE_VISUAL_UNITS, visualWidth } from "./textWidth";
import type { Capabilities } from "./types";

export interface TaskFieldLimits {
  maxTitleUnits: number;
  maxChecklistItems: number;
  maxChecklistItemChars: number;
  maxChecklistItemVisualUnits: number;
  maxDeliverableChars: number;
}

export function getTaskLimits(capabilities?: Capabilities): TaskFieldLimits {
  return {
    maxTitleUnits: capabilities?.limits?.max_task_title_visual_units ?? MAX_TITLE_VISUAL_UNITS,
    maxChecklistItems: capabilities?.limits?.max_checklist_items ?? 3,
    maxChecklistItemChars: capabilities?.limits?.max_checklist_item_chars ?? 25,
    maxChecklistItemVisualUnits:
      capabilities?.limits?.max_checklist_item_visual_units ??
      (capabilities?.limits?.max_checklist_item_chars !== undefined
        ? capabilities.limits.max_checklist_item_chars * 2
        : MAX_CHECKLIST_ITEM_VISUAL_UNITS),
    maxDeliverableChars: 500,
  };
}

export function normalizeChecklistLines(raw: string | string[]): string[] {
  const lines = Array.isArray(raw) ? raw : raw.split("\n");
  return lines.map((line) => line.trim()).filter(Boolean);
}

export function validateTaskFields(
  fields: {
    title: string;
    checklist?: string | string[];
    deliverable?: string | null;
  },
  capabilities?: Capabilities
): string | null {
  const limits = getTaskLimits(capabilities);
  const cleanTitle = fields.title.trim();
  if (!cleanTitle) {
    return t("common.validate.titleRequired");
  }
  if (visualWidth(cleanTitle) > limits.maxTitleUnits) {
    return t("common.validate.titleTooLong", { maxUnits: limits.maxTitleUnits });
  }
  if (fields.checklist !== undefined) {
    const lines = normalizeChecklistLines(fields.checklist);
    if (lines.length > limits.maxChecklistItems) {
      return t("common.validate.checklistMaxItems", { maxItems: limits.maxChecklistItems });
    }
    if (lines.some((line) => visualWidth(line) > limits.maxChecklistItemVisualUnits)) {
      return t("common.validate.checklistItemTooLong", {
        maxChars: limits.maxChecklistItemChars,
        maxUnits: limits.maxChecklistItemVisualUnits,
      });
    }
  }
  if (fields.deliverable !== undefined && fields.deliverable !== null) {
    if (fields.deliverable.trim().length > limits.maxDeliverableChars) {
      return t("common.validate.deliverableTooLong", { maxChars: limits.maxDeliverableChars });
    }
  }
  return null;
}
