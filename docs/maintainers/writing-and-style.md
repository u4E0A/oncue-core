# Documentation, Copy & Style Guide

This guide defines the writing standards, audience separation rules, and cross-client UI terminology for OnCue public repositories (`oncue-core` and `oncue-client`).

---

## 1. Document Audience Layers

| Surface | Target Reader | Primary Goal | What Does NOT Belong Here |
| ------- | ------------- | ------------ | ------------------------- |
| `README.md` / `README.zh-CN.md` | First-time visitors deciding whether to try or star OnCue | Explain what OnCue solves in 20 seconds, show real UI, get them running cleanly | Full 50+ row env tables, raw state-machine specs, internal symbol names, marketing buzzwords |
| GitHub Releases | Existing users & upgraders | Highlight new value, fixed bugs, breaking/upgrade notes, downloads, SHA-256 verification | Static download-only blurbs or raw module dumps |
| `docs/guides/` | Self-hosters, operators, contributors, integrators | Complete configuration tables, Docker/Nginx/Caddy setup, API/MCP/SPI specs | Duplicated copy already inside `README` |
| `docs/maintainers/` | Maintainers & reviewers | Release SOPs, copy & terminology standards | — |
| `docs/specs/` | Historians / deep core contributors | Frozen Phase 1 baseline design context | Active API contracts (link to `docs/guides/` instead) |

---

## 2. High-Star Open-Source README Structure

Target **120–180 lines** for landing `README.md` / `README.zh-CN.md`:

1. **Hero Header**: Centered logo/title, one clear sentence describing what OnCue does, live badges (CI, Latest Release, License, Runtime), and clean navigation links (Quick Start · Docs · Native Client · Language).
2. **Visual Showcase (Screenshot / GIF)**: Show the actual workspace (light/dark `<picture>` tags) directly beneath the hero header. Never leave broken image links.
3. **Why OnCue?**: 3–5 outcome-first bullets explaining the problems solved (no jargon walls).
4. **Key Features**: Scannable bullets phrased around user outcomes rather than implementation mechanics.
5. **Quick Start**: Fastest path first (Docker Compose one-liner for `oncue-core`; Download table for `oncue-client`), then collapsible local source steps. Offload exhaustive `ONCUE_*` tables to [`docs/guides/configuration.md`](../guides/configuration.md).
6. **Ecosystem & Documentation**: Short index pointing to detailed guides.
7. **Contributing & License**: Brief test commands, governance links, Apache-2.0 badge.

---

## 3. Tone: Avoiding Both "AI Marketing Fluff" and "Internal Spec Dumps"

OnCue targets a **calm, direct, mature open-source engineering tone**.

| Anti-Pattern | What to Avoid | Recommended Copy |
| ------------ | ------------- | ---------------- |
| **Marketing / AI fluff** | "Revolutionary AI-powered one-stop scheduling workspace with effortless seamless synergy" / "X—turning Y into Z without W" | "Turn chat messages and notes into structured tasks with conflict checks. Deterministic by default, with optional AI parsing." |
| **Mixed-language UI labels in EN docs** | "Open `Settings -> 工作区与成员` and click `获取模型列表`" | "Open **Settings -> Workspaces & members** and click **Fetch models**." |
| **Personification / cutesy tone** | "哎呀出错啦！别担心，再想想~ / 猜你想派" | "操作未完成，请重试 / 建议负责人" |
| **Spec/code dump in README** | "Deterministic domain kernel enforces `self_composer`, `pasted_dm_to_me`, `CanonicalFact`, `RebalanceTransaction`, and `SQLCheckpointer`" | "Cross-team rebalance resolves overlapping time slots without exposing private project details across teams." |
| **Wall-of-text UI helper copy** | 3-sentence instructional paragraphs next to buttons or inside empty states | One short, clear sentence explaining the next action or state. |

---

## 4. Cross-Platform UI Terminology (Web & Flutter)

Keep terminology identical across Web (`core/clients/web`) and native apps (`oncue-client`):

| Concept | Standard Chinese | Standard English | Avoid Mixing |
| ------- | ---------------- | ---------------- | ------------ |
| Team workspace | `工作区` | Workspace | 空间 / 项目组 |
| Private space | `个人空间` | Personal Space | `personal/*` (except technical views), 私人区 |
| Pending action queue | `待处理` | Inbox / Pending | 收件箱 / 待办队列 (keep consistent per route) |
| Flexible weekly tasks | `本周弹性任务` | Flexible This Week | 弹性队列 / 待排期 |
| Shared fact records | `项目资料` | Project Facts | 权威事实 / `CanonicalFact` |
| Schedule lock states | `可协商` / `已锁定` | Negotiable / Locked | `NEGOTIABLE` / `HARD_LOCK` |
| Task decline vs. negotiate | `直接拒绝` / `提交协商` | Decline / Propose Change | 退回 / 拒绝协调 |
| Live now line | `此刻 HH:mm` | Now HH:mm | 当前时刻 |
| Notification center | `通知中心` | Notification Center | 消息盒 |

---

## 5. Internal Terms -> User-Facing Language

Do **not** expose internal engineering terms in ordinary user views, general error messages, or the landing README. Technical terms are permitted inside `/admin`, developer token settings, API guides, and `docs/guides/` / `docs/maintainers/`.

| Internal Term | Use for End Users Instead | Permitted Places |
| ------------- | ------------------------- | ---------------- |
| `SHADOW` member | `未激活成员` / `待认领席位` | Backend code, API docs, `getting-started.md` |
| `SPI` | `插件扩展` / `扩展机制` | `plugin-development.md`, `extensions/README.md` |
| `WAL` | *(omit in UI; say local database)* | `deployment.md`, architecture docs |
| `Ripple` / `ripple-preview` | `联动冲突检查` / `排期影响预览` | Code, `architecture.md` |
| `Idempotency` / `If-Match` | `防重复提交` / `并发保存冲突` | API/integration docs |
| `SSE` / `Last-Event-ID` | `实时同步` / `断线补拉` | `api-and-integrations.md`, `oncue-client/docs/push-architecture.md` |
| `WorkManager` / Foreground Service | `后台同步` | Native Android settings description only if user-toggled, `oncue-client/docs/push-architecture.md` |
| `Deep Link` | `应用内跳转链接` / `快捷打开` | `oncue-client/docs/push-architecture.md`, setup/installer notes |
| `BYOK` | `自定义模型密钥` / `连接自有模型` | Config/getting-started docs |

---

## 6. Screenshot & Visual Asset Guidelines

- Store bilingual Web UI screenshots under `oncue-core/docs/assets/{en,zh-CN}/` and native client screenshots under `oncue-client/docs/screenshots/{desktop,android}/{en,zh-CN}/` (and `ios/{en,zh-CN}/` when added).
- Use realistic, neutral synthetic team schedules (no personal real emails, domains, keys, or placeholder "Lorem ipsum").
- Capture both light and dark themes when possible (for example, Web assets under `oncue-core/docs/assets/{en,zh-CN}/` are `workspace-timeline-{light,dark}.png` and `workspace-{week,board,inbox}.png`) and embed matching-language screenshots in `README.md` (`en/`) and `README.zh-CN.md` (`zh-CN/`), using GitHub `<picture>` markup for light/dark hero pairs:

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/workspace-timeline-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/en/workspace-timeline-light.png" />
  <img alt="OnCue workspace timeline" src="docs/assets/en/workspace-timeline-light.png" width="880" />
</picture>
```
