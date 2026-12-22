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
  if (seconds < 60) return `请约 ${seconds} 秒后再试`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (rem === 0) return `请约 ${mins} 分钟后再试`;
  return `请约 ${mins} 分 ${rem} 秒后再试`;
}

export function formatLimitBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${bytes % (1024 * 1024) === 0 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function validateHttpUrlInput(raw: string, fieldLabel = "目标地址"): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return `${fieldLabel}不能为空`;
  if (cleaned.length > 2048) return `${fieldLabel}长度不能超过 2048 个字符`;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return `${fieldLabel}必须为有效的 http:// 或 https:// 地址`;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return `${fieldLabel}必须为有效的 http:// 或 https:// 地址`;
  }
  if (!parsed.hostname) {
    return `${fieldLabel}缺少有效主机名`;
  }
  if (parsed.username || parsed.password) {
    return `${fieldLabel}不允许携带内嵌用户名或密码凭据`;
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
    switch (this.code) {
      case "VERSION_CONFLICT":
        return cleanDetail || "数据已被他人更新，请刷新后重试";
      case "HARD_LOCK_CONFLICT":
        return cleanDetail || "目标时段与已锁定日程冲突，请选择其他时间";
      case "IDEMPOTENCY_CONFLICT":
        if (cleanDetail && !cleanDetail.includes("Idempotency-Key")) {
          return cleanDetail;
        }
        return "防重复提交参数与此前不一致，请刷新后重试";
      case "RATE_LIMITED": {
        const sec = this.effectiveRetryAfterSeconds;
        if (cleanDetail) {
          if (sec !== null && sec > 0 && !/\d+\s*(秒|分钟)/.test(cleanDetail)) {
            const trimmedEnd = cleanDetail.replace(/[。．.]+$/, "");
            return `${trimmedEnd}（${formatRetryAfterHint(sec)}）`;
          }
          return cleanDetail;
        }
        if (sec !== null && sec > 0) {
          return `操作过于频繁，${formatRetryAfterHint(sec)}`;
        }
        return "请求过于频繁，请稍后再试";
      }
      case "INPUT_TOO_LARGE": {
        if (cleanDetail) return cleanDetail;
        const maxChunks = this.meta?.max_chunks;
        if (typeof maxChunks === "number" && maxChunks > 0) {
          return `输入文本分段数超出单次上限（最多 ${maxChunks} 段），请拆分后再试`;
        }
        const maxChars = this.meta?.max_chars;
        if (typeof maxChars === "number" && maxChars > 0) {
          return `输入内容超出单次上限（最多 ${maxChars} 字），请精简或拆分后再试`;
        }
        return "输入内容超出单次上限，请精简或拆分后再试";
      }
      case "REQUEST_TOO_LARGE": {
        const maxBytes = this.meta?.max_bytes;
        if (typeof maxBytes === "number" && maxBytes > 0) {
          return `提交内容超出单次请求大小上限（最大 ${formatLimitBytes(maxBytes)}），请精简后重试`;
        }
        return cleanDetail || "提交内容超出单次请求大小上限，请精简后重试";
      }
      case "PARSER_FILE_TOO_LARGE":
        return cleanDetail || "上传解析的文件超出大小上限，请精简或拆分后再试";
      case "ATTACHMENT_TOO_LARGE": {
        if (cleanDetail) return cleanDetail;
        const maxFileBytes = this.meta?.max_file_bytes;
        if (typeof maxFileBytes === "number" && maxFileBytes > 0) {
          return `单个附件超出服务器上限（最大 ${formatLimitBytes(maxFileBytes)}），请压缩后重试`;
        }
        return "附件体积超出服务器允许上限";
      }
      case "LLM_NOT_CONFIGURED":
        return cleanDetail || "服务器尚未配置 AI 服务，请使用「快速新建」或联系管理员";
      case "EMAIL_NOT_VERIFIED":
        return cleanDetail || "账号尚未完成邮箱验证，请查收验证邮件后再登录";
      case "PLAN_LIMIT_EXCEEDED":
        return cleanDetail || "已达到当前套餐额度上限";
      case "AI_QUOTA_EXCEEDED":
        return cleanDetail || "今日 AI 额度已用完，请明日再试或升级套餐";
      case "BILLING_CONFIG_ERROR":
        return cleanDetail || "支付渠道或计费配置异常，请联系管理员";
      case "PAYMENT_CHANNEL_DISABLED":
        return cleanDetail || "当前支付渠道暂未启用，请选择其他支付方式";
      case "PAYMENT_GATEWAY_ERROR":
        return cleanDetail || "支付服务请求失败，请稍后重试";
      case "CURRENCY_MISMATCH":
        return cleanDetail || "当前套餐或支付渠道不支持所选结算币种";
      case "BILLING_NOT_FOUND":
        return cleanDetail || "未找到对应的套餐或支付订单";
      default:
        if (cleanDetail) return cleanDetail;
        if (this.status === 401) return "登录状态已失效，请重新登录";
        if (this.status === 403) return "无权执行此操作";
        if (this.status === 413) return "提交内容超出服务器大小上限，请精简或拆分后重试";
        if (this.status === 429) {
          const sec = this.effectiveRetryAfterSeconds;
          return sec !== null && sec > 0
            ? `操作过于频繁，${formatRetryAfterHint(sec)}`
            : "请求过于频繁，请稍后再试";
        }
        if (this.status === 502 || this.status === 503 || this.status === 504) {
          return "服务暂时不可用，请稍后重试";
        }
        return this.status > 0 ? `请求失败（${this.status}）` : "请求失败，请稍后重试";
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
      return "登录状态已失效，请重新登录";
    case 403:
      return "无权执行此操作";
    case 413:
      return "提交内容超出服务器大小上限，请精简或拆分后重试";
    case 429:
      return retryAfterSeconds !== null && retryAfterSeconds > 0
        ? `操作过于频繁，${formatRetryAfterHint(retryAfterSeconds)}`
        : "请求过于频繁，请稍后再试";
    case 502:
    case 503:
    case 504:
      return "服务暂时不可用，请稍后重试";
    default:
      return fallbackMessage || `请求失败（${status}）`;
  }
}

export async function parseApiProblemResponse(
  resp: Response,
  fallbackMessage = "请求失败"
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
  fallback = "操作失败，请稍后重试"
): string {
  if (err instanceof ApiProblemError) {
    return err.userMessage;
  }
  if (err instanceof TypeError) {
    return "无法连接到服务器，请检查网络后重试";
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
  "/api/v1/auth/me",
  "/api/v1/me",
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
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    if (resp.status === 401 && !AUTH_EXEMPT_401_PATHS.has(path.split("?")[0])) {
      notifyUnauthorized();
    }
    throw await parseApiProblemResponse(resp, "请求失败");
  }
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}
