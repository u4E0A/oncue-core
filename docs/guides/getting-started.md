# Getting Started & Team Workflows

This guide covers setting up `oncue-core` locally inside an isolated environment, starting as a solo user, onboarding teammates with claimable member seats, configuring BYOK LLM providers, and troubleshooting common issues.

---

## 1. Local Installation

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended)
- **Node.js** `>= 20` and `npm`

### Environment Setup (Project-Isolated)

OnCue isolates its Python environment in `.venv/` and stores local SQLite/blob data in `.data/`. Optional PostgreSQL, MySQL, and S3/MinIO drivers install cleanly inside `.venv/` via package extras (`[databases]`, `[s3]`, `[all]`).

<details open>
<summary><b>macOS / Linux (bash / zsh)</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build

./.venv/bin/python -m oncue serve --host 127.0.0.1 --port 8000
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev,all]"

npm --prefix core/clients/web install
npm --prefix core/clients/web run build

.\.venv\Scripts\python.exe -m oncue serve --host 127.0.0.1 --port 8000
```

</details>

Open `http://127.0.0.1:8000` (probes are at `/healthz` and `/readyz`, OpenAPI Swagger UI at `/api/v1/docs`).

---

## 2. First-Run Solo Experience & Team Onboarding

OnCue uses one unified account model for both solo use and team collaboration:

1. **Create the First Account**: On a fresh database, register with username, display name, email, password (`>= 6` chars), and timezone. The first registered user receives instance admin rights, a private personal workspace `personal/{user_id}`, and an initial team workspace `default`.
2. **Pre-Assign Future Teammates (`待认领成员`)**:
   - Open **设置 -> 工作区与成员** and add collaborators who have not joined yet (for example, `阿杰` with optional alias `摄影师`).
   - Tasks can be assigned to `阿杰` right away (`未加入` badge).
3. **Invite Collaborators with Seat Claim**:
   - In **设置 -> 工作区与成员**, generate an invite link for the workspace or directly for a pending member seat (`/?invite=oc_inv_...`).
   - When the collaborator opens the link, OnCue shows the inviter, workspace name, and the count of tasks waiting on that seat.
   - Once they register or sign in, the pending seat converts atomically into an active account holding all assigned tasks and time blocks.

---

## 3. Work Schedules, Anchors & Quiet Hours

Configure personal working hours in **设置 -> 日程偏好**:

- **Presets**: `STANDARD_9_18` (`09:00–18:00`), `DEV_10_20` (`10:00–20:00`), or custom hours (`CUSTOM`).
- **Timezone**: Standard IANA timezone (e.g., `Asia/Shanghai`, `America/Los_Angeles`, `UTC`).
- **Precedence**: Personal preferences override the workspace default preset. A relative phrase such as `"tomorrow before work ends"` (`WORK_END`) resolves to `18:00` for `STANDARD_9_18` members and `20:00` for `DEV_10_20` members.
- **Quiet Hours & Cooldown**: Notifications falling inside quiet hours defer until the next work start. Repeated reminders for the same task respect per-user `cooldown_minutes` (default `240`).

---

## 4. Configuring BYOK LLM Providers

All deterministic workflows (quick create, Timeline/Week/Board views, drag rescheduling, ripple preview, dependency unlocking, cross-team rebalance, attachments, webhooks, MCP) run **offline with zero LLM configured**.

To enable natural-language parsing (`IngestGraph`), goal decomposition (`PlannerGraph`), and optional AI suggestions:

1. Open **管理控制台 (`/admin`) -> AI 模型配置** (or **设置 -> AI 模型服务** when user BYOK is permitted).
2. Enter **Base URL**, click **获取模型列表** (`POST /api/v1/.../llm-models`) to load models into the editable selector (or type a model name manually), and enter **API Key**:
   - **DeepSeek**: Base URL `https://api.deepseek.com`, Model `deepseek-flash` (or `deepseek-chat`).
   - **OpenAI**: Base URL `https://api.openai.com/v1`, Model `gpt-4o-mini` (or `gpt-4.1-mini`).
   - **Local Ollama**: Base URL `http://127.0.0.1:11434/v1`, Model `qwen2.5:14b` (API key optional for loopback hosts).
3. Optionally assign distinct models for `Planning` and `Negotiation`.
4. Save and run **测试连接** to verify connectivity before using the Composer.

Instance-wide fallbacks can also be supplied via `.env` (`ONCUE_LLM_BASE_URL`, `ONCUE_LLM_MODEL`, `ONCUE_LLM_API_KEY`). Values saved in the database override `.env` defaults.

---

## 5. Workspace Features & Keyboard Shortcuts

- **Composer (`C`)**: Auto-growing multilingual capture input (Chinese, English, Japanese, and mixed text) with CJK IME composition protection, slash commands (`/plan`, `/notes`, `/batch`, `/private`), `@member` availability strip, and pasted-DM perspective switching.
- **Notification Center Bell & SSE Sync**: Header bell popover collects schedule reminders, assignment/handoff updates, cancellation notices, fact semantic updates, rebalance requests, and platform notices with instant SSE synchronization.
- **5-Second Undo Window (`⌘Z` / `Ctrl+Z`)**: Completing a task delays downstream unlock notifications for 5 seconds; undoing within that window cancels queued unlock alerts.
- **Calendar Subscription (`.ics`)**: Copy your personal read-only calendar feed URL (`GET /api/v1/me/calendar.ics`) from **设置 -> 开发者** for Apple Calendar, Google Calendar, or Outlook.
- **Admin Console (`/admin`)**: Step-up authenticated console for **站点设置** (`public_base_url`, announcement banners, platform notification broadcasts, default timezone, SQLite online hot backup), **Prompt 策略** (inspect, edit, test, and roll back all 8 system prompts), and **用户** management.
- **CLI Rescue Tools (`oncue admin`)**: Recover admin access, reset passwords, toggle registration modes, or toggle email verification directly from the server shell (see [README.md](../../README.md#3-cli-commands-oncue)).

### Keyboard Shortcuts

| Keys | Action |
| ---- | ------ |
| `⌘K` / `Ctrl+K` | Open command palette & search |
| `C` | Focus Composer |
| `1` / `2` / `3` | Switch Timeline / 7-Day Week Grid / Status Board |
| `←` / `→` / `T` | Previous week / next week / current week |
| `J` / `K` | Move focus down / up across tasks |
| `Enter` / `Space` | Open Inspector Drawer for focused task |
| `L` | Lock or unlock task schedule |
| `E` | Toggle executable-only filter |
| `⌘Z` / `Ctrl+Z` | Undo recent completion (within 5s) |
| `?` | Open interactive demos & shortcut reference |
| `Esc` | Close active overlay or drawer |

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
| ------- | ----- | --- |
| AI Composer returns `503 LLM_NOT_CONFIGURED` | Neither DB LLM settings nor `ONCUE_LLM_*` env vars are configured | Configure an endpoint in **管理控制台 -> AI 模型配置** or use deterministic **快速直建** |
| Reasoning model connection test times out | Network latency or slow model thinking burst | Verify outbound network access and upstream endpoint URL |
| Browser serves stale frontend assets | `core/clients/web/dist` was not rebuilt after pulling changes | Run `npm --prefix core/clients/web run build` and restart `oncue serve` |
| SQLite lock error under concurrent writes | Another process holds a write lock on `.data/oncue.db` | Ensure only one `oncue serve` process accesses `.data/`, or switch to PostgreSQL / MySQL via `ONCUE_DATABASE_URL` |
| Resetting local development state | Need a clean database | Stop `oncue serve` and delete `.data/` (`oncue.db`, `langgraph_checkpoints.db`, `blobs/`, `.secret_key`) |
