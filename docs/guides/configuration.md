# Configuration & CLI Reference

This document is the single source of truth for all `oncue-core` runtime environment variables, optional BYOK LLM settings, and CLI subcommands.

For container and reverse-proxy deployment examples, see the [Container Deployment & Reverse Proxy Guide](deployment.md). For initial setup, see [Getting Started & Team Workflows](getting-started.md).

---

## 1. Environment Variables (`ONCUE_*`)

Copy [`.env.example`](../../.env.example) to `.env` in the repository root and adjust values as needed. All configuration fields are defined in [`core/backend/oncue/infra/config.py`](../../core/backend/oncue/infra/config.py).

### Core Server & Runtime

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_HOST` | `127.0.0.1` | Server bind host (`oncue serve --host` overrides) |
| `ONCUE_PORT` | `8000` | Server bind port (`oncue serve --port` overrides) |
| `ONCUE_DATA_DIR` | `.data` | Local state directory (`oncue.db`, `langgraph_checkpoints.db`, `blobs/`, `.secret_key`) |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | Default system clock and initial workspace IANA timezone |
| `ONCUE_DEFAULT_LOCALE` | `en` | Fallback instance locale (`en` or `zh-CN`) before `instance_settings.default_locale` is customized |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Comma-separated CORS allowlist (needed when frontend runs on a separate origin) |
| `ONCUE_STATIC_DIST_DIR` | `""` | Explicit path to built Web SPA assets (set to `/app/web-dist` in Docker) |

### Database Backends (SQLite / PostgreSQL / MySQL)

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_DATABASE_URL` | `""` | Database DSN (`sqlite:///...`, `postgresql://...`, `mysql://...`; empty uses local SQLite under `ONCUE_DATA_DIR`) |
| `ONCUE_SQLITE_FILENAME` | `oncue.db` | Primary domain SQLite database filename when using local SQLite |
| `ONCUE_CHECKPOINTS_FILENAME` | `langgraph_checkpoints.db` | LangGraph `SqliteSaver` checkpoint database filename when using local SQLite |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | Connection pool size per worker process for PostgreSQL / MySQL (`1`–`200`) |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | Connection checkout timeout in seconds for PostgreSQL / MySQL (`1.0`–`300.0`) |

### Security & Instance Administration

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_SECRET_KEY` | *(auto-generated)* | Fernet key for encrypting stored BYOK LLM keys, SMTP credentials, webhook secrets, and extension secrets (auto-created at `<ONCUE_DATA_DIR>/.secret_key` with `0600` permissions if omitted) |
| `ONCUE_ADMIN_ENABLED` | `true` | Enable `/admin` console and `/api/v1/admin/*` endpoints |
| `ONCUE_ADMIN_SESSION_TTL_MINUTES` | `30` | Step-up `/admin` cookie lifetime in minutes (`5`–`480`) |
| `ONCUE_TRUST_PROXY_HEADERS` | `false` | Trust `X-Forwarded-For` / `X-Real-IP` for client IP extraction (`true` behind Nginx/Caddy) |
| `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS` | `false` | Allow outbound webhooks, bridges, or BYOK endpoints targeting private/LAN IPs (`false` blocks SSRF) |

### Input Limits, AI Concurrency & Rate Limiting

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_INGEST_MAX_CHARS` | `30000` | Maximum characters per capture/extract run (`500`–`200000`; enforced on REST, MCP, and parsed uploads) |
| `ONCUE_PLAN_MAX_CHARS` | `4000` | Maximum goal characters per `mode="plan"` run (`200`–`50000`) |
| `ONCUE_INGEST_CHUNK_SIZE` | `1600` | Target character chunk size when splitting long documents (`400`–`8000`) |
| `ONCUE_INGEST_MAX_CHUNKS` | `10` | Maximum LLM chunks per batch/long-text run (`1`–`50`; batch runs consume one quota unit per chunk) |
| `ONCUE_PARSER_UPLOAD_MAX_BYTES` | `2097152` (`2 MiB`) | Max uploaded file size for `POST /api/v1/parsers/upload` (`1024`–`20971520`) |
| `ONCUE_MAX_JSON_BODY_BYTES` | `1048576` (`1 MiB`) | Global request body cap for non-multipart `/api/v1/*` requests (`4096`–`20971520`) |
| `ONCUE_MAX_IDEMPOTENCY_BODY_BYTES` | `262144` (`256 KiB`) | Max request/response payload size stored by `Idempotency-Key` replay cache (`4096`–`4194304`) |
| `ONCUE_LLM_MAX_OUTPUT_TOKENS` | `4096` | Upper bound passed to LLM `max_completion_tokens` per call (`256`–`32768`) |
| `ONCUE_AI_MAX_CONCURRENCY_PER_USER` | `2` | Max concurrent active AI orchestration runs per user (`1`–`20`) |
| `ONCUE_AI_RUN_TIMEOUT_SECONDS` | `900` | AI run concurrency slot TTL and stale `RUNNING` run reaper timeout in seconds (`30`–`86400`; expired runs are marked failed with idempotent quota refund) |
| `ONCUE_MAX_CACHED_RUNS` | `500` | Max in-memory orchestration run records kept before evicting terminal runs (`20`–`10000`) |
| `ONCUE_RATE_LIMIT_ENABLED` | `true` | Enable built-in sliding-window rate limiting across auth, email, and AI endpoints |
| `ONCUE_AUTH_RATE_LIMIT_PER_MIN` | `30` | Max login, registration, email verification, password reset, and admin step-up attempts per minute (`1`–`600`) |
| `ONCUE_EMAIL_RATE_LIMIT_PER_MIN` | `5` | Max verification resend and forgot-password requests per minute per IP and account (`1`–`120`) |
| `ONCUE_AI_RATE_LIMIT_PER_MIN` | `20` | Max AI orchestration, suggestion, parser, and model-test requests per minute (`1`–`600`) |
| `ONCUE_SSE_MAX_CONNECTIONS_PER_USER` | `10` | Max concurrent SSE event streams per user (`1`–`200`) |

### Optional BYOK LLM Fallback

OnCue runs all core scheduling, dependency checks, inbox triage, attachments, and SSE notifications with no LLM configured. Supply these variables only if you want an instance-wide fallback LLM (individual accounts can also configure keys in Settings):

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_LLM_BASE_URL` | `""` | OpenAI-compatible base URL fallback |
| `ONCUE_LLM_API_KEY` | `""` | API key for the fallback endpoint (optional for loopback Ollama hosts) |
| `ONCUE_LLM_MODEL` | `""` | Default model ID for task capture (`IngestGraph`) |
| `ONCUE_LLM_PLANNING_MODEL` | `""` | Optional model override for goal decomposition (`PlannerGraph`) |
| `ONCUE_LLM_NEGOTIATION_MODEL` | `""` | Optional model override for conflict proposals (`NegotiationGraph`) |

#### Common BYOK Provider Examples

| Provider | Base URL Example | Model Example | Notes |
| -------- | ---------------- | ------------- | ----- |
| **DeepSeek** | `https://api.deepseek.com/v1` | `deepseek-flash`, `deepseek-v4-pro` | Handles `reasoning_content` connection checks and automatic JSON schema fallback |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4.1-mini` | Supports separate capture / planning / negotiation model overrides |
| **Ollama (Local)** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`, `llama3.1` | No API key needed on loopback hosts (`127.0.0.1`, `localhost`, `::1`); allowed by default for admin/`.env` config only (user BYOK blocks loopback unless `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=true`) |
| **OpenRouter / vLLM** | OpenAI-compatible URL | Provider model ID | Standard Chat Completions with structured JSON output |

### Task Attachments & S3 / RustFS Storage

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_BLOB_BACKEND` | `local` | Attachment storage backend (`local` filesystem or `s3` via `boto3`) |
| `ONCUE_BLOB_LOCAL_DIR` | `""` (`<ONCUE_DATA_DIR>/blobs`) | Local attachment storage directory when `ONCUE_BLOB_BACKEND=local` |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` (`20 MiB`) | Max single attachment size in bytes (`1024`–`536870912`) |
| `ONCUE_ATTACHMENT_MAX_PER_TASK` | `20` | Max attachments per task card (`1`–`200`) |
| `ONCUE_S3_ENDPOINT_URL` | `""` | Custom S3 endpoint (for example `http://127.0.0.1:9000` for RustFS; empty for AWS S3) |
| `ONCUE_S3_PUBLIC_ENDPOINT_URL` | `""` | Public/browser-reachable endpoint used when signing `302` presigned download URLs |
| `ONCUE_S3_BUCKET` | `""` | Target bucket name (`ONCUE_BLOB_BACKEND=s3`) |
| `ONCUE_S3_REGION` | `us-east-1` | Bucket region (`s3v4` signing) |
| `ONCUE_S3_ACCESS_KEY_ID` | `""` | S3 access key (optional when using IAM instance roles) |
| `ONCUE_S3_SECRET_ACCESS_KEY` | `""` | S3 secret key (optional when using IAM instance roles) |
| `ONCUE_S3_KEY_PREFIX` | `oncue` | Object key prefix (`<prefix>/tasks/<scope_hash>/YYYY/MM/<att_id>`) |
| `ONCUE_S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (`true` for RustFS, `false` for AWS virtual-hosted buckets) |
| `ONCUE_S3_PRESIGN_DOWNLOAD` | `false` | Stream proxy via backend (`false`) or `302` presigned URL redirect (`true`) |
| `ONCUE_S3_PRESIGN_TTL_SECONDS` | `300` | Presigned URL validity in seconds (`30`–`3600`) |
| `ONCUE_S3_AUTO_CREATE_BUCKET` | `false` | Automatically create missing bucket on startup |

### Extension & Multi-Instance Coordination Flags

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED` | `true` | Enables discovering packages registered under the `oncue.extensions.commercial` Python SPI (v2) |
| `ONCUE_REQUIRE_COMMERCIAL_EXTENSION` | `false` | Fail startup when no compatible commercial extension is loaded |
| `ONCUE_REDIS_URL` | `""` | Optional Redis DSN enabling multi-instance coordination (`redis://...`); requires PostgreSQL/MySQL and S3 storage |
| `ONCUE_REDIS_KEY_PREFIX` | `oncue` | Key namespace prefix for Redis Pub/Sub channels, rate limits, and cancellation signals |
| `ONCUE_NODE_ID` | *(auto-generated)* | Optional explicit node identifier reported in `/readyz` and `/api/v1/admin/overview` |

### MCP CLI Environment Variable

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_TOKEN` | `""` | Personal access token (`oc_pat_*`) read by `oncue mcp` when `--token` is omitted |

---

## 2. CLI Reference (`oncue`)

Defined in [`core/backend/oncue/cli.py`](../../core/backend/oncue/cli.py). Invoke via `.venv/bin/python -m oncue` (macOS/Linux) or `.\.venv\Scripts\python.exe -m oncue` (Windows).

| Command | Description |
| ------- | ----------- |
| `oncue serve [--host 127.0.0.1] [--port 8000]` | Start the FastAPI HTTP, SSE, Web UI, and HTTP MCP server |
| `oncue mcp [--token oc_pat_...]` | Start the stdio MCP server (reads `ONCUE_TOKEN` if `--token` is omitted) |
| `oncue admin grant <user>` | Grant instance admin privileges (`@username` or email) |
| `oncue admin revoke <user>` | Revoke instance admin privileges |
| `oncue admin enable <user>` | Re-enable a disabled user account |
| `oncue admin disable <user>` | Disable an account and revoke active sessions |
| `oncue admin verify-email <user>` | Manually mark a user's bound email as verified |
| `oncue admin reset-password <user> [--password ...]` | Reset password (interactive prompt if `--password` is omitted) and revoke sessions |
| `oncue admin registration open\|invite_only\|closed` | Set instance account registration policy |
| `oncue admin email-verification on\|off` | Toggle mandatory email verification on new signups |
