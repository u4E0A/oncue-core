# Container Deployment & Reverse Proxy Guide (Docker / Nginx / Caddy)

OnCue packages the FastAPI HTTP/SSE/MCP server, LangGraph checkpoint runtime, multi-database drivers (`sqlite` / `postgresql` / `mysql`), attachment storage (`local` / `s3`), and prebuilt React 19 SPA into one runnable container (`oncue serve`).

---

## 1. Docker Compose Quick Start (Recommended)

The repository root provides [`Dockerfile`](../../Dockerfile), [`.dockerignore`](../../.dockerignore), [`docker-compose.yml`](../../docker-compose.yml), and optional Compose files for PostgreSQL, MySQL, RustFS, and Redis multi-instance deployments.

### Multi-Stage Image Layout

1. **`web-builder` (`node:22-slim` with `--platform=$BUILDPLATFORM`)**: Installs dependencies via `npm ci` and builds [`core/clients/web`](../../core/clients/web) into static assets (`vite build`) natively on the build host.
2. **`runtime` (`python:3.12-slim`)**: Installs [`core/backend`](../../core/backend) (`ONCUE_EXTRAS=all` by default, including PostgreSQL, MySQL, `boto3`, and `redis`), copies built frontend assets to `/app/web-dist` (`ONCUE_STATIC_DIST_DIR=/app/web-dist`), runs as non-root `oncue` (`UID 1000`), and persists state under `/data` (`ONCUE_DATA_DIR=/data`).

### Prebuilt Container Images (Docker Hub & GHCR)

On every tagged release (`v*`), GitHub Actions builds and publishes multi-architecture images (`linux/amd64` and `linux/arm64`) to both registries:

- **Docker Hub**: `u4e0a/oncue`
- **GitHub Container Registry**: `ghcr.io/u4e0a/oncue`

Published tags stay aligned with the GitHub Release tag (for example, releasing `v0.4.0` publishes `:v0.4.0`, `:0.4.0`, `:0.4`, and `:latest`, while pre-release tags such as `v0.4.0-rc.1` omit floating aliases).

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
docker pull u4e0a/oncue:v0.4.0
# Or pull from GHCR: docker pull ghcr.io/u4e0a/oncue:v0.4.0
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
{"status":"ready","storage_backend":"sqlite","coordination_mode":"memory","redis_healthy":true,"initialized":false}
```

### Container Port Binding

By default [`docker-compose.yml`](../../docker-compose.yml) binds `127.0.0.1:8000:8000` so OnCue is only exposed locally to Nginx or Caddy on the same host. For direct LAN access without a reverse proxy, change the port mapping in `docker-compose.yml` to `"8000:8000"`.

### Container-Specific Defaults

Copy [`.env.example`](../../.env.example) to `.env`, edit values, and uncomment `env_file: [.env]` in [`docker-compose.yml`](../../docker-compose.yml). The table below lists only container-specific overrides; see [Configuration & CLI Reference](configuration.md) for the complete `ONCUE_*` reference.

| Variable | Container Default | Notes |
| -------- | ----------------- | ----- |
| `ONCUE_DATA_DIR` | `/data` | Stores `.secret_key`, local SQLite files, and local attachment blobs |
| `ONCUE_STATIC_DIST_DIR` | `/app/web-dist` | Prebuilt Vite SPA directory served at `/` |
| `ONCUE_HOST` | `0.0.0.0` | Listen address inside container |
| `ONCUE_PORT` | `8000` | Listen port inside container |
| `ONCUE_DEFAULT_LOCALE` | `en` | Initial instance locale fallback (`en` or `zh-CN`) |
| `ONCUE_TRUST_PROXY_HEADERS` | `false` | Set `true` behind Nginx or Caddy so rate limits use real client IPs |

> [!IMPORTANT]
> Configure your public domain (`public_base_url`, e.g., `https://oncue.example.com`) under **Admin console (`/admin`) -> Site settings** after first sign-in. It is stored in the active database and applied to email verification links, password-reset links, team invite URLs, and `.ics` calendar feeds.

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
ONCUE_IMAGE=u4e0a/oncue:v0.4.0 docker compose pull
ONCUE_IMAGE=u4e0a/oncue:v0.4.0 docker compose up -d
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

The default Docker image installs `"core/backend[all]"` (`psycopg[binary]`, `psycopg_pool`, `pymysql`, `boto3`, and `redis`), so PostgreSQL, MySQL, S3/RustFS, and Redis work out of the box.

> [!WARNING]
> Before running in production, override the default development passwords (`oncue_change_me` / `root_change_me`) via `ONCUE_PG_PASSWORD`, `ONCUE_MYSQL_PASSWORD`, and `ONCUE_MYSQL_ROOT_PASSWORD`.

```bash
# PostgreSQL 16 + OnCue (append --build to compile from local source)
ONCUE_PG_PASSWORD=strong_password docker compose -f docker-compose.postgres.yml pull
ONCUE_PG_PASSWORD=strong_password docker compose -f docker-compose.postgres.yml up -d

# MySQL 8.4 + OnCue (append --build to compile from local source)
ONCUE_MYSQL_PASSWORD=strong_password ONCUE_MYSQL_ROOT_PASSWORD=root_pw docker compose -f docker-compose.mysql.yml pull
ONCUE_MYSQL_PASSWORD=strong_password ONCUE_MYSQL_ROOT_PASSWORD=root_pw docker compose -f docker-compose.mysql.yml up -d
```

For source installs in `.venv/`, install database drivers inside the project virtual environment:

```bash
./.venv/bin/python -m pip install -e "core/backend[databases]"
# Or individually: [postgres] / [mysql]
```

Supported `ONCUE_DATABASE_URL` schemes include `sqlite:///`, `postgresql://` (`postgres://`, `postgresql+psycopg://`), and `mysql://` (`mysql+pymysql://`, `mariadb://`; append `&ssl=true` or `&ssl_ca=/path/ca.pem` for MySQL TLS). Pool tuning flags (`ONCUE_DATABASE_POOL_SIZE`, `ONCUE_DATABASE_POOL_TIMEOUT`) are documented in [Configuration & CLI Reference](configuration.md#database-backends-sqlite--postgresql--mysql).

Migrations run automatically at startup under an engine-native advisory lock (`pg_advisory_lock` on PostgreSQL, `GET_LOCK` on MySQL). By default OnCue uses in-memory SSE fanout and rate limits suitable for a single worker process; for multi-instance deployments, enable Redis coordination as described below.

### Optional Redis Multi-Instance Deployment

Setting `ONCUE_REDIS_URL` switches OnCue from single-process memory mode to multi-instance coordination (`coordination_mode: "redis"`). In this mode:

- **PostgreSQL or MySQL + S3 required**: Startup rejects `sqlite` (file locking and `-shm` visibility) and `local` attachment storage (cross-node file visibility and cleanup races).
- **Shared runtime state**: AI run records persist in the `ai_runs` SQL table, `DELETE /api/v1/runs/{run_id}` broadcasts cancellation signals via Redis, and SSE revocation events disconnect affected streams across every replica.
- **No silent fallback**: If Redis becomes unreachable after explicit opt-in, `/readyz` reports `"redis_healthy": false` and coordination-backed operations return `503 COORDINATION_UNAVAILABLE`.

Use [`docker-compose.redis.yml`](../../docker-compose.redis.yml) to launch PostgreSQL, RustFS (S3), Redis, and two OnCue replicas behind your reverse proxy:

```bash
# Generate once and share across all replicas (do not rotate without re-encrypting stored secrets):
ONCUE_SECRET_KEY="$(python3 -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())')" \
ONCUE_PG_PASSWORD=strong_pg_pw \
ONCUE_S3_ACCESS_KEY_ID=oncueadmin \
ONCUE_S3_SECRET_ACCESS_KEY=strong_s3_pw \
docker compose -f docker-compose.redis.yml up -d --scale oncue=2
```

Verify readiness (`coordination_mode` and `redis_healthy`) on each node via `GET /readyz`.

### Backups by Engine

- **SQLite (Single-writer WAL)**: Keep **1 container replica**. Download consistent online snapshots from **Admin console -> Site settings** or `GET /api/v1/admin/backup` (uses `sqlite3.Connection.backup()`).
- **PostgreSQL**: Use `pg_dump` (`GET /api/v1/admin/backup` returns `400 SQLITE_BACKUP_ONLY` when running on PostgreSQL or MySQL):
  ```bash
  pg_dump "$ONCUE_DATABASE_URL" > oncue-backup.sql
  ```
- **MySQL / MariaDB**:
  ```bash
  mysqldump --single-transaction -h <host> -u <user> -p <database> > oncue-backup.sql
  ```

---

## 3. Task Attachment Storage (Local Filesystem / AWS S3 / RustFS)

Task cards support persistent file attachments (`POST /api/v1/tasks/{task_id}/attachments`, `GET /api/v1/attachments/{attachment_id}/download`, `DELETE /api/v1/attachments/{attachment_id}`), backed by `oncue.storage.blob` (`local` and `s3`). Metadata (`task_attachments`) lives in the configured SQL database while binary objects are stored on disk or in S3-compatible object storage via `boto3`.

### Docker Compose with RustFS

> [!WARNING]
> Always set strong `ONCUE_S3_ACCESS_KEY_ID` and `ONCUE_S3_SECRET_ACCESS_KEY` values rather than keeping the sample RustFS password (`oncue_rustfs_change_me`).

```bash
ONCUE_S3_ACCESS_KEY_ID=oncueadmin \
ONCUE_S3_SECRET_ACCESS_KEY=strong_rustfs_password \
docker compose -f docker-compose.rustfs.yml pull
ONCUE_S3_ACCESS_KEY_ID=oncueadmin \
ONCUE_S3_SECRET_ACCESS_KEY=strong_rustfs_password \
docker compose -f docker-compose.rustfs.yml up -d
```

For source installs in `.venv/`, include the `s3` (or `all`) extra:

```bash
./.venv/bin/python -m pip install -e "core/backend[s3]"
```

Configure `ONCUE_BLOB_BACKEND=s3`, bucket, credentials, path style, and presigned download settings as listed in [Configuration & CLI Reference](configuration.md#task-attachments--s3--rustfs-storage).

> [!NOTE]
> `rustfs/rustfs` runs as non-root `rustfs` (`10001:10001`). Docker named volumes inherit this ownership automatically; if you switch to a host bind mount for `/data`, run `chown -R 10001:10001 <host-dir>` first. When raising `ONCUE_ATTACHMENT_MAX_BYTES` above `20 MiB` behind Nginx, raise `client_max_body_size` in `/etc/nginx/conf.d/oncue.conf` to match. When enabling `ONCUE_S3_PRESIGN_DOWNLOAD=true`, configure bucket CORS for browser XHR/fetch downloads.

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
    # Note: proxy_set_header in a location block overrides server-level directives,
    # so repeat Host and X-Forwarded-* headers inside both location blocks.
    location ~ ^/api/v1/(me|scopes/.+)/events$ {
        proxy_pass http://oncue_upstream;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection        "";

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
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection        "";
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
2. **Domain & branding sync (`Admin console -> Site settings`)**:
   - Set **Public base URL (`public_base_url`)** to `https://oncue.example.com` so invitation links, email verification links, password-reset emails, and `.ics` feeds use the public origin.
   - Optionally customize site title, default locale (`default_locale`: `en` or `zh-CN`), site subtitle (unmodified built-in defaults follow active locale: `Team scheduling and coordination` in `en`, `团队协作与日程协调系统` in `zh-CN`), announcement banner, footer text, and default time zone.
3. **Verify HTTPS cookie flags & SSE**:
   - Open browser DevTools -> Network -> EventStream on `/api/v1/me/events` and confirm `: ping` frames arrive every ~15 seconds without disconnects.
   - Log in to `/admin` (step-up auth) and confirm `oncue_admin_session` includes `Path=/api/v1/admin`, `HttpOnly`, and `Secure`.
4. **Optional AI & SMTP setup**:
   - Configure your OpenAI-compatible endpoint under **Admin console -> AI models** and click **Fetch models** / **Test connection**.
   - Configure and test SMTP (supports STARTTLS and implicit `SMTP_SSL` on port `465`) before enabling required email verification or self-service password reset.
5. **Public / multi-tenant hardening checklist**:
   - Set `ONCUE_TRUST_PROXY_HEADERS=true` when deployed behind Nginx or Caddy so rate limiters key on real client IPs rather than `127.0.0.1`.
   - Keep `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=false` on public instances to block SSRF on webhooks, federation bridges, and user BYOK endpoints.
   - Tune input, chunk, concurrency, and rate-limit variables in `.env` (documented in [`configuration.md`](configuration.md)) to bound LLM cost amplification and request bursts.
