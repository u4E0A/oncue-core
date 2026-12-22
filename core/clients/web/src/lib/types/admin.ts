import type { PlanTier } from "./domain";

export interface AdminUser {
  user_id: string;
  username: string;
  display_name: string;
  email: string | null;
  is_instance_admin: boolean;
  is_disabled: boolean;
  plan_tier?: PlanTier;
  email_verified: boolean;
  email_verified_at: string | null;
  created_at: string | null;
}

export interface AdminSettings {
  registration_mode: "open" | "invite_only" | "closed";
  email_verification_required: boolean;
  smtp_configured: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  has_smtp_password: boolean;
  smtp_from: string;
  smtp_use_tls: boolean;
  public_base_url: string;
  site_name?: string;
  site_subtitle?: string;
  announcement_banner?: string;
  footer_text?: string;
  icp_number?: string;
  icp_url?: string;
  default_timezone?: string;
  default_locale?: string;
  llm_base_url?: string;
  llm_model?: string;
  llm_planning_model?: string;
  llm_negotiation_model?: string;
  has_llm_api_key?: boolean;
  llm_configured?: boolean;
  llm_source?: "admin_db" | "env" | "none";
  allow_user_byok?: boolean;
  quota_enforcement_enabled?: boolean;
  free_daily_ai_limit?: number;
  pro_daily_ai_limit?: number;
  updated_at: string | null;
}

export interface AdminStats {
  total_users: number;
  active_users: number;
  disabled_users: number;
  admin_users: number;
  verified_email_users: number;
  active_sessions: number;
  active_admin_sessions: number;
  total_scopes: number;
  total_tasks: number;
  pending_notifications: number;
  db_size_bytes: number;
  total_attachments?: number;
  attachment_size_bytes?: number;
}

export interface AdminAuditLogItem {
  log_id: string;
  actor_user_id: string;
  actor_label: string;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  meta: Record<string, unknown>;
  created_at: string | null;
}

export interface AdminPromptVersion {
  version: number;
  content: string;
  is_active: boolean;
  change_note: string;
  updated_by: string | null;
  created_at: string | null;
}

export interface AdminPromptItem {
  prompt_key: string;
  title: string;
  description: string;
  role: string;
  variables: string[];
  default_content: string;
  active_content: string;
  active_version: number;
  is_override: boolean;
  updated_by: string | null;
  updated_at: string | null;
  versions: AdminPromptVersion[];
}
