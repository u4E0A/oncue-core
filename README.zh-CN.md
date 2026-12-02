<div align="center">

# OnCue

**开源 AI 原生多人动态备忘与确定性排期协调引擎**  
*平时保持安静隐身；仅在前置阻塞解除、日程发生冲突或需要人类拍板时精准发出提示（Cue）。*

[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-OpenAPI%203.1-009688?logo=fastapi&logoColor=white)](core/backend/oncue/api/app.py)
[![LangGraph](https://img.shields.io/badge/LangGraph-Durable%20Interrupts-1C3C3C)](core/backend/oncue/orchestrator/ingest_graph.py)
[![React 19](https://img.shields.io/badge/React-19%20%2B%20Motion-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![SQLite WAL/FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-003B57?logo=sqlite&logoColor=white)](core/backend/oncue/infra/sqlite/migrations/0001_init.sql)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[English](README.md) · **简体中文**

</div>

---

## 目录

- [为什么需要 OnCue](#为什么需要-oncue)
- [核心能力](#核心能力)
- [架构概览](#架构概览)
- [快速开始](#快速开始)
- [BYOK 大模型接入与推理模型支持](#byok-大模型接入与推理模型支持)
- [环境变量参考](#环境变量参考)
- [开放接口、MCP 与插件速览](#开放接口mcp-与插件速览)
- [测试与质量门禁](#测试与质量门禁)
- [文档导航](#文档导航)
- [演进路线](#演进路线)
- [参与贡献与安全](#参与贡献与安全)
- [许可证](#许可证)

---

## 为什么需要 OnCue

团队日常协作常常发生在群聊、转发私聊和冗长会议纪要中，但任务跟进与时间协调往往退回到手工复制进日历或维护沉重的项目表。传统的 AI 待办工具在真实多人团队中容易在三个边界上失效：

1. **身份视角与时间语义幻觉**：把私聊粘贴里的 `"你"`、群里的同姓称呼（如 `"老王"`）交给模型瞎猜，或者把研发人员（`10:00–20:00`）的 `"下班前"` 猜成 `18:00`，会直接破坏协作信任。
2. **跨团队隐私越权**：协作者只想知道你某个时段是否有空，而不应看到你的个人私事（`personal/`）或其他保密项目的内部任务细节（`SCOPED` / `FEDERATED`）。
3. **生产环境 Mock 降级与黑盒打分**：模型未配置或失败时悄悄用关键词规则伪造拆解结果，或用黑盒分值静默改期，会让团队状态不可预测。

OnCue 采用 **神经符号（Neuro-Symbolic）多语种分层架构**，将 **语义理解（约 20%）** 与 **确定性协调（约 80%）** 彻底解耦：

- **LangGraph 多语种语义引擎与可配置策略**：通过 Schema-First 语义契约（`assignee_relation`、`flex_window_end`、跨语种 `detected_intent` 自动分流与按需 `tool_requests` 归档检索回路）原生支持中/英/日及混合语种；全部系统 Prompt 存储在数据库版本化表（`prompt_templates`）中，支持管理员在 `/admin`「Prompt 策略」面板热修改与一键回滚。
- **纯 Python 领域内核死守全部硬不变量**：Unicode 东亚视觉宽度预算（标题 `<= 30` 视觉单位 ≈ `15` 汉字或 `30` 英文字符）、Schema-First 成员归因与原文接地防幻觉、4 场景多语种视角矩阵、同姓/同名歧义收敛、带时区作息锚点换算、DAG 成环强检与硬 AND 解锁、拓扑涟漪余量试算、脱敏忙闲雷达及 5 秒撤销防抖窗。
- **生产代码严格零 Mock**：未配置真实 BYOK 大模型时，全部确定性能力（建卡、依赖、拖拽改期、涟漪试算、跨团两阶段腾挪、SSE/Webhook/MCP）100% 离线可用，AI 端点确定性返回 `503 LLM_NOT_CONFIGURED`。

---

## 核心能力

### 1. 多语种四要素微卡片与原文双向溯源 Review
所有任务统一约束为 3 秒可扫读的四要素微卡片（保持用户输入语种输出，动词开头标题 `<= 30` 视觉单位 ≈ `15` 汉字或 `30` 英文字符，`<= 3` 条清单项 `<= 50` 视觉单位）。日常输入免前置二次规划、通过按需 `tool_requests` 检索归档；长文与批量导入（`batch` / `>2000` 字符）经 `IngestGraph` 分片提取后进入 `ReviewPanel` / `StagingModal` 对照。

### 2. Schema-First 跨语种身份归因、Prompt 策略库与作息锚点换算
- **4 场景视角硬矩阵**（`self_composer`、`im_dm`、`pasted_dm_to_me`、`pasted_dm_from_me`、`group_chat`）：支持中文（`你/我`）、英文（`you/I`）、日文（`あなた/私`）视角胶囊与 `PerspectiveMeta` 确定性映射。
- **Schema-First 语义边界 + 同姓/同名与外部人防线**：不再依赖脆弱的中文硬编码正则，由 LLM 输出显式 `assignee_relation`（`self` / `addressee` / `delegated_member` / `outsider` / `ambiguous`）与 `flex_window_end`，`domain/` 内核核验花名册白名单、原文接地证据、同姓（如 `王伟`/`王磊` 遇 `小王`）与重名（如 `Alex Chen`/`Alex Kim` 遇 `Alex`）冲突并强制收敛为 `UNASSIGNED`。
- **数据库版本化 Prompt、模型发现与站点运营控制台（`/admin`）**：管理员可在后台查看占位符变量、在线发布全部 8 类系统 Prompt 的新版本并回滚或恢复系统内置默认值；支持实时拉取服务商模型列表（`POST /api/v1/admin/settings/llm-models`、`POST /api/v1/me/llm-config/models`，兼容 `/models` 与 `/v1/models` 并在失败时保留手动填写）；同时支持在「站点设置」中配置站点名称、公开域名、全站公告（可选同步向全站推送站内通知）、独立推送站内通知（`POST /api/v1/admin/notifications/broadcast`）、备案信息、默认时区与一键 SQLite 在线热备份。社区核心默认关闭配额限制（`ONCUE_QUOTA_ENFORCEMENT_ENABLED=false`），付费计划与支付渠道可通过 Open-Core 商业扩展 SPI（`oncue.extensions.commercial`）在核心仓库外独立挂载。
- **团队权限分级（平级 / 上下级）、直接拒绝、自然语言协商与双层智能推荐**：团队空间支持 `OWNER > ADMIN > MEMBER` 三级角色体系与「平级协作（`FLAT`）/ 上下级权责（`HIERARCHICAL`）」策略预设及三项细粒度开关（`allow_subordinate_direct_decline`、`allow_member_assign_others`、`allow_subordinate_cancel_superior_task`）。**直接拒绝（`decline`）**与**一段话讨价还价协商（`POST /tasks/{id}/negotiations/*`）**严格分离；同时在「快速直建」、直接拒绝理由与协商弹窗内提供**双层智能推荐**：Layer 1 离线零 Token 秒出基于雷达空闲窗口/成员负载/高频理由的候选胶囊（点击一键填充全套表单），配置大模型后可按需点击 Layer 2 生成上下文定制方案（`/suggestions/ai`）。
- **持久化全局通知中心（顶栏铃铛）与纯异步 SSE 广播同步**：顶栏「通知中心」统一收纳日程任务提醒、协作指派/转派/协商事件、全站平台通知及账号安全提醒，支持按「全部 / 未读 / 日程任务 / 平台通知」过滤、展开明细、一键全部已读及直达详情跳转；后台配置更新与站内通知均通过 `"*"` SSE 异步广播同步至前端（无手动刷新按钮、无轮询定时器）。
- **多人对话发言人还原**：基于 `发言人:` / `姓名 时间:` 前缀结合上下文全文识别群聊记录中的第一人称任务归属。
- **个人作息确定性换算**：时间锚点（`WORK_START`、`NOON`、`WORK_END`、`EVENING`）按 **执行人个人偏好 > 空间默认档位** 与 IANA 时区确定性换算具体带时区时间戳。

### 3. 全局唯一忙闲总线与跨团两阶段保密腾挪
- 每个人拥有跨团队统一的个人全局忙闲视图，聚合个人私事（`personal/{user_id}`）、已接受团队任务与外部日历忙闲块。
- 团队任务默认为 `NEGOTIABLE`（可协商），点击锁图标一键切换为 `HARD_LOCK`（刚性不可动）。
- 成员排期雷达（`GET /api/v1/scopes/{scope_id}/members/{uid}/radar`）严格剥离 `scope_id`、团队名与任务标题，仅返回 `(start_at, end_at, rigidity)` 与确定性空闲窗口建议。
- 跨团时段撞车时，夹在中间的成员可触发 `RebalanceTransaction` 两阶段协商（`defer` 顺延 / `handoff` 转派 / `decline` 婉拒），向团队 A 发起确认时严禁泄露团队 B 任何信息，且本人支持审批前随时撤回与拒绝后原子回滚。

### 4. 三档空间隔离与指针引用规范事实
- 空间互联边界分为三档：**`SHARED`（共享）**、**`SCOPED`（隔离，仅接口人跨组流转与父级公共事实继承）**、**`FEDERATED`（外部契约桥接，严禁跨团查看成员名单与雷达）**。
- 任务仅保存 `CanonicalFact` 指针 ID。修改数值（`value_only`）零 LLM 自动同步全部关联卡片；修改口径定义（`semantic_definition`）递增 `semantic_version` 并精确标红待核对卡片。

### 5. 统一账号单人/多人同构与动态手势引导
- 单人使用与多人协作共享同一套账号认证体系（`scrypt` 密码哈希、多设备会话管理、`?invite=` 邀请预览与 `SHADOW -> ACTIVE` 原子认领）。单人注册即可开箱排期，未入驻成员先建为 `SHADOW` 虚拟席位，受邀加入后原地接管名下全部任务。
- React 19 + Motion 前端提供时间轴、完整 7 日周网格（15 分钟吸附拖拽 + 200ms 停顿涟漪预览）、状态看板、CJK 输入法选词保护、5 秒 `Ctrl+Z` 撤销防抖提示，以及在用户连续误操作时自动重放的微动画 **手势引导（`GestureCoach`）**。

### 6. 面向生态的开放协议与插件底座
- 版本化 REST API（`/api/v1/*`）、OpenAPI 3.1 与 Swagger UI（`/api/v1/docs`）
- RFC 7807 错误体（`application/problem+json`）与 `X-Request-ID` 链路追踪
- `ETag` / `If-Match` 乐观并发控制与 `Idempotency-Key` 写请求幂等去重
- 支持 `Last-Event-ID` 增量重放的实时 SSE 流（`/api/v1/me/events`、`/api/v1/scopes/{scope_id}/events`）
- HMAC-SHA256 签名 Outbound Webhooks（`X-OnCue-Signature-256`）与投递日志重放
- 内置标准 MCP Server（`oncue mcp` stdio 与 `POST /api/v1/mcp` HTTP JSON-RPC）
- 个人 iCalendar 只读订阅（`/api/v1/me/calendar.ics`）与 8 大 Python SPI 扩展组（含位于 [`extensions/README.md`](extensions/README.md) 的 `oncue.extensions.commercial` 商业化扩展点）
- 多数据库后端支持（通过 `ONCUE_DATABASE_URL` 无缝切换 SQLite WAL、PostgreSQL 与 MySQL 8.0+ / MariaDB，内含原生 SQL LangGraph 检查点持久化，可通过 `pip install -e "core/backend[databases]"` 安装驱动）
- 任务卡片二进制附件挂载与可插拔对象存储（`oncue.storage.blob`：默认本地存储，以及基于标准 `boto3` 的 AWS S3 / MinIO 兼容方案，可通过 `pip install -e "core/backend[s3]"` 或 `[all]` 安装）

---

## 架构概览

OnCue 采用 **Open-Core** 仓库布局：**`core/backend`** 与 **`core/clients/web`** 存放 MIT 开源核心运行时；**`extensions/`** 预留可选商业扩展（支付渠道、付费方案与账单界面），通过 `oncue.extensions.commercial` 在运行期解耦挂载。

```mermaid
flowchart TB
    Web["core/clients/web<br/>React 19 · 按需代码分割 · TanStack Query · Motion"]
    Adapters["adapters/ 与 extensions/<br/>Webhooks · 契约桥 · MCP · 7 大 Python SPI（含商业扩展 SPI）"]
    API["core/backend/oncue/api/<br/>FastAPI 薄网关 · Principal 鉴权 · RFC 7807 · SSE · MCP"]
    Orch["core/backend/oncue/orchestrator/<br/>LangGraph: IngestGraph · PlannerGraph · NegotiationGraph"]
    Domain["core/backend/oncue/domain/<br/>纯 Python 领域内核（~80% 确定性直通路径）<br/>状态机 · DAG · 视角对齐 · 雷达 · 涟漪试算 · Commercial SPI"]
    Infra["core/backend/oncue/infra/<br/>SQLite WAL/FTS5 · SqliteSaver · Fernet · 托管与 BYOK LLM"]

    Web -->|"REST / SSE"| API
    Adapters -->|"REST / MCP / SPI"| API
    API -->|"确定性业务直通"| Domain
    API -->|"语义拆解 / 规划 / 协商"| Orch
    Orch -->|"领域服务与受限工具"| Domain
    Infra -.->|"依赖注入协议（UnitOfWork / LLMProvider / Cipher）"| API
    Infra -.->|"检查点与模型实现"| Orch
```

`core/backend/tests/test_architecture_boundaries.py` 会在每次测试运行时通过 AST 静态扫描全部源文件，强制确保 `domain/` 不得引入 FastAPI、LangGraph、LLM SDK 或 SQLite 驱动，且 `orchestrator/` 不得直写 SQL 或耦合 HTTP 网关。

| 图编排 | 职责范围 | 人工核对断点 | 持久化机制 |
| ----- | ----- | ----- | ----- |
| [`IngestGraph`](core/backend/oncue/orchestrator/ingest_graph.py) | 按需冷库检索、大文本分片去重（`>2000` 字）、`domain.reconcile()` 校验收敛 | `review_mode` / `staging_inbox` | `SqliteSaver`（`interrupt()`） |
| [`PlannerGraph`](core/backend/oncue/orchestrator/planner_graph.py) | 目标分解 -> `verify_conflicts` -> `fix_conflicts` 零硬冲突闭环（最多 3 轮） | `planner_dag` | `SqliteSaver`（`interrupt()`） |
| [`NegotiationGraph`](core/backend/oncue/orchestrator/negotiation_graph.py) | 成员雷达 + 涟漪余量试算 -> 跨团隐私安全多轮方案协商 | `negotiation_options`（`defer`/`handoff`/`decline`/`replan`） | `SqliteSaver`（`Command(resume=...)`） |

---

## 快速开始

### 环境前置要求

- **Python** `>= 3.11`（推荐 3.12+；严格隔离在项目根目录 `.venv/` 内）
- **Node.js** `>= 20` 与 `npm`

### 1. 安装依赖、构建前端并启动

<details open>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
git clone <your-fork-or-repo-url> OnCue
cd OnCue

# 初始化项目内 Python 虚拟环境
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev]"

# 安装并构建前端生产静态资源（由 oncue serve 统一托管）
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# 启动单体服务（默认 http://127.0.0.1:8000）
.\.venv\Scripts\python.exe -m oncue serve
```

</details>

<details>
<summary><b>macOS / Linux（bash / zsh）</b></summary>

```bash
git clone <your-fork-or-repo-url> OnCue
cd OnCue

# 初始化项目内 Python 虚拟环境
python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev]"

# 安装并构建前端生产静态资源
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

# 启动单体服务（默认 http://127.0.0.1:8000）
./.venv/bin/python -m oncue serve
```

</details>

浏览器访问 `http://127.0.0.1:8000`。首次运行时界面会自动引导创建首个账号（同时初始化 `personal/{user_id}` 私有空间与 `default` 默认工作区）。

### 2. 容器化独立部署（Docker Compose）与 Nginx / Caddy 反向代理

```bash
docker compose up -d --build
curl -s http://127.0.0.1:8000/healthz
```

容器卷持久化、WAL 在线备份及生产环境 **Nginx**（HTTPS、`X-Forwarded-Proto` 与 `proxy_buffering off` SSE 专用路由）和 **Caddy** 完整配置请见 [容器部署与反向代理指南](docs/guides/deployment.md)。

### 3. 前端热更新开发模式（可选）

保持 `oncue serve` 运行在 `:8000`，另开终端执行：

```bash
npm --prefix core/clients/web run dev
```

访问 `http://127.0.0.1:5173`（后端 CORS 默认已放行 `127.0.0.1:5173` 与 `localhost:5173`）。

---

## BYOK 大模型接入与推理模型支持

OnCue 生产环境不包含任何模拟 AI 回退逻辑。你可在 `.env` 中配置全局默认模型，或在前端 **设置 -> AI 模型配置** 为当前账号单独绑定（`/api/v1/me/llm-config`）：

| 提供方 | Base URL 示例 | 推荐模型示例 | 实测说明 |
| ----- | ----- | ----- | ----- |
| **DeepSeek** | `https://api.deepseek.com` | `deepseek-flash`、`deepseek-chat` | 已真机实测 `deepseek-flash` 推理模型（自动处理 `reasoning_content` 连通预览与 `json_schema` 兜底回退） |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini`、`gpt-4.1-mini` | 支持按 `抽取 / 规划 / 协商` 三角色分别指定模型 |
| **Ollama（本地）** | `http://127.0.0.1:11434/v1` | `qwen2.5:14b`、`llama3.1` | 回环地址（`127.0.0.1` / `localhost` / `::1`）允许免填 API Key |
| **OpenRouter / vLLM** | 对应 OpenAI-compatible 地址 | 提供方对应模型名 | 标准 Chat Completions 工具调用与结构化输出 |

用户级密钥默认通过 Fernet 对称加密存储在 `.data/oncue.db` 中（未显式提供 `ONCUE_SECRET_KEY` 时首次启动会在 `.data/.secret_key` 自动生成 `0600` 密钥文件）。

---

## 环境变量参考

如需覆盖默认运行参数，可复制 [`.env.example`](.env.example) 为 `.env`。全部配置项在 [`core/backend/oncue/infra/config.py`](core/backend/oncue/infra/config.py) 中定义，均以 `ONCUE_` 为前缀：

| 变量名 | 默认值 | 说明 |
| ----- | ----- | ----- |
| `ONCUE_DATA_DIR` | `.data` | 运行时目录（存放 `oncue.db`、`langgraph_checkpoints.db` 与 `.secret_key`） |
| `ONCUE_DATABASE_URL` | `""` | 可选数据库连接串（支持 `sqlite:///...`、`postgresql://...`、`mysql://...`；留空默认使用本地 SQLite WAL） |
| `ONCUE_DATABASE_POOL_SIZE` | `10` | PostgreSQL / MySQL 连接池大小 |
| `ONCUE_DATABASE_POOL_TIMEOUT` | `30.0` | PostgreSQL / MySQL 连接池获取超时（秒） |
| `ONCUE_SQLITE_FILENAME` | `oncue.db` | 主领域数据库文件名（启用 WAL 与 FTS5） |
| `ONCUE_CHECKPOINTS_FILENAME` | `langgraph_checkpoints.db` | LangGraph `SqliteSaver` 检查点数据库文件名 |
| `ONCUE_HOST` | `127.0.0.1` | HTTP 服务监听地址（可用 `oncue serve --host` 覆盖） |
| `ONCUE_PORT` | `8000` | HTTP 服务监听端口（可用 `oncue serve --port` 覆盖） |
| `ONCUE_SECRET_KEY` | *（自动生成）* | 用于加密存储 BYOK API Key 与 Webhook 密钥的 Fernet 密钥 |
| `ONCUE_CORS_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | 逗号分隔的 CORS 允许来源 |
| `ONCUE_DEFAULT_TIMEZONE` | `Asia/Shanghai` | 系统默认时区与空间缺省 IANA 时区 |
| `ONCUE_LLM_BASE_URL` | `""` | 可选全局 BYOK OpenAI-compatible Endpoint |
| `ONCUE_LLM_API_KEY` | `""` | 可选全局大模型 API Key |
| `ONCUE_LLM_MODEL` | `""` | 可选全局默认抽取模型 |
| `ONCUE_LLM_PLANNING_MODEL` | `""` | 可选 `PlannerGraph` 专用模型覆盖 |
| `ONCUE_LLM_NEGOTIATION_MODEL` | `""` | 可选 `NegotiationGraph` 专用模型覆盖 |
| `ONCUE_STATIC_DIST_DIR` | `""` | 可选前端编译产物目录覆盖（Docker 镜像内默认为 `/app/web-dist`） |
| `ONCUE_QUOTA_ENFORCEMENT_ENABLED` | `false` | 商业版每日配额开关联动（开源默认 `false` 不限制） |
| `ONCUE_BLOB_BACKEND` | `local` | 任务附件存储后端（`local` 本地目录或 `s3` / MinIO 对象存储） |
| `ONCUE_BLOB_LOCAL_DIR` | `""` -> `<ONCUE_DATA_DIR>/blobs` | 本地附件存储根目录（仅 `local` 后端使用） |
| `ONCUE_ATTACHMENT_MAX_BYTES` | `20971520` | 单个任务附件大小上限（默认 `20 MiB`，超出返回 `413`） |
| `ONCUE_S3_ENDPOINT_URL` / `ONCUE_S3_BUCKET` | `""` | S3 / MinIO 兼容端点与存储桶名称（需安装 `[s3]` 或 `[all]`） |

---

## 开放接口、MCP 与插件速览

服务启动后可直接访问交互式接口文档 `http://127.0.0.1:8000/api/v1/docs` 与完整 OpenAPI 3.1 契约 `/api/v1/openapi.json`。

### 确定性直建任务（支持 `Idempotency-Key` 与 `ETag`）

```bash
curl -X POST http://127.0.0.1:8000/api/v1/scopes/default/tasks \
  -H "Authorization: Bearer oc_pat_your_token" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: deploy-check-20261203" \
  -d '{
    "title": "验证发布环境",
    "checklist": ["核对环境变量", "检查健康探针"],
    "due_at": "2026-12-03T18:00:00+08:00",
    "time_mode": "EXACT"
  }'
```

### 内置 MCP Server（stdio / HTTP JSON-RPC）

在前端 **设置 -> 开发者** 生成个人 `oc_pat_*` 令牌后，可在 Cursor、Claude Desktop 或 Antigravity 中直接挂载（支持 `--token` 参数或 `ONCUE_TOKEN` 环境变量）：

```json
{
  "mcpServers": {
    "oncue": {
      "command": "D:/Projects/CraftingTable/PycharmProjects/OnCue/.venv/Scripts/python.exe",
      "args": ["-m", "oncue", "mcp", "--token", "oc_pat_your_token"],
      "cwd": "D:/Projects/CraftingTable/PycharmProjects/OnCue"
    }
  }
}
```

HTTP JSON-RPC 端点同时挂载在 `POST http://127.0.0.1:8000/api/v1/mcp`。完整工具列表与 Webhook 签名校验示例见 [docs/guides/api-and-integrations.md](docs/guides/api-and-integrations.md)。

### Python 插件扩展点（7 大 SPI）

第三方与商业扩展包无需修改主仓，只需在自身 `pyproject.toml` 声明标准 `entry-points`：

```toml
[project.entry-points."oncue.parsers.ingest"]
feishu_minutes = "my_oncue_plugin.parsers:FeishuMinutesParser"
```

支持的扩展组包括：`oncue.adapters.channel`、`oncue.adapters.llm`、`oncue.adapters.calendar`、`oncue.parsers.ingest`、`oncue.hooks.domain`、`oncue.storage.backend` 以及 `oncue.extensions.commercial`（`BillingProvider` / `CommercialExtension`，参见 [`extensions/README.md`](extensions/README.md)）。详细协议签名与示例见 [docs/guides/plugin-development.md](docs/guides/plugin-development.md)。

---

## 测试与质量门禁

所有可控测试替身均严格隔离在 `core/backend/tests/` 与 `core/clients/web/tests/` 中。

```powershell
# 后端代码风格、严格类型检查、AST 分层门禁与 L0–L3 离线单测
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm" -v

# 前端类型检查、Vitest 单测与生产构建
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

如需运行真机大模型联调测试（密钥仅通过临时环境变量注入，严禁提交到仓库）：

```powershell
$env:ONCUE_TEST_LLM_BASE_URL="https://api.deepseek.com"
$env:ONCUE_TEST_LLM_MODEL="deepseek-flash"
$env:ONCUE_TEST_LLM_API_KEY="sk-your-key"
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m live_llm -v -s
```

---

## 文档导航

完整文档索引入口见 [docs/README.md](docs/README.md)：

- **开发与使用指南**：
  - [快速入门与多人协同实战](docs/guides/getting-started.md)
  - [系统架构、状态机与确定性内核](docs/guides/architecture.md)
  - [REST API、SSE、Webhooks 与 MCP 接入指南](docs/guides/api-and-integrations.md)
  - [Python 插件与适配器开发指南（SPI）](docs/guides/plugin-development.md)
- **权威工程规格书**：
  - [SPEC v2.0 — 功能与架构总规格说明书](docs/specs/spec.md)
  - [第三方开发接口与插件扩展标准](docs/specs/extensibility-and-api.md)
  - [人机交互（HCI）与前端工程规范](docs/specs/hci-and-frontend.md)
  - [首期工程约束与无 Mock 测试标准](docs/specs/engineering-and-testing.md)
- **早期原型归档**：[docs/prototypes/oncue_ref.html](docs/prototypes/oncue_ref.html)

---

## 演进路线

- **Phase 1（当前版本 v0.1.x）**：Open-Core 分层仓库结构（`core/` + `extensions/` 商业扩展 SPI）、统一单/多人账号模型（`ACTIVE` / `SHADOW`）、SQLite WAL + FTS5 + `SqliteSaver`、LangGraph 三图编排（DeepSeek/OpenAI/Ollama 适配与模型列表自动获取）、顶栏通知中心与纯异步 SSE 广播同步、React 19 代码分割 SPA 与微动画 `GestureCoach`、SSE/Webhooks/ICS/MCP 以及 7 大 Python SPI 注册底座。
- **Phase 2（规划中）**：可插拔 PostgreSQL `StorageBackendFactory` 与分布式检查点/事件总线、飞书/Slack/Discord 官方通道适配器、Google Calendar/CalDAV 双向同步适配器，以及基于 `/api/v1/openapi.json` 的独立多语言 SDK。

---

## 参与贡献与安全

- 提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则（Code of Conduct）](CODE_OF_CONDUCT.md)。
- 版本变更记录详见 [CHANGELOG.md](CHANGELOG.md)。
- 若发现安全漏洞或隐私隔离问题，请按 [SECURITY.md](SECURITY.md) 指引进行私密上报，请勿直接公开在 Issue 中披露。

## 许可证

基于 [MIT License](LICENSE) 开源发布。
