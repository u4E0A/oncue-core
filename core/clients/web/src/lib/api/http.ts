import { getAcceptLanguage, getActiveLocale, runErrorLocalizers, t } from "../../i18n";

export function parseRetryAfterSeconds(
  metaValue?: unknown,
  headerValue?: string | null
): number | null {
  if (typeof metaValue === "number" && Number.isFinite(metaValue) && metaValue > 0) {
    return Math.ceil(metaValue);
  }
  if (typeof metaValue === "string") {
    const parsed = Number.parseInt(metaValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (headerValue) {
    const parsed = Number.parseInt(headerValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function formatRetryAfterHint(seconds: number): string {
  const safeSec = Math.max(1, Math.ceil(seconds));
  if (safeSec < 60) {
    return t("common.err.waitSeconds", { seconds: safeSec });
  }
  const mins = Math.floor(safeSec / 60);
  const rem = safeSec % 60;
  if (rem === 0) {
    return t("common.err.waitMinutes", { minutes: mins });
  }
  return t("common.err.waitMinutesSeconds", { minutes: mins, seconds: rem });
}

export function formatLimitBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${bytes % (1024 * 1024) === 0 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function validateHttpUrlInput(
  raw: string,
  fieldLabel = t("common.err.urlLabel")
): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return t("common.err.urlRequired", { label: fieldLabel });
  if (cleaned.length > 2048) return t("common.err.urlTooLong", { label: fieldLabel });
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return t("common.err.urlInvalid", { label: fieldLabel });
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return t("common.err.urlInvalid", { label: fieldLabel });
  }
  if (!parsed.hostname) {
    return t("common.err.urlMissingHost", { label: fieldLabel });
  }
  if (parsed.username || parsed.password) {
    return t("common.err.urlNoCreds", { label: fieldLabel });
  }
  return null;
}

export class ApiProblemError extends Error {
  status: number;
  code: string;
  detail: string;
  meta: Record<string, unknown>;
  retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: string,
    detail: string,
    meta: Record<string, unknown> = {},
    retryAfterSeconds: number | null = null
  ) {
    super(detail);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.meta = meta;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  get effectiveRetryAfterSeconds(): number | null {
    return (
      this.retryAfterSeconds ??
      parseRetryAfterSeconds(this.meta?.retry_after_seconds)
    );
  }

  get isRateLimited(): boolean {
    return this.status === 429 && this.code === "RATE_LIMITED";
  }

  get isAiQuotaExceeded(): boolean {
    return this.status === 429 && this.code === "AI_QUOTA_EXCEEDED";
  }

  get isPlanLimitExceeded(): boolean {
    return this.code === "PLAN_LIMIT_EXCEEDED" && (this.status === 403 || this.status === 413);
  }

  get isQuotaOrPlanError(): boolean {
    return this.isPlanLimitExceeded || this.isAiQuotaExceeded;
  }

  get isPayloadTooLarge(): boolean {
    return (
      this.status === 413 &&
      (this.code === "INPUT_TOO_LARGE" ||
        this.code === "REQUEST_TOO_LARGE" ||
        this.code === "PARSER_FILE_TOO_LARGE" ||
        this.code === "ATTACHMENT_TOO_LARGE")
    );
  }

  get isStructuredLimitError(): boolean {
    return this.isQuotaOrPlanError || this.isRateLimited || this.isPayloadTooLarge;
  }

  get userMessage(): string {
    const cleanDetail = this.detail.trim();
    const extMessage = runErrorLocalizers(this.code, this.meta, getActiveLocale());
    if (extMessage) return extMessage;

    switch (this.code) {
      case "VERSION_CONFLICT":
        return t("common.err.versionConflict");
      case "HARD_LOCK_CONFLICT":
        return t("common.err.hardLockConflict");
      case "IDEMPOTENCY_CONFLICT":
        return t("common.err.idempotencyConflict");
      case "RATE_LIMITED": {
        const sec = this.effectiveRetryAfterSeconds;
        if (sec !== null && sec > 0) {
          return t("common.err.rateLimitedAfter", { wait: formatRetryAfterHint(sec) });
        }
        return t("common.err.rateLimited");
      }
      case "INPUT_TOO_LARGE": {
        const maxChunks = this.meta?.max_chunks;
        if (typeof maxChunks === "number" && maxChunks > 0) {
          return t("common.err.inputTooLargeChunks", { maxChunks });
        }
        const maxChars = this.meta?.max_chars;
        if (typeof maxChars === "number" && maxChars > 0) {
          return t("common.err.inputTooLargeChars", { maxChars });
        }
        return t("common.err.inputTooLarge");
      }
      case "REQUEST_TOO_LARGE": {
        const maxBytes = this.meta?.max_bytes;
        if (typeof maxBytes === "number" && maxBytes > 0) {
          return t("common.err.requestTooLargeBytes", { limit: formatLimitBytes(maxBytes) });
        }
        return t("common.err.requestTooLarge");
      }
      case "PARSER_FILE_TOO_LARGE":
        return t("common.err.parserFileTooLarge");
      case "ATTACHMENT_TOO_LARGE": {
        const maxFileBytes = this.meta?.max_file_bytes;
        if (typeof maxFileBytes === "number" && maxFileBytes > 0) {
          return t("common.err.attachmentTooLargeBytes", { limit: formatLimitBytes(maxFileBytes) });
        }
        return t("common.err.attachmentTooLarge");
      }
      case "LLM_NOT_CONFIGURED":
        return t("common.err.llmNotConfigured");
      case "EMAIL_NOT_VERIFIED":
        return t("common.err.emailNotVerified");
      case "PLAN_LIMIT_EXCEEDED":
        return cleanDetail || t("common.err.planLimitExceeded");
      case "AI_QUOTA_EXCEEDED":
        return t("common.err.aiQuotaExceeded");
      case "INVALID_CREDENTIALS":
        return t("common.err.invalidCredentials");
      case "EMAIL_ALREADY_REGISTERED":
        return t("common.err.emailAlreadyRegistered");
      case "INVALID_TOKEN":
        return t("common.err.invalidToken");
      default: {
        if (cleanDetail) return cleanDetail;
        return localizedFallbackDetail(this.status, "", this.effectiveRetryAfterSeconds);
      }
    }
  }
}

function localizedFallbackDetail(
  status: number,
  fallbackMessage: string,
  retryAfterSeconds: number | null
): string {
  switch (status) {
    case 401:
      return t("common.err.unauthorized");
    case 403:
      return t("common.err.forbidden");
    case 413:
      return t("common.err.requestTooLarge");
    case 429:
      return retryAfterSeconds !== null && retryAfterSeconds > 0
        ? t("common.err.rateLimitedAfter", { wait: formatRetryAfterHint(retryAfterSeconds) })
        : t("common.err.rateLimited");
    case 502:
    case 503:
    case 504:
      return t("common.err.serviceUnavailable");
    default:
      return (
        fallbackMessage ||
        (status > 0
          ? t("common.err.requestFailedStatus", { status })
          : t("common.err.requestFailed"))
      );
  }
}

export async function parseApiProblemResponse(
  resp: Response,
  fallbackMessage = t("common.err.requestFailed")
): Promise<ApiProblemError> {
  let body: Record<string, unknown> = {};
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const meta =
    body.meta && typeof body.meta === "object"
      ? (body.meta as Record<string, unknown>)
      : {};
  const retryAfterHeader =
    typeof resp.headers?.get === "function" ? resp.headers.get("retry-after") : null;
  const retryAfterSeconds = parseRetryAfterSeconds(
    meta.retry_after_seconds,
    retryAfterHeader
  );
  const rawCode = typeof body.code === "string" ? body.code.trim() : "";
  const rawDetail = typeof body.detail === "string" ? body.detail.trim() : "";
  const code =
    rawCode ||
    (resp.status === 413
      ? "REQUEST_TOO_LARGE"
      : resp.status === 429
        ? "RATE_LIMITED"
        : `HTTP_${resp.status}`);
  const detail =
    rawDetail || localizedFallbackDetail(resp.status, fallbackMessage, retryAfterSeconds);
  return new ApiProblemError(resp.status, code, detail, meta, retryAfterSeconds);
}

export function formatFriendlyError(
  err: unknown,
  fallback = t("common.err.generic")
): string {
  if (err instanceof ApiProblemError) {
    return err.userMessage;
  }
  if (err instanceof TypeError) {
    return t("common.err.network");
  }
  return fallback;
}

const SESSION_STORAGE_KEY = "oncue_session_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(SESSION_STORAGE_KEY, token);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore storage quota errors
  }
}

export function resolvePublicBaseUrl(publicBaseUrl?: string | null): string {
  const configured = (publicBaseUrl || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return typeof window !== "undefined" ? window.location.origin.replace(/\/+$/, "") : "";
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function notifyUnauthorized(): void {
  setStoredToken(null);
  unauthorizedHandler?.();
}

const AUTH_EXEMPT_401_PATHS = new Set([
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/reset-password",
  "/api/v1/auth/forgot-password",
  "/api/v1/auth/verify-email",
  "/api/v1/auth/change-password",
  "/api/v1/auth/me",
  "/api/v1/me",
]);

export const NON_SESSION_401_CODES = new Set([
  "INVALID_PASSWORD",
  "PASSWORD_CONFIRM_REQUIRED",
  "PASSWORD_CONFIRMATION_REQUIRED",
  "ADMIN_STEP_UP_REQUIRED",
]);

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const tok = getStoredToken();
  if (tok && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${tok}`);
  }
  if (!headers.has("Accept-Language")) {
    headers.set("Accept-Language", getAcceptLanguage());
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    const problem = await parseApiProblemResponse(resp, t("common.err.requestFailed"));
    const pathOnly = path.split("?")[0];
    if (
      resp.status === 401 &&
      !AUTH_EXEMPT_401_PATHS.has(pathOnly) &&
      !NON_SESSION_401_CODES.has(problem.code)
    ) {
      notifyUnauthorized();
    }
    throw problem;
  }
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}
