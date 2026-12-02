# Getting Started & Team Workflows

This guide walks through setting up OnCue locally inside an isolated environment, starting as a solo user, upgrading smoothly to multi-user collaboration via `SHADOW` seats and invites, configuring BYOK models, and troubleshooting common issues.

---

## 1. Local Installation

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended)
- **Node.js** `>= 20` and `npm`

### Environment Setup (Project-Isolated)

OnCue stores its Python virtual environment in `.venv/` and, by default, runtime SQLite databases in `.data/` (optional PostgreSQL/MySQL backends install via `[databases]` / `[postgres]` / `[mysql]` extras cleanly inside `.venv/`). Nothing is installed globally.

<details open>
<summary><b>macOS / Linux</b></summary>

```bash
git clone <your-fork-or-repo-url> OnCue
cd OnCue

python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build

./.venv/bin/python -m oncue serve --host 127.0.0.1 --port 8000
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
git clone <your-fork-or-repo-url> OnCue
cd OnCue

python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build

.\.venv\Scripts\python.exe -m oncue serve --host 127.0.0.1 --port 8000
```

</details>

Open `http://127.0.0.1:8000` (check `/healthz` or `/readyz` for readiness probes, or `/api/v1/docs` for Swagger UI).

---

## 2. First-Run Solo Experience & Smooth Team Onboarding

OnCue uses a **single unified account architecture**—you do not switch between "single-user mode" and "multi-user mode":

1. **Create Your Account**: On first visit, register with username, display name, password (`>= 6` chars), and timezone. OnCue creates:
   - Your private personal scope `personal/{user_id}` (strictly visible only to your session or `oc_pat_*`).
   - An initial team workspace `default`.
2. **Pre-Assign Future Teammates (`SHADOW` Seats)**:
   - Open **Settings -> Scopes & Privacy (`空间成员与隐私边界`)** and add unboarded collaborators (e.g., `阿杰` with alias `摄影师`).
   - Assign tasks to `阿杰` immediately (`未关联账号` badge appears cleanly; you control them until they join).
3. **Invite Collaborators with Atomic Takeover (`SHADOW -> ACTIVE`)**:
   - In **Settings -> Scopes & Privacy**, generate an invite link for either the workspace or a specific `SHADOW` seat (`http://127.0.0.1:8000/?invite=oc_inv_...`).
   - When your teammate opens the link, OnCue previews the inviter, workspace name, and the exact count of pending tasks attached to that seat before they register or sign in.
   - Upon registration/login, the `SHADOW` seat transitions atomically to `ACTIVE`, carrying over all tasks, time blocks, and aliases.

---

## 3. Work Schedules, Anchors & Quiet Hours

Configure your working hours in **Settings -> Schedule & Preferences**:

- **Presets**: `STANDARD_9_18` (`09:00–18:00`), `DEV_10_20` (`10:00–20:00`), or `CUSTOM` start/end minutes.
- **Timezone**: Standard IANA name (e.g., `Asia/Shanghai`, `America/Los_Angeles`, `UTC`).
- **Precedence**: Personal `UserPreferences` always override the workspace `default_work_preset`. When a message states `"tomorrow before work ends"` (`anchor_date` + `WORK_END`), OnCue resolves `18:00` for `STANDARD_9_18` members and `20:00` for `DEV_10_20` members.
- **Quiet Hours & Cooldown**: Notifications triggered during `quiet_start_min..quiet_end_min` automatically defer until next day `WORK_START`. Repeated cues for the same task obey the per-user `cooldown_minutes` (default `240`).

---

## 4. Configuring BYOK LLM Providers

All deterministic features (quick create, timeline, 7-day drag/resize, ripple simulation, dependency unlocking, cross-team rebalance, webhooks, MCP) operate **100% offline with zero LLM configured**.

To enable natural-language parsing (`IngestGraph`) and goal decomposition (`PlannerGraph`):

1. Open **Admin -> AI Model Configuration (`/admin`)** or personal **Settings -> AI Model Service** (when BYOK is enabled).
2. Fill in **Base URL**, click **获取模型列表** (`POST /api/v1/.../llm-models`) to fetch provider models into the editable dropdown (or enter model names manually if the provider does not expose `/models`), and provide **API Key**:
   - **DeepSeek**: Base URL `https://api.deepseek.com`, Model `deepseek-flash` (or `deepseek-chat`).
   - **OpenAI**: Base URL `https://api.openai.com/v1`, Model `gpt-4o-mini` (or `gpt-4.1-mini`).
   - **Local Ollama**: Base URL `http://127.0.0.1:11434/v1`, Model `qwen2.5:14b` (API Key optional for loopback hosts).
3. Optionally assign distinct models for `Planning` and `Negotiation` roles.
4. Click **Save** and **Test Connection** to verify live latency before using Composer.

Alternatively, provide instance-wide fallback values via `.env` (`ONCUE_LLM_BASE_URL`, `ONCUE_LLM_MODEL`, `ONCUE_LLM_API_KEY`). Database-configured values take precedence over `.env` defaults.

---

## 5. Interactive UI Highlights & Keyboard Shortcuts

- **Composer (`C`)**: Auto-growing multilingual capture bar (Chinese, English, Japanese, and mixed text) with CJK IME `isComposing` protection, `/plan` · `/notes` · `/batch` · `/private` command menu, `@member` autocomplete + 150ms sanitized radar bar, and automatic 1-line perspective bar when pasting unattributed DMs containing `"你"` / `"you"` / `"あなた"`.
- **Global Notification Center Bell & Pure SSE Sync**: Top-bar bell popover collects schedule notifications (due-soon cues, task assignments/handoffs, fact semantic updates, rebalance requests), platform announcements, and security notices with unread tracking, category tabs, detail inspection, one-click mark-all-read, and real-time `"*"` SSE broadcast synchronization across workspace and `/admin`.
- **Admin Prompt Strategy (`/admin` -> `Prompt 策略`)**: Step-up authenticated instance admins can inspect all 8 LangGraph & suggestion system prompt templates, insert declared `{{variables}}`, publish versioned overrides with hot-reload, or roll back any prompt to a historical version or the built-in multilingual default.
- **Site Settings, Broadcasts & SQLite Hot Backup (`/admin` -> `站点设置`)**: Configure custom domain (`public_base_url` — automatically applied to email verification, team invite links, and `.ics` calendar feed URLs; `Secure` cookies activate automatically behind HTTPS / `X-Forwarded-Proto: https`), site title/subtitle, announcement banner (with optional `notify_users_on_banner` notification push), standalone platform notifications, footer/ICP details, default registration timezone, and download consistent WAL-safe SQLite snapshots (`GET /api/v1/admin/backup`) without stopping the server. Quota enforcement defaults to disabled (`ONCUE_QUOTA_ENFORCEMENT_ENABLED=false`) while commercial plans & payment channels integrate outside `core/` via `oncue.extensions.commercial`. See [Container Deployment & Reverse Proxy](deployment.md) for Docker Compose and Nginx/Caddy TLS setup.
- **7-Day Week Grid (`2`)**: Drag task blocks (15-min snap), resize bottom edge, pause 200ms to preview downstream ripple cascades, or click any empty hour slot to create. Visual **animated `GestureCoach`** cards demonstrate key gestures and automatically replay if repeated unsuccessful drags occur.
- **5-Second Undo Toast (`Ctrl+Z` / `⌘Z`)**: Completing a task buffers downstream `READY` notifications for a 5-second grace window; undoing within 5 seconds cancels outbound cues cleanly.
- **Calendar Subscription**: Copy your read-only `.ics` feed URL from **Settings -> Developer** (`GET /api/v1/me/calendar.ics`) to subscribe in Apple Calendar, Google Calendar, or Outlook.

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
| ------- | ----- | --- |
| AI Composer returns `503 LLM_NOT_CONFIGURED` | Neither per-user DB config nor `ONCUE_LLM_*` env vars are set | Configure a real endpoint in **Settings -> AI Model Service** or use deterministic **Quick Create** |
| External LLM test times out on reasoning model | Default timeout too tight for slow thinking bursts | Ensure updated provider (`30s` test / `60s` structured output timeouts) and valid network egress |
| Browser shows stale frontend assets | `core/clients/web/dist` was not rebuilt after pull | Run `npm --prefix core/clients/web run build` and restart `oncue serve` |
| SQLite lock error under heavy local writes | Concurrent process without WAL busy timeout | OnCue configures `WAL` + `busy_timeout = 5000`; verify only one `oncue serve` process writes to `.data/` |
| Resetting all local state | Clean slate needed for fresh test | Stop server and remove `.data/` directory (`oncue.db`, `langgraph_checkpoints.db`, `.secret_key`) |
