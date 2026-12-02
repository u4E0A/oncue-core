import type { AdminSettings, PlanTier } from "../../lib/types";
export { formatBytes } from "../../lib/format";

export type AdminNav =
  | "overview"
  | "site"
  | "users"
  | "auth"
  | "ai"
  | "prompts"
  | "mail"
  | "billing"
  | "audit";

export const REG_LABELS: Record<AdminSettings["registration_mode"], string> = {
  open: "开放注册",
  invite_only: "仅限邀请",
  closed: "关闭注册",
};

export const PLAN_LABELS: Record<PlanTier, string> = {
  free: "免费版",
  pro: "专业版",
  unlimited: "无限额",
};

export const ACTION_LABELS: Record<string, string> = {
  "admin.step_up_login": "后台登录",
  "admin.backup_downloaded": "下载备份",
  "admin.notification_broadcast": "群发通知",
  "settings.updated": "策略变更",
  "settings.smtp_tested": "邮件测试",
  "settings.llm_tested": "模型测试",
  "settings.llm_test_failed": "模型测试失败",
  "prompt.updated": "Prompt 更新",
  "prompt.rolled_back": "Prompt 回滚",
  "prompt.reset_default": "Prompt 恢复默认",
  "user.updated": "账号变更",
  "user.password_reset": "重置密码",
  "user.sessions_revoked": "注销会话",
  "cli.admin_role": "CLI 权限",
  "cli.user_disabled": "CLI 启停",
  "cli.password_reset": "CLI 改密",
  "cli.registration_mode": "CLI 注册策略",
  "cli.email_verification": "CLI 邮箱验证",
  "cli.verify_email": "CLI 人工验证",
  "billing.settings_updated": "计费规则变更",
  "billing.channel_updated": "支付渠道配置",
  "billing.channel_tested": "支付渠道校验",
  "billing.plan_saved": "套餐配置变更",
  "billing.plan_deleted": "删除套餐",
  "billing.subscription_granted": "人工授权订阅",
};

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatShortDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}
