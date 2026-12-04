# Container Deployment & Reverse Proxy Guide (Docker / Nginx / Caddy)

OnCue packages the FastAPI HTTP/SSE/MCP server, LangGraph checkpoint runtime, multi-database drivers (`sqlite` / `postgresql` / `mysql`), attachment storage (`local` / `s3`), and prebuilt React 19 SPA into one runnable container (`oncue serve`).

---

## 1. Docker Compose Quick Start (Recommended)

The repository root provides [`Dockerfile`](../../Dockerfile), [`.dockerignore`](../../.dockerignore), [`docker-compose.yml`](../../docker-compose.yml), and optional Compose files for PostgreSQL, MySQL, and MinIO.

### Multi-Stage Image Layout

1. **`web-builder` (`node:22-slim` with `--platform=$BUILDPLATFORM`)**: Installs dependencies via `npm ci` and builds [`core/clients/web`](../../core/clients/web) into static assets (`vite build`) natively on the build host.
2. **`runtime` (`python:3.12-slim`)**: Installs [`core/backend`](../../core/backend) (`ONCUE_EXTRAS=all` by default, including PostgreSQL, MySQL, and `boto3`), copies built frontend assets to `/app/web-dist` (`ONCUE_STATIC_DIST_DIR=/app/web-dist`), runs as non-root `oncue` (`UID 1000`), and persists state under `/data` (`ONCUE_DATA_DIR=/data`).

### Prebuilt Container Images (Docker Hub & GHCR)

On every tagged release (`v*`), GitHub Actions builds and publishes multi-architecture images (`linux/amd64` and `linux/arm64`) to both registries:

- **Docker Hub**: `u4e0a/oncue`
- **GitHub Container Registry**: `ghcr.io/u4e0a/oncue`

Published tags stay aligned with the GitHub Release tag (for example, releasing `v0.1.1` publishes `:v0.1.1`, `:0.1.1`, `:0.1`, and `:latest`, while pre-release tags such as `v0.2.0-rc.1` omit floating aliases).

```bash
# Quick start with the prebuilt image (no local build required)
docker volume create oncue_data
docker run -d \
  --name oncue \
  --restart unless-stopped \
  -p 127.0.0.1:8000:8000 \
  -v oncue_data:/data \
  u4e0a/oncue:latest

# Or pin a specific release tag
docker pull u4e0a/oncue:v0.1.1
# Or pull from GHCR: docker pull ghcr.io/u4e0a/oncue:v0.1.1
```

### Compose Pull or Build (Default SQLite Stack)

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

# Option A: pull the published multi-arch image (override version via ONCUE_IMAGE=...)
docker compose pull
docker compose up -d

# Option B: build locally from source instead
docker compose up -d --build

# Check health & readiness probes
curl -s http://127.0.0.1:8000/healthz
curl -s http://127.0.0.1:8000/readyz
```

Expected `/readyz` response on a fresh volume:

```json
{"status":"ready","storage_backend":"sqlite","initialized":false}
```

### Container Port Binding

By default [`docker-compose.yml`](../../docker-compose.yml) binds `127.0.0.1:8000:8000` so OnCue is only exposed locally to Nginx or Caddy on the same host. For direct LAN access without a reverse proxy, change the port mapping in `docker-compose.yml` to `"8000:8000"`.

### Environment Variables in Containers

Copy [`.env.example`](../../.env.example) to `.env`, edit values, and uncomment `env_file: [.env]` in [`docker-compose.yml`](../../docker-compose.yml) (or set variables directly under `environment:`):

| Variable | Container Default | Purpose |
| -------- | ----------------- | ------- |
| `ONCUE_DATA_DIR` | `/data` | Directory holding `.secret_key`, local SQLite files, and local blobs |
| `ONCUE_STATIC_DIST_DIR` | `/app/web-dist` | Prebuilt Vite SPA directory served at `/` |
| `ONCUE_HOST` | `0.0.0.0` | Listen address inside container |
| `ONCUE_PORT` | `8000` | Listen port inside container |
| `ONCUE_SECRET_KEY` | *(auto-generated in `/data/.secret_key`)* | Fernet key for stored BYOK LLM keys, SMTP credentials & webhook secrets |
| `ONCUE_ADMIN_ENABLED` | `true` | Enables `/admin` and `/api/v1/admin/*` routes |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | Default clock & initial registration IANA timezone |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | Keeps community/self-hosted mode unlimited by default |
| `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED` | `true` | Enables loading commercial SPI packages if installed |
| `ONCUE_LLM_BASE_URL` / `ONCUE_LLM_API_KEY` / `ONCUE_LLM_MODEL` | `""` | Optional instance-wide fallback OpenAI-compatible LLM settings |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Additional cross-origin allowlist (only needed when SPA is hosted separately) |

> [!IMPORTANT]
> Set your public domain URL (`public_base_url`, e.g., `https://oncue.example.com`) inside **`/admin` -> 站点设置** after first login rather than via environment variables. It is persisted in the active database (`instance_settings`) and automatically applied to email verification links, `/?invite=` team invitations, and `.ics` calendar URLs.

### Running Rescue CLI Commands & Upgrading

```bash
# View container logs
docker compose logs -f oncue

# Run CLI admin rescue commands inside the running container
docker compose exec oncue oncue admin grant @alice

# Upgrade prebuilt container without losing /data
docker compose pull && docker compose up -d

# Or rebuild from source after pulling repository updates
git pull
docker compose up -d --build
```

Pin a specific published tag with Compose:

```bash
ONCUE_IMAGE=u4e0a/oncue:v0.1.1 docker compose pull
ONCUE_IMAGE=u4e0a/oncue:v0.1.1 docker compose up -d
```

### Direct `docker build` / `docker run` (Without Compose)

```bash
docker build -t oncue:latest .

docker volume create oncue_data
docker run -d \
  --name oncue \
  --restart unless-stopped \
  -p 127.0.0.1:8000:8000 \
  -v oncue_data:/data \
  oncue:latest
```

If you prefer a host bind mount (e.g., `-v /srv/oncue/data:/data`) instead of a named Docker volume, ensure the host directory is writable by UID `1000` (`chown -R 1000:1000 /srv/oncue/data`) before starting the container.

---

## 2. Database Backends (SQLite / PostgreSQL / MySQL) & Backups

OnCue defaults to zero-config local **SQLite WAL** (`ONCUE_DATABASE_URL=""`), and also supports **PostgreSQL (`>= 14`)** and **MySQL (`>= 8.0`) / MariaDB (`>= 10.6`)** through `ONCUE_DATABASE_URL` (including LangGraph checkpoints stored in `lg_checkpoints` and `lg_checkpoint_writes`).

### Docker Compose Stacks for PostgreSQL & MySQL

The default Docker image installs `"core/backend[all]"` (`psycopg[binary]`, `psycopg_pool`, `pymysql`, and `boto3`), so PostgreSQL, MySQL, and S3/MinIO work out of the box.

> [!WARNING]
> Before running in production, override the default development passwords (`oncue_change_me` / `root_change_me`) via `ONCUE_PG_PASSWORD`, `ONCUE_MYSQL_PASSWORD`, and `ONCUE_MYSQL_ROOT_PASSWORD`.

```bash
# PostgreSQL 16 + OnCue
ONCUE_PG_PASSWORD=strong_password docker compose -f docker-compose.postgres.yml up -d --build

# MySQL 8.4 + OnCue
ONCUE_MYSQL_PASSWORD=strong_password ONCUE_MYSQL_ROOT_PASSWORD=root_pw docker compose -f docker-compose.mysql.yml up -d --build
```

For source installs in `.venv/`, install database drivers inside the project virtual environment:

```bash
./.venv/bin/python -m pip install -e "core/backend[databases]"
# Or individually: [postgres] / [mysql]
```

### Supported `ONCUE_DATABASE_URL` Formats & Pool Options

| Variable | Example / Default | Purpose |
| -------- | ----------------- | ------- |
| `ONCUE_DATABASE_URL` | `""` -> local SQLite; `postgresql://user:pass@host:5432/oncue`; `mysql://user:pass@host:3306/oncue?charset=utf8mb4` | Target storage & LangGraph checkpoint backend (`postgres://`, `postgresql+psycopg://`, `mysql+pymysql://`, `mariadb://` aliases supported; append `&ssl=true` or `&ssl_ca=/path/ca.pem` for MySQL TLS) |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | Connection pool cap per process for PostgreSQL / MySQL |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | Checkout wait timeout (seconds) |

Migrations run automatically at startup under an engine-native advisory lock (`pg_advisory_lock` on PostgreSQL, `GET_LOCK` on MySQL). Note that in-memory SSE event fanout assumes a single application worker unless paired with an external event bus, even though storage and LangGraph checkpoints support external databases.

### Backups by Engine

- **SQLite (Single-writer WAL)**: Keep **1 container replica**. Download consistent online snapshots from **`/admin` -> 站点设置** or `GET /api/v1/admin/backup` (uses `sqlite3.Connection.backup()`).
- **PostgreSQL**: Use `pg_dump` (`GET /api/v1/admin/backup` returns `400 SQLITE_BACKUP_ONLY` when running on PostgreSQL or MySQL):
  ```bash
  pg_dump "$ONCUE_DATABASE_URL" > oncue-backup.sql
  ```
- **MySQL / MariaDB**:
  ```bash
  mysqldump --single-transaction -h <host> -u <user> -p <database> > oncue-backup.sql
  ```

---

## 3. Task Attachment Storage (Local Filesystem / AWS S3 / MinIO)

Task cards support persistent file attachments (`POST /api/v1/tasks/{task_id}/attachments`, `GET /api/v1/attachments/{attachment_id}/download`, `DELETE /api/v1/attachments/{attachment_id}`), backed by `oncue.storage.blob` (`local` and `s3`). Metadata (`task_attachments`) lives in the configured SQL database while binary objects are stored on disk or in S3-compatible object storage via `boto3`.

### Docker Compose with MinIO

> [!WARNING]
> Always set strong `ONCUE_S3_ACCESS_KEY_ID` and `ONCUE_S3_SECRET_ACCESS_KEY` values rather than keeping the sample MinIO password (`oncue_minio_change_me`).

```bash
ONCUE_S3_ACCESS_KEY_ID=oncueadmin \
ONCUE_S3_SECRET_ACCESS_KEY=strong_minio_password \
docker compose -f docker-compose.minio.yml up -d --build
```

For source installs in `.venv/`, include the `s3` (or `all`) extra:

```bash
./.venv/bin/python -m pip install -e "core/backend[s3]"
```

### Blob & S3 Configuration Reference

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `ONCUE_BLOB_BACKEND` | `local` | Active blob storage backend (`local` filesystem or `s3` via `boto3`) |
| `ONCUE_BLOB_LOCAL_DIR` | `""` -> `<ONCUE_DATA_DIR>/blobs` | Local root directory used when `ONCUE_BLOB_BACKEND=local` |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` (`20 MiB`) | Single-file upload limit (`413 ATTACHMENT_TOO_LARGE` when exceeded) |
| `ONCUE_ATTACHMENT_MAX_PER_TASK` | `20` | Maximum number of attachments per task |
| `ONCUE_S3_ENDPOINT_URL` | `""` | Custom S3-compatible endpoint (e.g. `http://minio:9000`; leave empty for AWS S3) |
| `ONCUE_S3_PUBLIC_ENDPOINT_URL` | `""` | Optional browser-reachable endpoint used when signing `302` presigned URLs |
| `ONCUE_S3_BUCKET` | `""` | Target S3/MinIO bucket (required when `ONCUE_BLOB_BACKEND=s3`) |
| `ONCUE_S3_REGION` | `us-east-1` | Bucket region (`s3v4` signing) |
| `ONCUE_S3_ACCESS_KEY_ID` / `ONCUE_S3_SECRET_ACCESS_KEY` | `""` | Access credentials (optional on AWS IAM role / EC2 / ECS environments) |
| `ONCUE_S3_KEY_PREFIX` | `oncue` | Prefix prepended to keys (`<prefix>/tasks/<scope_hash>/YYYY/MM/<att_id>`) |
| `ONCUE_S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (`true` for MinIO/local gateways, `false` for AWS virtual-hosted buckets) |
| `ONCUE_S3_AUTO_CREATE_BUCKET` | `false` | Auto-creates missing bucket on startup via `head_bucket` / `create_bucket` |
| `ONCUE_S3_PRESIGN_DOWNLOAD` | `false` | If `false`, OnCue streams downloads with `nosniff`; if `true`, redirects `302` to a SigV4 presigned URL (requires bucket CORS for XHR/fetch downloads) |
| `ONCUE_S3_PRESIGN_TTL_SECONDS` | `300` | Presigned URL validity window in seconds |

> [!NOTE]
> When raising `ONCUE_ATTACHMENT_MAX_BYTES` above `20 MiB` behind Nginx, raise `client_max_body_size` in `/etc/nginx/conf.d/oncue.conf` to match.

---

## 4. Nginx Reverse Proxy (Production HTTPS + SSE)

Two OnCue requirements matter most behind Nginx:

1. **Disable proxy buffering on SSE streams (`text/event-stream`)**:
   OnCue pushes real-time notifications (`notification.created`), instance setting broadcasts (`instance.settings_updated`), task updates, and 15-second keepalive `: ping` comments over `GET /api/v1/me/events` and `GET /api/v1/scopes/{scope_id}/events`. Default Nginx `proxy_buffering on;` buffers small SSE chunks and drops idle connections after `60s`.
2. **Forward `X-Forwarded-Proto $scheme`**:
   OnCue inspects `X-Forwarded-Proto` (or `X-Forwarded-Ssl: on`) to mark `oncue_session` and `/admin`-scoped `oncue_admin_session` cookies as `Secure` when TLS terminates at the proxy.

Save as `/etc/nginx/conf.d/oncue.conf` (replace `oncue.example.com` and certificate paths with your own):

```nginx
upstream oncue_upstream {
    server 127.0.0.1:8000;
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name oncue.example.com;

    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name oncue.example.com;

    ssl_certificate     /etc/letsencrypt/live/oncue.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/oncue.example.com/privkey.pem;

    client_max_body_size 20m;

    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # Dedicated unbuffered block for Server-Sent Events (SSE)
    location ~ ^/api/v1/(me|scopes/.+)/events$ {
        proxy_pass http://oncue_upstream;
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        gzip off;

        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    # REST API (/api/v1/*), Admin API (/api/v1/admin/*), /healthz, /readyz & SPA routes (/, /admin)
    location / {
        proxy_pass http://oncue_upstream;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_read_timeout 120s;
    }
}
```

Validate and reload Nginx:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## 5. Caddy Reverse Proxy (Automatic HTTPS)

Caddy forwards `X-Forwarded-Proto` automatically, and `flush_interval -1` disables SSE response buffering:

```caddyfile
oncue.example.com {
    reverse_proxy 127.0.0.1:8000 {
        flush_interval -1
    }
}
```

---

## 6. Post-Deployment Verification Checklist

1. **First Admin Registration**: Open `https://oncue.example.com` and register the first user (automatically granted `is_instance_admin = true`, initialized with `personal/{user_id}` and `default` workspaces).
2. **Domain & Branding Sync (`/admin` -> `站点设置`)**:
   - Set **站点公开域名 (`public_base_url`)** to `https://oncue.example.com` so invitation links, email verification links, and `.ics` feeds use the public origin.
   - Optionally customize site title, subtitle (default: `团队协作与日程协调系统`), announcement banner, footer text, and default timezone.
3. **Verify HTTPS Cookie Flags & SSE**:
   - Open browser DevTools -> Network -> EventStream on `/api/v1/me/events` and confirm `: ping` frames arrive every ~15 seconds without disconnects.
   - Log in to `/admin` (step-up auth) and confirm `oncue_admin_session` includes `Path=/api/v1/admin`, `HttpOnly`, and `Secure`.
4. **Optional AI & SMTP Setup**:
   - Configure your OpenAI-compatible endpoint under `/admin` -> `AI 模型配置` and run **测试连接** / **获取模型列表**.
   - Configure and test SMTP before enabling required registration email verification.
5. **Public / Multi-Tenant Hardening Checklist**:
   - Set `ONCUE_TRUST_PROXY_HEADERS=true` when deployed behind Nginx or Caddy so rate limiters key on real client IPs rather than `127.0.0.1`.
   - Keep `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=false` on public instances to block SSRF on webhooks, federation bridges, and user BYOK endpoints.
   - Tune `ONCUE_INGEST_MAX_CHARS`, `ONCUE_PLAN_MAX_CHARS`, `ONCUE_INGEST_MAX_CHUNKS`, `ONCUE_PARSER_UPLOAD_MAX_BYTES`, `ONCUE_LLM_MAX_OUTPUT_TOKENS`, `ONCUE_AI_MAX_CONCURRENCY_PER_USER`, and `ONCUE_*_RATE_LIMIT_PER_MIN` in [`.env`](../../.env.example) (documented in [`configuration.md`](configuration.md)) to bound LLM cost amplification and request bursts.
