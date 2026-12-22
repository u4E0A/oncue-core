import { MAX_TITLE_VISUAL_UNITS, visualWidth } from "./textWidth";
import type { Capabilities } from "./types";

export interface TaskFieldLimits {
  maxTitleUnits: number;
  maxChecklistItems: number;
  maxChecklistItemChars: number;
  maxDeliverableChars: number;
}

export function getTaskLimits(capabilities?: Capabilities): TaskFieldLimits {
  return {
    maxTitleUnits: capabilities?.limits?.max_task_title_chars ?? MAX_TITLE_VISUAL_UNITS,
    maxChecklistItems: capabilities?.limits?.max_checklist_items ?? 3,
    maxChecklistItemChars: capabilities?.limits?.max_checklist_item_chars ?? 25,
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
    return "请输入任务标题";
  }
  if (visualWidth(cleanTitle) > limits.maxTitleUnits) {
    return `标题过长，请精简至 ${Math.floor(limits.maxTitleUnits / 2)} 个汉字或 ${limits.maxTitleUnits} 个英文字符以内`;
  }
  if (fields.checklist !== undefined) {
    const lines = normalizeChecklistLines(fields.checklist);
    if (lines.length > limits.maxChecklistItems) {
      return `执行步骤最多 ${limits.maxChecklistItems} 项`;
    }
    if (lines.some((line) => line.length > limits.maxChecklistItemChars)) {
      return `每项执行步骤不能超过 ${limits.maxChecklistItemChars} 个字`;
    }
  }
  if (fields.deliverable !== undefined && fields.deliverable !== null) {
    if (fields.deliverable.trim().length > limits.maxDeliverableChars) {
      return `交付物说明不可超过 ${limits.maxDeliverableChars} 字`;
    }
  }
  return null;
}
