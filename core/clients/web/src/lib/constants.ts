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

export const ADMIN_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  ...USER_PROVIDER_PRESETS,
  { label: "Ollama 本机", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
];

export const WEEKDAY_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export const PLAN_TIER_LABELS: Record<PlanTier, string> = {
  free: "免费版",
  pro: "专业版",
  unlimited: "无限额",
};

export const NEGOTIATION_FIELD_LABELS: Record<string, string> = {
  title: "任务名称",
  due_at: "交付时间",
  duration_minutes: "预计耗时",
  deliverable: "交付物",
  checklist: "执行步骤",
  assignee_id: "负责人",
};
