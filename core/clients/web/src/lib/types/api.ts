import type { AIQuotaInfo } from "./domain";

export interface LLMModelsResponse {
  ok: boolean;
  models: string[];
  latency_ms: number;
  error: string | null;
}

export interface CommercialExtensionSummary {
  extension_id: string;
  display_name: string;
  version: string;
  spi_version?: number;
  admin_panels?: Array<{ id: string; label: string; path?: string }>;
}

export interface CommercialInfo {
  edition: "community" | "commercial";
  billing_enabled: boolean;
  subscription_management: boolean;
  checkout_enabled: boolean;
  quota_enforcement_enabled: boolean;
  extensions: CommercialExtensionSummary[];
}

export interface SiteConfig {
  site_name: string;
  site_subtitle: string;
  public_base_url: string;
  announcement_banner: string;
  footer_text: string;
  icp_number: string;
  icp_url: string;
  default_timezone: string;
  default_locale?: string;
}

export interface CapabilitiesI18n {
  default_locale: string;
  supported_locales: string[];
}

export interface Capabilities {
  api_version: string;
  server_version: string;
  initialized: boolean;
  registration_open: boolean;
  registration_mode?: "open" | "invite_only" | "closed";
  email_verification_required?: boolean;
  smtp_configured?: boolean;
  admin_enabled?: boolean;
  allow_user_byok?: boolean;
  quota_enforcement_enabled?: boolean;
  coordination_mode?: "memory" | "redis";
  site?: SiteConfig;
  i18n?: CapabilitiesI18n;
  commercial?: CommercialInfo;
  storage_backend: string;
  blob_backend?: "local" | "s3";
  max_attachment_bytes?: number;
  max_attachments_per_task?: number;
  llm_configured: boolean;
  llm_source?: "user_byok" | "managed_official" | "none";
  ai_quota?: AIQuotaInfo | null;
  llm_roles: Record<string, boolean>;
  limits?: {
    max_ingest_chars?: number;
    max_plan_chars?: number;
    ingest_chunk_size?: number;
    max_ingest_chunks?: number;
    max_parser_upload_bytes?: number;
    max_json_body_bytes?: number;
    batch_threshold_chars?: number;
    max_task_title_chars?: number;
    max_task_title_visual_units?: number;
    max_checklist_items?: number;
    max_checklist_item_chars?: number;
    max_checklist_item_visual_units?: number;
    max_missing_slots?: number;
    max_extensions_bytes?: number;
  };
}

export interface InvitePreview {
  scope_id: string;
  scope_name: string;
  inviter_name: string;
  shadow_user_id: string | null;
  shadow_display_name: string | null;
  shadow_task_count: number;
  expires_at: string;
}

export interface AuthSessionInfo {
  session_id: string;
  created_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface LiveStageInfo {
  run_id: string;
  stage: string;
  completed_chunks?: number;
  total_chunks?: number;
}

export interface WebhookDeliveryItem {
  delivery_id: string;
  webhook_id: string;
  event_id: number;
  event_uid: string;
  status: string;
  attempt_count: number;
  next_retry_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  updated_at: string;
}
