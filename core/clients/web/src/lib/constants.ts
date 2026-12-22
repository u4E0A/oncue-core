import { formatIntlDate, t } from "../i18n";
import type { PlanTier } from "./types";

export interface LlmProviderPreset {
  label: string;
  baseUrl: string;
  model: string;
}

export const USER_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
];

export function getAdminProviderPresets(): readonly LlmProviderPreset[] {
  return [
    ...USER_PROVIDER_PRESETS,
    { label: t("common.provider.ollamaLocal"), baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  ];
}

export function getWeekdayShort(dayIndex: number): string {
  const base = new Date(2024, 0, 7 + (dayIndex % 7));
  return formatIntlDate(base, { weekday: "short" });
}

export function getPlanTierLabel(tier: PlanTier): string {
  return t(`common.planTier.${tier}`);
}

export function getNegotiationFieldLabel(field: string): string {
  switch (field) {
    case "title":
    case "due_at":
    case "duration_minutes":
    case "deliverable":
    case "checklist":
    case "assignee_id":
      return t(`common.negField.${field}`);
    default:
      return field;
  }
}

export const ADMIN_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  ...USER_PROVIDER_PRESETS,
  {
    get label() {
      return t("common.provider.ollamaLocal");
    },
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
  },
];

export const PLAN_TIER_LABELS: Record<PlanTier, string> = {
  get free() {
    return t("common.planTier.free");
  },
  get pro() {
    return t("common.planTier.pro");
  },
  get unlimited() {
    return t("common.planTier.unlimited");
  },
};

export const NEGOTIATION_FIELD_LABELS: Record<string, string> = {
  get title() {
    return t("common.negField.title");
  },
  get due_at() {
    return t("common.negField.due_at");
  },
  get duration_minutes() {
    return t("common.negField.duration_minutes");
  },
  get deliverable() {
    return t("common.negField.deliverable");
  },
  get checklist() {
    return t("common.negField.checklist");
  },
  get assignee_id() {
    return t("common.negField.assignee_id");
  },
};
