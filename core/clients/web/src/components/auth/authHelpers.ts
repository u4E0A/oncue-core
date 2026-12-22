import { t } from "../../i18n";
export const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,32}$/;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function suggestHandleFromEmail(emailValue: string): string {
  const local = emailValue.split("@")[0] || "";
  return local
    .replace(/[^a-zA-Z0-9_.-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 28);
}

export function getPasswordStrength(pw: string): { label: string; color: string; pct: number } {
  if (pw.length === 0) return { label: "", color: "bg-[#E2E8F0]", pct: 0 };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw)) score += 1;
  if (score <= 2) return { label: t("auth.strengthWeak"), color: "bg-[#F59E0B]", pct: 33 };
  if (score <= 3) return { label: t("auth.strengthMedium"), color: "bg-[#0E7490]", pct: 66 };
  return { label: t("auth.strengthStrong"), color: "bg-[#10B981]", pct: 100 };
}
