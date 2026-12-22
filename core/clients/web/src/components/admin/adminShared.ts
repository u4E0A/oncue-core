import { formatIntlDate, formatIntlList, t, tPlural } from "../../i18n";
import type { AdminAuditLogItem, AdminSettings } from "../../lib/types";
export { PLAN_TIER_LABELS as PLAN_LABELS } from "../../lib/constants";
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
  get open() {
    return t("admin.reg.open");
  },
  get invite_only() {
    return t("admin.reg.invite_only");
  },
  get closed() {
    return t("admin.reg.closed");
  },
};

export function getRegLabel(mode: AdminSettings["registration_mode"]): string {
  return t(`admin.reg.${mode}`);
}

const KNOWN_AUDIT_ACTIONS = new Set([
  "admin.step_up_login",
  "admin.backup_downloaded",
  "admin.notification_broadcast",
  "settings.updated",
  "settings.smtp_tested",
  "settings.llm_tested",
  "settings.llm_test_failed",
  "prompt.updated",
  "prompt.rolled_back",
  "prompt.reset_default",
  "user.updated",
  "user.password_reset",
  "user.sessions_revoked",
  "cli.admin_role",
  "cli.user_disabled",
  "cli.password_reset",
  "cli.registration_mode",
  "cli.email_verification",
  "cli.verify_email",
  "billing.settings_updated",
  "billing.channel_updated",
  "billing.channel_tested",
  "billing.plan_saved",
  "billing.plan_deleted",
  "billing.subscription_granted",
]);

export function getActionLabel(action: string): string {
  return KNOWN_AUDIT_ACTIONS.has(action) ? t(`admin.act.${action}`) : action;
}

export const ACTION_LABELS: Record<string, string> = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return KNOWN_AUDIT_ACTIONS.has(prop) ? t(`admin.act.${prop}`) : undefined;
    },
  }
);

export function formatAuditSummary(log: AdminAuditLogItem): string {
  const m = log.meta ?? {};
  switch (log.action) {
    case "admin.notification_broadcast":
      if (typeof m.sent_count === "number") {
        return tPlural("admin.auditSum.broadcast", m.sent_count);
      }
      break;
    case "user.sessions_revoked":
      if (typeof m.revoked_sessions === "number") {
        return tPlural("admin.auditSum.sessionsRevoked", m.revoked_sessions);
      }
      break;
    case "user.password_reset":
    case "cli.password_reset":
      if (typeof m.revoked_sessions === "number") {
        return tPlural("admin.auditSum.pwReset", m.revoked_sessions);
      }
      break;
    case "settings.updated":
      if (Array.isArray(m.fields) && m.fields.length > 0) {
        return t("admin.auditSum.settingsFields", {
          fields: formatIntlList(m.fields.map((f) => String(f))),
        });
      }
      break;
    case "settings.smtp_tested":
      if (typeof m.sent_to === "string" && m.sent_to) {
        return t("admin.auditSum.smtpTested", { to: m.sent_to });
      }
      break;
    case "settings.llm_tested":
      if (typeof m.model === "string" && m.model) {
        return t("admin.auditSum.llmTested", { model: m.model });
      }
      break;
    case "prompt.updated":
    case "prompt.rolled_back":
      if (typeof m.prompt_key === "string" && m.version !== undefined) {
        return t("admin.auditSum.promptVersion", {
          key: m.prompt_key,
          version: String(m.version),
        });
      }
      break;
    case "prompt.reset_default":
      if (typeof m.prompt_key === "string") {
        return t("admin.auditSum.promptReset", { key: m.prompt_key });
      }
      break;
    default:
      break;
  }
  return log.summary;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatIntlDate(d, {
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
  return formatIntlDate(d, { year: "numeric", month: "2-digit", day: "2-digit" });
}
