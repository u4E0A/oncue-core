<div align="center">

# OnCue

**开源动态任务备忘与确定性排期协调系统（`oncue-core`）**  
*默认保持安静；仅在前置阻塞解除、日程冲突或需要人工确认时发出提示（Cue）。*

[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-OpenAPI%203.1-009688?logo=fastapi&logoColor=white)](core/backend/oncue/api/app.py)
[![LangGraph](https://img.shields.io/badge/LangGraph-Durable%20Interrupts-1C3C3C)](core/backend/oncue/orchestrator/ingest_graph.py)
[![React 19](https://img.shields.io/badge/React-19%20%2B%20Motion-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![DB: SQLite · PostgreSQL · MySQL](https://img.shields.io/badge/DB-SQLite%20%C2%B7%20PostgreSQL%20%C2%B7%20MySQL-003B57)](docs/guides/deployment.md#2-database-backends-sqlite--postgresql--mysql--backups)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[English](README.md) · **简体中文**

</div>

---

## OnCue 生态结构

- **`oncue-core`**（本仓库，Apache-2.0）：独立运行的后端服务（FastAPI、LangGraph 编排器、SQLite/PostgreSQL/MySQL 持久化、本地与 S3 对象存储、MCP Server）与 React 19 Web 工作台。开箱独立运行，无默认配额限制。
- **[`oncue-client`](https://github.com/u4E0A/oncue-client)**（Apache-2.0）：基于 Flutter 的跨平台原生客户端（Android、iOS、Windows、macOS），可连接任意自部署或托管 OnCue 服务器。
- **可选商业扩展**（[`extensions/README.md`](extensions/README.md)）：通过 `oncue.extensions.commercial` Python SPI 在核心仓库外独立挂载的商业扩展能力，无需修改开源核心代码。

---

## 设计思路

团队任务往往起源于群聊消息、转发私聊和会议纪要，但落进排期时常常退回到手工抄入日历或口头追进度。传统的 AI 待办工具在多人协作中常因为身份归属错误、时间换算偏差或跨团队信息泄露而不可用。

OnCue 将语义抽取与确定性排期清晰隔离：

- **纯 Python 确定性内核**：领域层严格约束 Unicode 视觉宽度预算（标题 `<= 30` 视觉单位 ≈ `15` 汉字或 `30` 英文字符）、多语种 4 场景视角映射、同姓/同名歧义收敛、带时区作息锚点换算、DAG 成环检查与硬 AND 汇合解锁、拓扑涟漪余量试算、脱敏忙闲雷达、免打扰与冷却抑制，以及 5 秒撤销防抖窗。
- **受控 LangGraph 编排**：`IngestGraph`、`PlannerGraph`、`NegotiationGraph` 三张状态图支持中断人工核对与断点恢复，Prompt 策略在数据库版本化管理并支持后台热更新与回滚。
- **生产代码严格零 Mock**：未配置任何模型时，所有确定性能力（建卡、时间轴/周视图/看板、拖拽改期、涟漪试算、跨团腾挪、附件、SSE/Webhook/MCP）均可离线运行；调用 AI 端点会返回 `503 LLM_NOT_CONFIGURED`。

---

## 核心能力

- **四要素任务卡片与双向溯源**：标题动词开头且 `<= 30` 视觉单位，最多 3 条执行步骤（每条 `<= 50` 单位），支持 `指定时间 / 本周弹性 / 待定` 三种时间模式、前置依赖、关联项目资料及录入拆解对照确认。
- **多语种视角对齐与防歧义**：支持中/英/日文及混合输入，LLM 输出结构化 `assignee_relation` 与 `flex_window_end`，领域内核结合成员花名册、原文证据及同姓/同名冲突检查兜底。
- **工作区权限治理、直接拒绝与协商**：支持 `OWNER / ADMIN / MEMBER` 角色及 `FLAT`（平级协作）/ `HIERARCHICAL`（上下级）策略 preset，区分直接拒绝（`decline`）与自然语言协商（`/api/v1/tasks/{id}/negotiations/parse`），并在快速创建和协商弹窗中提供双层推荐（离线忙闲与高频理由卡片 + 可选 AI 定制建议）。
- **个人全局排期与两阶段跨团保密腾挪**：团队任务默认`可协商`，可一键切换`已锁定`。成员忙闲雷达剥离 `scope_id`、工作区名与任务标题；跨团队时段冲突通过 `RebalanceTransaction` 两阶段顺延/转派/拒绝协商解决，且不向团队 A 泄露团队 B 详情。
- **三档工作区隔离与指针引用项目资料**：支持 `SHARED`（共享）、`SCOPED`（隔离流转与继承公共资料）和 `FEDERATED`（契约桥接）。任务关联 `CanonicalFact` ID，仅更新内容时自动同步，修改语义说明时标记待核对。
- **任务附件管理（本地目录 / AWS S3 / MinIO）**：支持上传、列表查看、安全光栅图预览与下载；强制 `X-Content-Type-Options: nosniff` 与 RFC 5987 文件名头，支持单文件大小上限、单任务数量上限及 S3 SigV4 预签名重定向下载。
- **持久化通知中心与纯异步 SSE 同步**：顶栏铃铛聚合日程提醒、指派转派、任务取消、资料变更、跨团协商与平台公告，支持分类筛选与全部已读；配置变更与通知通过 `/api/v1/me/events` `"*"` SSE 实时同步。
- **实例管理控制台（`/admin`）**：独立二次验证后台，支持站点公开域名（`public_base_url`）、公告横幅与通知推送、默认时区、服务商模型列表拉取、全部 8 组系统 Prompt 版本管理与回滚、SQLite 在线热备份，以及在扩展启用 `billing_enabled=true` 时动态挂载计费面板。
- **开放接口与扩展底座**：版本化 REST API（`/api/v1/*`）、OpenAPI 3.1（`/api/v1/docs`）、RFC 7807 `application/problem+json`、`ETag` / `If-Match` 乐观锁、`Idempotency-Key` 幂等键、HMAC-SHA256 出站 Webhook、`.ics` 日历订阅、内置 MCP Server（stdio + HTTP JSON-RPC）与 8 组 Python `importlib.metadata` SPI。

---

## 架构概览

`oncue-core` 将开源运行时放在 `core/` 下，同时通过 [`extensions/README.md`](extensions/README.md) 与 `oncue.extensions.commercial` SPI 对外暴露商业扩展挂载契约。

```mermaid
flowchart TB
    Web["core/clients/web<br/>React 19 · 按需代码分割 · TanStack Query · Motion"]
    Client["原生客户端与外部集成<br/>oncue-client · Webhooks · 契约桥 · MCP · 8 组 Python SPI"]
    API["core/backend/oncue/api/<br/>FastAPI 网关 · Principal 鉴权 · RFC 7807 · SSE · MCP"]
    Orch["core/backend/oncue/orchestrator/<br/>LangGraph: IngestGraph · PlannerGraph · NegotiationGraph"]
    Domain["core/backend/oncue/domain/<br/>纯 Python 内核 · 12 动作 FSM · DAG · 雷达 · 涟漪 · Commercial SPI"]
    Infra["core/backend/oncue/infra/<br/>SQL (SQLite · PostgreSQL · MySQL) · SQLCheckpointer · Local/S3 Blobs · Fernet · LLM"]

    Web -->|"REST / SSE"| API
    Client -->|"REST / SSE / MCP / SPI"| API
    API -->|"确定性操作"| Domain
    API -->|"AI 抽取 / 规划 / 协商"| Orch
    Orch -->|"领域服务与工具"| Domain
    Infra -.->|"端口实现（UnitOfWork / BlobStorage / LLMProvider / Cipher）"| API
    Infra -.->|"检查点与模型调用"| Orch
```

[`core/backend/tests/test_architecture_boundaries.py`](core/backend/tests/test_architecture_boundaries.py) 在每次测试运行时通过 AST 扫描校验单向依赖边界：`domain/` 不得引入 FastAPI、LangGraph、LLM SDK 或数据库驱动，`orchestrator/` 不得直连数据库或 HTTP 对象。

| 状态图 | 职责范围 | 人工断点 | 持久化 |
| ----- | ----- | ----- | ----- |
| [`IngestGraph`](core/backend/oncue/orchestrator/ingest_graph.py) | 按需检索、大文本分片提取（`>2000` 字）、`domain.reconcile()` 校验收敛 | `review_mode` / `staging_inbox` | `SQLCheckpointer`（`interrupt()`） |
| [`PlannerGraph`](core/backend/oncue/orchestrator/planner_graph.py) | 目标分解 -> `verify_conflicts` -> `fix_conflicts`（最多 3 轮） | `planner_dag` | `SQLCheckpointer`（`interrupt()`） |
| [`NegotiationGraph`](core/backend/oncue/orchestrator/negotiation_graph.py) | 成员雷达 + 涟漪试算 -> 跨团隐私方案协商 | `negotiation_options`（`defer`/`handoff`/`decline`/`replan`） | `SQLCheckpointer`（`Command(resume=...)`） |

---

## 快速开始

### 前置要求

- **Python** `>= 3.11`（推荐 3.12+，严格隔离在项目目录 `.venv/` 内）
- **Node.js** `>= 20` 与 `npm`

### 1. 源码安装、构建与启动

<details open>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

# 在项目本地 .venv 中安装后端及全部可选驱动与开发依赖
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev,all]"

# 构建前端生产静态资源（由 oncue serve 统一托管）
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# 启动服务（默认 http://127.0.0.1:8000）
.\.venv\Scripts\python.exe -m oncue serve
```

</details>

<details>
<summary><b>macOS / Linux（bash / zsh）</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

# 在项目本地 .venv 中安装后端及全部可选驱动与开发依赖
python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"

# 构建前端生产静态资源
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# 启动服务（默认 http://127.0.0.1:8000）
./.venv/bin/python -m oncue serve
```

</details>

*（若仅需最小 SQLite + 本地磁盘运行，可只安装 `"core/backend"`；按需可选 `[databases]`、`[postgres]`、`[mysql]`、`[s3]` 或 `[all]`。）*

访问 `http://127.0.0.1:8000`。首次运行时系统会引导注册首个管理员账号，并自动创建 `personal/{user_id}` 个人空间与 `default` 团队工作区。

### 2. Docker Compose 部署

```bash
# 默认 SQLite WAL 单容器运行
docker compose up -d --build
curl -s http://127.0.0.1:8000/readyz

# 可选 PostgreSQL / MySQL / MinIO 组合（生产部署请先修改默认密码环境变量）
ONCUE_PG_PASSWORD=strong_password docker compose -f docker-compose.postgres.yml up -d --build
ONCUE_MYSQL_PASSWORD=strong_password ONCUE_MYSQL_ROOT_PASSWORD=root_pw docker compose -f docker-compose.mysql.yml up -d --build
ONCUE_S3_ACCESS_KEY_ID=oncueadmin ONCUE_S3_SECRET_ACCESS_KEY=strong_minio_pw docker compose -f docker-compose.minio.yml up -d --build
```

Nginx / Caddy HTTPS 与无缓冲 SSE 配置、PostgreSQL/MySQL 备份以及 S3/MinIO 对象存储详情请参见 [容器部署与反向代理指南](docs/guides/deployment.md)。

### 3. CLI 命令行工具（`oncue`）

```bash
oncue serve [--host 127.0.0.1] [--port 8000]   # 启动 HTTP + SSE + Web UI + MCP 服务
oncue mcp [--token oc_pat_...]                # 启动 stdio MCP Server
oncue admin grant|revoke <user>               # 授予 / 撤销系统管理员权限
oncue admin enable|disable <user>             # 启用 / 禁用账号
oncue admin verify-email <user>               # 手动标记邮箱已验证
oncue admin reset-password <user>             # 重置密码并注销已登录会话
oncue admin registration open|invite_only|closed
oncue admin email-verification on|off
```

### 4. 前端热更新开发模式（可选）

在一个终端运行 `oncue serve`（`:8000`），另一终端运行：

```bash
npm --prefix core/clients/web run dev
```

浏览器访问 `http://127.0.0.1:5173`。

---

## BYOK 模型接入与推理模型支持

你可以通过 `.env` 设置全局兜底模型，或在站点后台 `/admin` 与个人设置中配置 OpenAI 兼容端点：

| 服务商 | Base URL 示例 | 常见模型示例 | 说明 |
| ------ | ------------- | ------------ | ---- |
| **DeepSeek** | `https://api.deepseek.com` | `deepseek-flash`、`deepseek-chat` | 自动处理推理模型 `reasoning_content` 与 `json_schema` 兜底回退 |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`、`gpt-4.1-mini` | 支持按 `抽取 / 规划 / 协商` 分别指定模型 |
| **Ollama（本地）** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`、`llama3.1` | 回环地址（`127.0.0.1` / `localhost` / `::1`）无需填写 API Key |
| **OpenRouter / vLLM** | 对应兼容地址 | 服务商模型 ID | 标准 Chat Completions 与工具/Schema 输出 |

数据库中的 API Key 与 Webhook 密钥使用 Fernet 加密存储（`ONCUE_SECRET_KEY`，未配置时首次启动会在 `.data/.secret_key` 自动生成 `0600` 密钥文件）。

---

## 环境变量参考

复制 [`.env.example`](.env.example) 为 `.env` 即可按需覆盖配置。完整定义位于 [`core/backend/oncue/infra/config.py`](core/backend/oncue/infra/config.py)：

| 变量名 | 默认值 | 说明 |
| ------ | ------ | ---- |
| `ONCUE_DATA_DIR` | `.data` | 本地状态目录（`oncue.db`、`langgraph_checkpoints.db`、`blobs/`、`.secret_key`） |
| `ONCUE_SQLITE_FILENAME` | `oncue.db` | SQLite 主数据库文件名 |
| `ONCUE_CHECKPOINTS_FILENAME` | `langgraph_checkpoints.db` | LangGraph `SqliteSaver` 检查点文件名 |
| `ONCUE_DATABASE_URL` | `""` | 数据库连接串（`sqlite:///...`、`postgresql://...`、`mysql://...`；留空为本地 SQLite） |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | PostgreSQL / MySQL 连接池大小 |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | PostgreSQL / MySQL 连接获取超时（秒） |
| `ONCUE_HOST` | `127.0.0.1` | 服务监听地址 |
| `ONCUE_PORT` | `8000` | 服务监听端口 |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | 默认系统与注册 IANA 时区 |
| `ONCUE_SECRET_KEY` | *（自动生成）* | Fernet 加密密钥 |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | CORS 允许来源（逗号分隔） |
| `ONCUE_ADMIN_ENABLED` | `true` | 是否启用 `/admin` 与 `/api/v1/admin/*` |
| `ONCUE_ADMIN_SESSION_TTL_MINUTES` | `30` | `/admin` 二次验证 Cookie 有效期（分钟，`5`–`480`） |
| `ONCUE_LLM_BASE_URL` | `""` | 可选全局大模型 Base URL |
| `ONCUE_LLM_API_KEY` | `""` | 可选全局大模型 API Key |
| `ONCUE_LLM_MODEL` | `""` | 可选全局默认抽取模型 |
| `ONCUE_LLM_PLANNING_MODEL` | `""` | 可选 `PlannerGraph` 模型 |
| `ONCUE_LLM_NEGOTIATION_MODEL` | `""` | 可选 `NegotiationGraph` 模型 |
| `ONCUE_STATIC_DIST_DIR` | `""` | 前端静态构建目录路径（Docker 内默认 `/app/web-dist`） |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | 社区版默认不启用每日配额拦截 |
| `ONCUE_COMMERCIAL_EXTENSIONS_ENABLED` | `true` | 是否加载 `oncue.extensions.commercial` 注册扩展 |
| `ONCUE_BLOB_BACKEND` | `local` | 附件存储后端（`local` 或 `s3`） |
| `ONCUE_BLOB_LOCAL_DIR` | `""` -> `<ONCUE_DATA_DIR>/blobs` | 本地附件存储根目录 |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` (`20 MiB`) | 单附件大小上限（`1024`–`536870912`） |
| `ONCUE_ATTACHMENT_MAX_PER_TASK` | `20` | 单任务附件数量上限（`1`–`200`） |
| `ONCUE_S3_ENDPOINT_URL` | `""` | 自定义 S3 端点（MinIO/R2 等；AWS S3 留空） |
| `ONCUE_S3_PUBLIC_ENDPOINT_URL` | `""` | 签名 `302` 预签名下载链接时使用的公网可访问端点 |
| `ONCUE_S3_BUCKET` | `""` | 目标存储桶名称（`ONCUE_BLOB_BACKEND=s3` 必填） |
| `ONCUE_S3_REGION` | `us-east-1` | 桶区域（SigV4 签名） |
| `ONCUE_S3_ACCESS_KEY_ID` / `ONCUE_S3_SECRET_ACCESS_KEY` | `""` | S3 凭证（IAM Role 环境可留空） |
| `ONCUE_S3_KEY_PREFIX` | `oncue` | 对象 Key 前缀 |
| `ONCUE_S3_FORCE_PATH_STYLE` | `true` | 路径风格访问（MinIO `true`，AWS 虚拟主机 `false`） |
| `ONCUE_S3_PRESIGN_DOWNLOAD` | `false` | 由后端流式代理（`false`）或 `302` 重定向至预签名 URL（`true`） |
| `ONCUE_S3_PRESIGN_TTL_SECONDS` | `300` | 预签名链接有效期（秒，`30`–`3600`） |
| `ONCUE_S3_AUTO_CREATE_BUCKET` | `false` | 启动时存储桶不存在则自动创建 |

---

## 开放接口、MCP 与插件速览

服务启动后可访问交互式 Swagger 文档 `http://127.0.0.1:8000/api/v1/docs` 与 OpenAPI 3.1 JSON `/api/v1/openapi.json`。

### 内置 MCP Server（`oncue mcp` 或 `/api/v1/mcp`）

在前端 **设置 -> 开发者** 生成个人 `oc_pat_*` 令牌后，可在 MCP 客户端中配置（路径请替换为本机仓库路径）：

```json
{
  "mcpServers": {
    "oncue": {
      "command": "<path-to-oncue-core>/.venv/Scripts/python.exe",
      "args": ["-m", "oncue", "mcp", "--token", "oc_pat_your_token"],
      "cwd": "<path-to-oncue-core>"
    }
  }
}
```

### Python 插件扩展点（8 组 SPI）

插件包可在自身 `pyproject.toml` 通过标准 `importlib.metadata` entry points 注册，无需修改核心代码：

`oncue.adapters.channel`、`oncue.adapters.llm`、`oncue.adapters.calendar`、`oncue.parsers.ingest`、`oncue.hooks.domain`、`oncue.storage.backend`、`oncue.storage.blob` 与 `oncue.extensions.commercial`。

详见 [Python 插件与适配器开发指南](docs/guides/plugin-development.md) 与 [`extensions/README.md`](extensions/README.md)。

---

## 测试与质量门禁

```powershell
# 后端 lint、严格类型检查与离线测试套件
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy --config-file core\backend\pyproject.toml core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm and not live_db and not live_s3" -v

# 前端类型检查、Vitest 单测与生产构建
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

真实 LLM / 外部数据库 / S3 联调测试标记（`live_llm`、`live_db`、`live_s3`）用法见 [CONTRIBUTING.md](CONTRIBUTING.md#optional-live-integration-markers)。

---

## 文档导航

完整目录位于 [docs/README.md](docs/README.md)：

- **开发与部署指南**：
  - [快速入门与团队协作](docs/guides/getting-started.md)
  - [容器部署与反向代理指南](docs/guides/deployment.md)
  - [系统架构、状态机与确定性内核](docs/guides/architecture.md)
  - [REST API、SSE、Webhooks 与 MCP 指南](docs/guides/api-and-integrations.md)
  - [Python 插件与适配器开发（SPI）](docs/guides/plugin-development.md)
  - [商业扩展 SPI 说明（extensions/）](extensions/README.md)
- **历史设计规格（Phase 1 归档参考）**：
  - [docs/specs/spec.md](docs/specs/spec.md) · [extensibility-and-api.md](docs/specs/extensibility-and-api.md) · [hci-and-frontend.md](docs/specs/hci-and-frontend.md) · [engineering-and-testing.md](docs/specs/engineering-and-testing.md) · [prototypes/oncue_ref.html](docs/prototypes/oncue_ref.html)

---

## 演进路线

- **当前版本（`v0.1.0`）**：Open-Core 目录布局（`core/` + `oncue.extensions.commercial` SPI）、单人/多人统一账号（`ACTIVE`/`SHADOW`）、SQLite / PostgreSQL / MySQL 与原生 `SQLCheckpointer`、本地与 `boto3` S3/MinIO 任务附件、LangGraph 三图编排（含推理模型适配与模型发现）、工作区权限与直接拒绝/协商/双层推荐、通知中心 + SSE 广播、React 19 代码分割 SPA + `GestureCoach`、Webhooks/ICS/MCP 及 8 组 Python SPI。
- **后续规划**：多进程分布式 SSE 事件总线、飞书/Slack/Discord 官方通道适配器、Google Calendar/CalDAV 双向同步适配器，以及基于 `/api/v1/openapi.json` 的多语言客户端 SDK。

---

## 参与贡献与安全

- 提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)。
- 安全漏洞请通过 [SECURITY.md](SECURITY.md) 指引使用 GitHub Private Vulnerability Reporting 私密提交。

## 许可证

基于 [Apache License 2.0](LICENSE) 开源发布。
