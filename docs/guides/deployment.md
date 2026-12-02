# Container Deployment & Reverse Proxy Guide (Docker / Nginx / Caddy)

OnCue is packaged for single-node self-hosting as one unified process (`oncue serve`) combining the FastAPI HTTP/SSE/MCP server, LangGraph checkpoint runtime, SQLite WAL storage, and the prebuilt React 19 SPA.

---

## 1. Docker Compose Quick Start (Recommended)

The repository root includes [`Dockerfile`](../../Dockerfile), [`.dockerignore`](../../.dockerignore), and [`docker-compose.yml`](../../docker-compose.yml).

### Multi-Stage Image Layout

1. **`web-builder` (`node:20-slim`)**: Installs dependencies via `npm ci` and compiles [`core/clients/web`](../../core/clients/web) into static production assets (`vite build`).
2. **`runtime` (`python:3.12-slim`)**: Installs [`core/backend`](../../core/backend) (`oncue` CLI + package migrations), copies built frontend assets to `/app/web-dist` (`ONCUE_STATIC_DIST_DIR=/app/web-dist`), creates non-root user `oncue` (`UID 1000`), and stores persistent state under `/data` (`ONCUE_DATA_DIR=/data`).

### Build & Start

```bash
git clone <your-fork-or-repo-url> OnCue
cd OnCue

# Build image and start in detached mode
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

By default [`docker-compose.yml`](../../docker-compose.yml) binds `127.0.0.1:8000:8000` so OnCue is only exposed locally to Nginx or Caddy on the same host. If you want direct LAN access without a reverse proxy, change the port mapping in `docker-compose.yml` to `"8000:8000"`.

### Environment Variables in Containers

Copy [`.env.example`](../../.env.example) to `.env`, edit values, and uncomment `env_file: [.env]` in [`docker-compose.yml`](../../docker-compose.yml) (or set variables directly under `environment:`):

| Variable | Container Default | Purpose |
| -------- | ----------------- | ------- |
| `ONCUE_DATA_DIR` | `/data` | Directory holding `oncue.db`, `langgraph_checkpoints.db`, and `.secret_key` |
| `ONCUE_STATIC_DIST_DIR` | `/app/web-dist` | Prebuilt Vite SPA directory served at `/` |
| `ONCUE_HOST` | `0.0.0.0` | Listen address inside container |
| `ONCUE_PORT` | `8000` | Listen port inside container |
| `ONCUE_SECRET_KEY` | *(auto-generated in `/data/.secret_key`)* | Fernet key for stored BYOK LLM API keys & webhook secrets |
| `ONCUE_ADMIN_ENABLED` | `true` | Enables `/admin` and `/api/v1/admin/*` routes |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | Default clock & initial registration IANA timezone |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | Keeps community/self-hosted mode unlimited by default |
| `ONCUE_LLM_BASE_URL` / `ONCUE_LLM_API_KEY` / `ONCUE_LLM_MODEL` | `""` | Optional instance-wide fallback OpenAI-compatible LLM settings |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Additional cross-origin allowlist (only needed when SPA is hosted separately) |

> [!IMPORTANT]
> Configure your public domain URL (`public_base_url`, e.g., `https://oncue.example.com`) inside **`/admin` -> 站点设置** after first login rather than via environment variables. It is persisted in SQLite (`instance_settings`) and automatically applied to email verification links, `/?invite=` team invitations, and `.ics` calendar URLs.

### Running Rescue CLI Commands & Upgrading

```bash
# View container logs
docker compose logs -f oncue

# Run CLI admin rescue commands inside the running container
docker compose exec oncue oncue admin grant @alice

# Upgrade to latest code without losing /data
git pull
docker compose up -d --build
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

## 2. Persistence, Replicas & WAL-Safe Backups

- **Single-writer SQLite WAL rule**: OnCue uses SQLite WAL + FTS5 (`oncue.db`) and `SqliteSaver` (`langgraph_checkpoints.db`). Always run **exact 1 replica** (`replicas: 1`) for a given `/data` directory.
- **Online hot backup**: Never copy `.db` files naively while writes are in flight without their `-wal` journal. Instead:
  - Download a consistent snapshot directly from **`/admin` -> 站点设置 -> 下载数据库热备份**, or
  - Call `GET /api/v1/admin/backup` with an authenticated admin step-up session (uses Python `sqlite3.Connection.backup()` safely online).

---

## 3. Nginx Reverse Proxy (Production HTTPS + SSE)

Two OnCue requirements matter most behind Nginx:

1. **Disable proxy buffering on SSE streams (`text/event-stream`)**:
   OnCue pushes real-time notifications (`notification.created`), instance setting broadcasts (`instance.settings_updated`), task updates, and 15-second keepalive `: ping` comments over `GET /api/v1/me/events` and `GET /api/v1/scopes/{scope_id}/events`. Default Nginx `proxy_buffering on;` buffers small SSE chunks and drops idle connections after `60s`.
2. **Forward `X-Forwarded-Proto $scheme`**:
   OnCue's `is_https_request()` helper inspects `X-Forwarded-Proto` (or `X-Forwarded-Ssl: on`) to automatically mark `oncue_session` and `/admin`-scoped `oncue_admin_session` cookies as `Secure` when TLS terminates at the proxy.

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

    # Common proxy headers (required for Secure cookie auto-detection and host logging)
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

> [!TIP]
> Ensure HTTP `GET /api/v1/me/events` returns `Content-Type: text/event-stream` and `Cache-Control: no-cache`, and verify `Set-Cookie: ...; HttpOnly; SameSite=Lax; Secure` in browser DevTools after logging in over HTTPS.

---

## 4. Caddy Reverse Proxy (Automatic HTTPS)

If you use [Caddy](https://caddyserver.com/) for automatic Let's Encrypt TLS certificates, Caddy passes `X-Forwarded-Proto` automatically and `flush_interval -1` prevents SSE buffering:

```caddyfile
oncue.example.com {
    reverse_proxy 127.0.0.1:8000 {
        flush_interval -1
    }
}
```

---

## 5. Post-Deployment Verification Checklist

1. **First Admin Registration**: Visit `https://oncue.example.com`, register the first user (automatically granted `is_instance_admin = true` and initialized with `personal/{user_id}` and `default` workspaces).
2. **Domain & Branding Sync (`/admin` -> `站点设置`)**:
   - Set **站点公开域名 (`public_base_url`)** to `https://oncue.example.com` so invitation URLs, email verification links, and `.ics` subscriptions point to the canonical origin.
   - Optionally customize `site_name`, `site_subtitle` (default: `团队协作与日程协调系统`), announcement banner, footer text, and default timezone.
3. **Verify HTTPS Cookie Flags & SSE**:
   - Open browser DevTools -> Network -> EventStream on `/api/v1/me/events` and confirm periodic `: ping` frames arrive every ~15 seconds without disconnects.
   - Log in to `/admin` (step-up auth) and verify `oncue_admin_session` carries `Path=/api/v1/admin`, `HttpOnly`, and `Secure`.
4. **Optional AI & SMTP Setup**:
   - Configure your OpenAI-compatible endpoint under `/admin` -> `AI 模型配置` and click **测试连接** / **获取模型列表** (deterministic quick-create, two-tier instant recommendation chips, ripple preview, and rebalance workflows remain 100% functional even without LLM keys).
   - Configure SMTP before toggling **强制邮箱验证**.
