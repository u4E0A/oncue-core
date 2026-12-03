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
| **DeepSeek** | `https://api.deepseek.com` | `deepseek-chat`, `deepseek-reasoner` | Handles `reasoning_content` connection checks and automatic JSON schema fallback |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`, `gpt-4.1-mini` | Supports separate capture / planning / negotiation model overrides |
| **Ollama (Local)** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`, `llama3.1` | Loopback hosts (`127.0.0.1`, `localhost`, `::1`) require no API key |
| **OpenRouter / vLLM** | OpenAI-compatible URL | Provider model ID | Standard Chat Completions with structured JSON output |

### Task Attachments & S3 / MinIO Storage

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_BLOB_BACKEND` | `local` | Attachment storage backend (`local` filesystem or `s3` via `boto3`) |
| `ONCUE_BLOB_LOCAL_DIR` | `""` (`<ONCUE_DATA_DIR>/blobs`) | Local attachment storage directory when `ONCUE_BLOB_BACKEND=local` |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` (`20 MiB`) | Max single attachment size in bytes (`1024`–`536870912`) |
| `ONCUE_ATTACHMENT_MAX_PER_TASK` | `20` | Max attachments per task card (`1`–`200`) |
| `ONCUE_S3_ENDPOINT_URL` | `""` | Custom S3 endpoint (for example `http://127.0.0.1:9000` for MinIO; empty for AWS S3) |
| `ONCUE_S3_PUBLIC_ENDPOINT_URL` | `""` | Public/browser-reachable endpoint used when signing `302` presigned download URLs |
| `ONCUE_S3_BUCKET` | `""` | Target bucket name (`ONCUE_BLOB_BACKEND=s3`) |
| `ONCUE_S3_REGION` | `us-east-1` | Bucket region (`s3v4` signing) |
| `ONCUE_S3_ACCESS_KEY_ID` | `""` | S3 access key (optional when using IAM instance roles) |
| `ONCUE_S3_SECRET_ACCESS_KEY` | `""` | S3 secret key (optional when using IAM instance roles) |
| `ONCUE_S3_KEY_PREFIX` | `oncue` | Object key prefix (`<prefix>/tasks/<scope_hash>/YYYY/MM/<att_id>`) |
| `ONCUE_S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (`true` for MinIO, `false` for AWS virtual-hosted buckets) |
| `ONCUE_S3_PRESIGN_DOWNLOAD` | `false` | Stream proxy via backend (`false`) or `302` presigned URL redirect (`true`) |
| `ONCUE_S3_PRESIGN_TTL_SECONDS` | `300` | Presigned URL validity in seconds (`30`–`3600`) |
| `ONCUE_S3_AUTO_CREATE_BUCKET` | `false` | Automatically create missing bucket on startup |

### Extension & Quota Runtime Flags

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | Keeps community self-hosted deployments unlimited unless overridden by an extension |
| `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED` | `true` | Enables discovering packages registered under the `oncue.extensions.commercial` Python SPI |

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
