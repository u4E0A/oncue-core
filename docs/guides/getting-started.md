# Getting Started & Team Workflows

This guide walks through local setup inside an isolated environment, onboarding as a solo user or team, personal preferences (theme, language, work hours), optional LLM setup, and common troubleshooting.

---

## 1. Local Installation

### Prerequisites

- **Python** `>= 3.11` (3.12+ recommended)
- **Node.js** `>= 20` and `npm`

### Environment Setup (Project-Isolated)

OnCue keeps its Python environment in `.venv/` and local SQLite/blob data in `.data/`. Optional PostgreSQL, MySQL, S3/RustFS, and Redis drivers install inside `.venv/` via package extras (`[databases]`, `[s3]`, `[redis]`, `[all]`).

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

Open `http://127.0.0.1:8000` (health probes live at `/healthz` and `/readyz`, interactive OpenAPI docs at `/api/v1/docs`).

---

## 2. First-Run Onboarding & Team Invites

OnCue uses one unified account model for both solo use and teams:

1. **Create the first account**: On a fresh database, register with username, display name, email, password (`>= 6` characters), and time zone. The first registered user receives instance admin rights, a private personal workspace, and an initial default team workspace.
2. **Pre-assign future teammates (pending seats)**:
   - Open **Settings -> Workspaces & members** and add collaborators who have not signed up yet (for example, `Alex` with an optional alias).
   - Assign tasks to pending seats right away (marked **Not joined**).
3. **Invite collaborators and manage membership**:
   - Generate an invite link for the workspace or a specific pending seat (`/?invite=oc_inv_...`).
   - Opening the link previews the inviter, workspace name, and waiting task count. Registration binds link invites to the new account (`bound_user_id`) and sign-in preserves pending invites without auto-joining workspaces or auto-claiming pending seats; after signing in, confirm joining from the post-auth prompt or **Inbox** (bound link invites and targeted invites both appear there with pending task counts, without exposing raw invite codes) so the pending seat converts into your active account with all assigned tasks intact.
   - Outside-organization discovery and adds default to exact username matching (`exact_username`) and confirmation before joining (`confirm_always`), configurable under **Settings -> Account**.
   - Use **Organizations** to group multiple workspaces with shared member rosters, seat tracking, auditable admin access, and workspace adopt/detach transfers.
   - Workspace owners and admins can rename workspaces inline, inspect cross-workspace visibility rules, remove members, or leave non-personal workspaces from the same panel (the sole owner cannot leave until ownership is transferred).
4. **Password recovery**: If SMTP is configured in the admin console, users can reset forgotten passwords via email from the sign-in screen.

---

## 3. Themes, Language & Work Schedules

- **Appearance**: Switch between **Light**, **Dark**, and **System** appearance in **Settings -> Schedule preferences** or the account menu.
- **Language**: Choose **System**, **English**, or **简体中文** from the language switcher; OnCue respects browser preferences until you pick an explicit language.
- **Work hours & time zone**: Set your default schedule (`Standard (09:00–18:00)`, `Engineering (10:00–20:00)`, or `Custom hours`) and IANA time zone under **Settings -> Schedule preferences**. Personal preferences override workspace defaults so relative deadlines like `"tomorrow before work ends"` resolve against each member's own day.
- **Quiet hours & reminders**: Notifications falling inside quiet hours defer until the next work start. Repeated reminders for the same task respect your configured cooldown window (default `240` minutes).

---

## 4. Configuring Optional LLM Providers (BYOK)

Every core workflow—Quick Create, Timeline/Week/Board views, drag rescheduling, conflict impact previews, dependency unlocking, cross-team rebalancing, task attachments, webhooks, and MCP—works with **no LLM configured**.

To enable natural-language parsing, goal breakdown, and optional AI suggestions:

1. Open **Admin console (`/admin`) -> AI models** (or **Settings -> AI service** when per-user keys are enabled).
2. Enter the OpenAI-compatible **Base URL**, click **Fetch models** to populate the selector (or type a model ID manually), and enter your **API Key**:
   - **DeepSeek**: Base URL `https://api.deepseek.com/v1`, Model `deepseek-flash` (or `deepseek-v4-pro`).
   - **OpenAI**: Base URL `https://api.openai.com/v1`, Model `gpt-4o-mini` (or `gpt-4.1-mini`).
   - **Local Ollama**: Base URL `http://127.0.0.1:11434/v1`, Model `qwen2.5:14b`. Loopback hosts (`127.0.0.1`, `localhost`, `::1`) require no API key and are allowed by default for **admin or `.env` configuration**. User-level BYOK blocks loopback and private IPs unless `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=true`.
3. Optionally choose separate models for **Planning** and **Negotiation**.
4. Save and click **Test connection** (you can also test unsaved overrides before saving).

Instance-wide fallbacks can be set in `.env` (`ONCUE_LLM_BASE_URL`, `ONCUE_LLM_MODEL`, `ONCUE_LLM_API_KEY`). Values saved in the database take precedence over `.env`.

---

## 5. Daily Workspace Features & Shortcuts

- **Composer (`C`) & Quick Create**: When no LLM is configured, **Quick Create** opens directly for structured task entry. With an LLM configured, Composer supports Chinese, English, and Japanese text with IME composition protection, draft persistence across navigation, `@member` availability lookups, forwarded message sender/recipient switching, and batch progress with cancellation (cancelled or failed runs automatically refund daily AI quota).
- **Bilingual slash commands**: Works in any UI language:
  - `/assign` or `/安排` — direct assignment draft
  - `/private` or `/私事` — personal space task
  - `/notes` or `/纪要` — meeting notes extraction
  - `/plan` or `/规划` — break a goal into dependent tasks
  - `/batch` or `/批量` — chunked multi-message import
- **URL deep links**: Active navigation, calendar view, week offset, and open task drawer sync to URL query parameters (`?nav=`, `?view=`, `?week=`, `?task=`), supporting browser back/forward history and one-click task link copying.
- **Attachments & previews**: Upload files, paste screenshots directly from the clipboard, and preview safe raster images (`PNG`, `JPEG`, `WebP`, `GIF`) in a lightbox from the task drawer. `SVG` and `HTML` files always download as attachments to prevent XSS.
- **Notification Center & live sync**: The header bell aggregates schedule alerts, handoffs, cancellations, project fact edits, rebalance requests, and site announcements over live sync with automatic reconnect catch-up.
- **5-second undo (`⌘Z` / `Ctrl+Z`)**: Completing a task delays downstream unlock notifications for 5 seconds so accidental completions can be reversed cleanly.
- **Calendar subscription (`.ics`)**: Copy your read-only subscription URL (`GET /api/v1/me/calendar.ics`) from **Settings -> Developer** for Apple Calendar, Google Calendar, or Outlook.
- **Admin console (`/admin`)**: Step-up authenticated console for **Site settings** (public base URL, default locale, announcement banner, SQLite online backup), **Users** (with search and pagination), **AI models**, **Prompts** (versioning and rollback for all 8 system prompts), and **Audit logs**.
- **CLI rescue commands**: Recover admin access, reset passwords, or toggle registration policy from the shell (see [Configuration & CLI Reference](configuration.md#2-cli-reference-oncue)).

### Keyboard Shortcuts

| Keys | Action |
| ---- | ------ |
| `⌘K` / `Ctrl+K` | Open command palette & search |
| `C` | Focus Composer |
| `1` / `2` / `3` | Switch Timeline / 7-Day Week Grid / Status Board |
| `←` / `→` / `T` | Previous week / next week / current week |
| `J` / `K` | Move focus down / up across tasks |
| `Enter` / `Space` | Open task inspector for focused task |
| `L` | Lock or unlock task schedule |
| `E` | Toggle executable-only filter |
| `⌘Z` / `Ctrl+Z` | Undo recent completion (within 5s) |
| `?` | Open interactive demos & shortcut reference |
| `Esc` | Close active overlay or drawer |

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
| ------- | ----- | --- |
| AI Composer returns `503 LLM_NOT_CONFIGURED` | Neither database LLM settings nor `ONCUE_LLM_*` env vars are set | Configure an endpoint in **Admin console -> AI models**, or use **Quick Create** |
| User BYOK rejects `127.0.0.1` / LAN URL | Outbound SSRF protection blocks private hosts on user-supplied URLs | Configure local Ollama in **Admin console -> AI models** or `.env`, or set `ONCUE_ALLOW_PRIVATE_OUTBOUND_URLS=true` on trusted private networks |
| Connection test times out on a reasoning model | Slow upstream response or reasoning step exceeding timeout | Check outbound network reachability and confirm the endpoint URL and model ID |
| Browser serves stale frontend assets | `core/clients/web/dist` was not rebuilt after pulling changes | Run `npm --prefix core/clients/web run build` and restart `oncue serve` |
| SQLite lock error under concurrent writes | Another process holds `.data/oncue.db` | Ensure only one `oncue serve` process uses `.data/`, or switch to PostgreSQL / MySQL via `ONCUE_DATABASE_URL` |
| Resetting local development state | Need a clean local database | Stop `oncue serve` and delete `.data/` (`oncue.db`, `langgraph_checkpoints.db`, `blobs/`, `.secret_key`) |
