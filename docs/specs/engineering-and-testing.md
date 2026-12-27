# OnCue 首期工程规范、无 Mock 测试标准与工程化演进路线

> [!NOTE]
> **历史设计规格（Phase 1 基线）**：本文档保留自早期设计阶段，部分细节（如 SQLite-only 约束、早期的 11 动作/7 SPI/5 Prompt 计数及早期视觉配色）已被后续迭代演进。当前运行契约、API 规范与扩展接口请以 [`docs/guides/`](../README.md)、实时 `/api/v1/openapi.json` 及 `core/backend/oncue/domain/` 源码为准。

> **文档状态**：权威规范（与 [`spec.md`](spec.md) 同效）  
> **适用对象**：核心开发工程师、测试工程师、编程 Agent 与运维贡献者  
> **核心目标**：锁定首期“**统一账号单人/多人同构、仅 SQLite 存储、标准 `venv` 隔离、零 Mock 生产代码、完整分层测试体系**”的工程约束，并为二期高并发工程化部署预留零侵入演进通道。

---

## 1. 首期工程范围锁定（Phase 1 Scope）

### 1.1 运行模式同构（统一账号无缝演进）

系统采用单一统一的账号与成员模型，无需区分切换 `local_single` / `multi_user` 两种模式：

| 维度 | 个人使用场景（1 个账号） | 团队协作场景（N 个账号） |
| ----- | ----- | ----- |
| **启动与认证** | 首次访问经 `/api/v1/auth/register` 创建首个账号（自动初始化 `personal/{uid}` 与 `default` 工作区），后续标准登录与会话续期 | 队友独立注册或打开邀请链接预览信息（注册携带 `invite_code` 仅用于 `invite_only` 准入及原子账号绑定，不自动入组）；注册/登录后须由用户明确确认接受邀请才加入工作区 |
| **底层数据模型** | **完全复用**同一套全局 `User`、`AuthSession`、`Scope`、`ScopeMember` 与 `ScopeLink` 表结构 | 同一套表结构与隔离规则 |
| **影子成员（`SHADOW`）** | 个人可将任务指派给尚未注册关联的 `SHADOW` 虚拟席位（UI 清晰标识为「未关联账号」） | 生成邀请链接预览待认领信息；成员注册或登录并**明确确认接受邀请**后**零迁移原地转为 `ACTIVE`** 并接管全部任务 |
| **平滑演进** | 同一数据库零迁移、零重启配置即可随时邀请多人加入协作 | — |

### 1.2 存储后端限定（首期仅 SQLite，业务零耦合）

* **首期仅实现 SQLite 存储**：降低首期部署与调试心智负担，无需外部数据库进程。
* **强制 SQLite 连接初始化参数**（每次获取连接时必须执行）：
  * `PRAGMA journal_mode = WAL;`（支持并发读与非阻塞写）
  * `PRAGMA synchronous = NORMAL;`
  * `PRAGMA foreign_keys = ON;`（强制外键引用完整性）
  * `PRAGMA busy_timeout = 5000;`（5 秒忙等待防止锁冲突直接报错）
* **全文与冷库检索**：使用 SQLite 原生 **FTS5** 虚表（`tasks_fts`）支撑全局搜索与 `IngestGraph` 冷库按需检索。
* **LangGraph 持久化**：首期使用官方 SQLite Checkpointer（`SqliteSaver`）与 SQLite Store 持久化三张图的 `thread_id` 状态、`interrupt()` 断点及长周期跨天/跨团腾挪上下文。
* **严格封装边界**：`domain/` 定义 `UnitOfWork` 和仓储协议。三种数据库共用的查询放在 `infra/sql/repositories/`，事务由 `infra/sql/uow.py` 统一管理。SQLite 连接与迁移留在 `infra/sqlite/`。`domain/` 和 `orchestrator/` 不直接使用 SQL 或数据库驱动。

### 1.3 严禁 Mock 铁律（No Mock in Production Code）

1. **生产代码零 Mock**：`core/backend/oncue/` 与 `core/clients/web/src/` 中**严禁存在** `MockLLMProvider`、`FakeIngestService`、`DemoSeeder`、基于关键词硬编码伪造 LLM 拆解结果的分支，或演示用多账号一键切换按钮。
2. **明确分离“确定性能力”与“AI 能力”**：
   * 当系统与当前用户均未配置真实 LLM（如 OpenAI-compatible Endpoint、Ollama 等 BYOK 配置）时：
     * **全部确定性业务照常完整运行**：结构化直建任务（`POST /api/v1/scopes/{scope_id}/tasks`）、接受/完成/撤销/转派/完结并接力/取消、手动上锁、实时排期雷达、涟漪余量试算、跨团两阶段腾挪、公共事实同步、SSE 与 Webhook 推送均 **100% 可用**；
     * **AI 编排入口不伪造结果**：调用 `/api/v1/scopes/{scope_id}/ingest` 等依赖大模型的接口时，确定性返回 `503 LLM_NOT_CONFIGURED`，前端优雅引导用户配置模型或使用确定性直建。
3. **测试隔离**：任何可控测试替身（Fake / Stub ChatModel、内存 Clock）**仅允许存在于 `core/backend/tests/` 与 `core/clients/web/tests/` 目录内**，通过依赖注入机制在测试执行期间传入，不得出现在生产构建产物中。

### 1.4 严格项目内环境隔离（首期使用 `venv`）

* **Python 虚拟环境**：首期使用 Python 3.12+（推荐 3.12）标准库 `venv`，虚拟环境必须建于项目根目录 `.venv/`，严禁向系统默认 Python 或 Conda `base` 环境安装任何包：
  ```powershell
  python -m venv .venv
  .\.venv\Scripts\python.exe -m pip install -e "core/backend[dev]"
  ```
* **Node.js 前端依赖**：前端工程独立置于 `core/clients/web/`，依赖严格安装在 `core/clients/web/node_modules`（禁止 `npm install -g`）。
* **运行状态数据隔离**：首期默认 SQLite 文件、LangGraph checkpoint DB 与本地上传暂存目录统一置于项目内 `.data/`（已加入 `.gitignore`），删除项目目录即可清理全部运行痕迹。

---

## 2. 标准工程目录树与依赖边界检查

### 2.1 标准仓库结构

```text
OnCue/
├── .venv/                              # 首期项目内 Python 虚拟环境（gitignore）
├── .data/                              # 首期本地 SQLite 与运行时数据（gitignore）
└── docs/
    ├── README.md                       # 文档与原型总索引
    ├── prototypes/
    │   └── oncue_ref.html              # 初期静态 UI 原型参考基线（只读归档）
    └── specs/
        ├── spec.md                     # 总架构与核心规格书（v2.0）
        ├── extensibility-and-api.md    # 第三方开发接口与扩展标准
        ├── hci-and-frontend.md         # 人机交互与前端工程规范
        └── engineering-and-testing.md  # 本文件：工程落地、测试与演进规范
├── core/
│   ├── backend/
│   │   ├── pyproject.toml              # Python 包定义、依赖、Entry-Point 声明与 ruff/mypy/pytest 配置
│   │   ├── oncue/
│   │   │   ├── domain/                 # 【层 1】纯 Python 确定性内核（零外部框架/LLM/SQL 依赖 + commercial.py）
│   │   │   │   ├── models.py           # User, Scope, TaskCard, CanonicalFact, UserNotification, PromptTemplateRecord
│   │   │   │   ├── commercial.py       # Open-Core CommercialExtension & BillingProvider SPI
│   │   │   │   ├── prompts.py          # 5 大 Prompt 策略注册表与安全 {{var}} 渲染器
│   │   │   │   ├── rules/              # 状态机、视觉宽度(text_width)、DAG、时间锚点、Schema-First 视角对齐、脱敏、涟漪
│   │   │   │   ├── ports.py            # StorageRepository, UnitOfWork, Clock, IdGenerator, LLMProvider 协议
│   │   │   │   ├── context_builder.py  # 三档空间隔离裁剪 + 热图谱 <=2K Token 上下文构建器
│   │   │   │   └── services/           # 确定性领域服务（含 NotificationService 与 AdminService）
│   │   │   ├── orchestrator/           # 【层 2】LangGraph 编排层（仅依赖 domain/ 与 langgraph）
│   │   │   │   ├── tools.py            # 将 domain 只读检索/校验包装为受限 Agent Tools
│   │   │   │   ├── ingest_graph.py     # IngestGraph（含冷库检索子图 & Map-Reduce 分片去重）
│   │   │   │   ├── planner_graph.py    # PlannerGraph（Plan -> Verify -> Fix 零硬冲突闭环）
│   │   │   │   └── negotiation_graph.py # NegotiationGraph（多方冲突试算 & 跨团 interrupt 恢复）
│   │   │   ├── api/                    # 【层 3】FastAPI 薄网关层（REST /api/v1/* + SSE + OpenAPI）
│   │   │   │   ├── app.py              # 应用装配、异常映射（RFC 7807）、商业路由挂载与 SPA 托管
│   │   │   │   ├── deps.py             # Principal 鉴权解析与依赖注入
│   │   │   │   ├── routes/             # auth, admin, tasks, facts, orchestration, integrations, scopes, system
│   │   │   │   └── mcp_server.py       # 标准化 MCP Server 入口
│   │   │   ├── adapters/               # 【层 4a】内置薄适配器与 7 大 SPI 插件注册表
│   │   │   │   ├── registry.py         # importlib.metadata.entry_points 插件发现
│   │   │   │   ├── parsers/            # 内置纯文本 / Markdown 纪要解析器
│   │   │   │   └── webhooks.py         # Outbound Webhook HMAC 签名与退避投递工作器
│   │   │   └── infra/                  # 【基础设施实现层】配置、加密、LLM、SQLite 仓储
│   │       ├── config.py               # Settings（auth_mode, sqlite_path, encryption_key 等）
│   │       ├── llm/                    # OpenAI-compatible / Ollama Provider（支持 /models 拉取与结构化输出）
│   │       └── sqlite/                 # 迁移脚本（0001–0012）、UnitOfWork、全部 Repository、FTS5、Checkpointer（另有 postgresql/ 与 mysql/ 对称迁移 0001–0005）
│   │   └── tests/
│   │       ├── test_architecture_boundaries.py  # AST 架构依赖与无 Mock 静态门禁测试
│   │       ├── domain/                 # L1 领域层纯单元测试
│   │       ├── api/                    # L2 API + 真实临时 SQLite 集成测试
│   │       ├── orchestrator/           # L3 LangGraph 图与断点恢复测试（含 @pytest.mark.live_llm）
│   │       └── adapters/               # 插件发现、Webhook HMAC 验签、FederationBridge 测试
│   └── clients/
│       └── web/                        # 【层 4b】生产级 React 19 + TS + Vite 前端（lazy routes + admin/settings tabs）
│           ├── package.json
│           ├── src/
│           └── tests/                  # Vitest 单测与 E2E
└── extensions/                         # Open-Core 可选商业扩展目录与 SPI 契约说明
```

### 2.2 AST 静态架构与无 Mock 门禁（`test_architecture_boundaries.py`）

CI 与本地测试必须自动扫描 Python AST 强制校验以下硬约束，任意一条违规即判定构建失败：

1. **`domain/` 纯净度红线**：`oncue/domain/` 下所有模块**严禁导入** `fastapi`、`starlette`、`pydantic_ai`、`langgraph`、`langchain`、`openai`、`httpx`、`sqlite3`、`sqlalchemy`、`psycopg` 或 `oncue.orchestrator`、`oncue.api`、`oncue.infra`、`oncue.adapters`（仅允许 Python 标准库与 `pydantic` 数据校验原语，或纯 `dataclasses`）。
2. **`orchestrator/` 隔离红线**：`oncue/orchestrator/` **严禁导入** `sqlite3`、`fastapi`、`oncue.api`、`oncue.infra.sqlite` 或任何 IM SDK。
3. **`api/` 薄路由红线**：`oncue/api/` **严禁直接编写 SQL 或直接导入 `sqlite3`**，一切持久化必须经由注入的服务接口。
4. **生产代码无 Mock 红线**：`oncue/` 下**严禁定义**名称包含 `Mock` / `FakeDemo` 的 Provider 类或导入 `unittest.mock`。

---

## 3. SQLite 核心表设计与并发事务规范

首期使用轻量顺序版本号 SQL 迁移机制（`infra/sqlite/migrations/0001_init.sql` 起），记录 `schema_migrations` 表，应用启动时幂等执行前向迁移。

### 3.1 核心表清单

| 表名 | 核心职责与关键约束 |
| ----- | ----- |
| `users` | `user_id` PK、`username`/`email`（唯一索引）、`password_hash`、`display_name`、`created_at` |
| `user_preferences` | `user_id` PK/FK、`work_preset`、`work_start_min`、`work_end_min`、`timezone`、`quiet_start_min`、`quiet_end_min`、`cooldown_minutes`（默认 240）、`llm_config_encrypted` |
| `auth_sessions` | `session_id` PK、`user_id` FK、`token_hash` 唯一索引、`created_at`、`expires_at` |
| `api_tokens` | `token_id` PK、`token_type`（`pat`/`bot`）、`user_id`、`token_prefix`、`token_hash` 唯一索引、`permissions_json`、`allowed_scope_ids_json`、`revoked_at`、`last_used_at` |
| `scopes` | `scope_id` PK、`parent_scope_id`、`name`、`accent_color`、`liaison_user_id`、`default_work_preset`、`version`、`extensions_json` |
| `scope_members` | `(scope_id, user_id)` PK、`display_name`、`unique_aliases_json`、`status`（`ACTIVE`/`SHADOW`）、`role` |
| `scope_invites` | `invite_id` PK、`invite_kind`（`link`/`targeted`）、`invite_code_hash`（链接邀请哈希，可空）、`scope_id`、`target_user_id`（定向邀请可空）、`bound_user_id`（注册准入绑定账号，可空）、`shadow_user_id`（可空，认领锚点）、`status`、`expires_at`、`accepted_by_user_id`、`accepted_at` |
| `scope_links` | `(source_scope_id, target_scope_id)` PK、`tier`（`SHARED`/`SCOPED`/`FEDERATED`） |
| `canonical_facts` | `fact_id` PK、`scope_id`、`label`、`definition`、`value`、`version`、`semantic_version`、`extensions_json` |
| `tasks` | `task_id` PK、`scope_id`、`creator_id`、`assignee_id`、`pending_handoff_to`、`state`、`title`、`checklist_json`、`deliverable`、`due_at`、`duration_minutes`、`time_mode`、`flex_window_end`、`rigidity`、`locked_fields_json`、`pending_diff_json`、`source_spans_json`、`missing_slots_json`、`contract_bridge_id`、`upstream_cancelled`、`last_notified_at`、`version`、`extensions_json`、`updated_at` |
| `task_dependencies` | `(task_id, depends_on_task_id)` PK（建索引以加速下游正反向图遍历） |
| `task_fact_refs` | `(task_id, fact_id)` PK、`ack_semantic_version`（精确判断哪些卡尚未确认事实语义变更） |
| `task_external_refs` | `(system_name, external_id, scope_id)` 唯一索引、`task_id` FK（支持按外部单号反查） |
| `task_events_audit` | 不可变任务操作与 Diff 审计日志（`audit_id`, `task_id`, `actor_id`, `action`, `diff_json`, `created_at`） |
| `global_time_blocks` | `block_id` PK、`user_id`（索引 `(user_id, start_at, end_at)`）、`source_type`（`task`/`external_cal`/`rebalance_hold`）、`source_id`、`start_at`、`end_at`、`rigidity` |
| `rebalance_transactions` | `rebalance_id` PK、`user_id`、`team_a_task_id`、`team_b_scope_id`、`team_b_creator_id`、`team_b_payload_json`、`proposed_new_start_at`、`proposed_new_end_at`、`status`、`attempt_count`、`last_rejection_reason`、`version` |
| `domain_events` | `event_id` INTEGER PRIMARY KEY AUTOINCREMENT、`event_uid`、`event_type`、`scope_id`、`target_user_ids_json`、`payload_json`、`occurred_at`（支撑 SSE `Last-Event-ID` 断点续传） |
| `webhook_subscriptions` & `webhook_deliveries` | Outbound Webhook 订阅配置、HMAC Secret（加密保存）、投递状态（`PENDING`/`DELIVERED`/`RETRYING`/`DEAD_LETTER`）、重试计数与响应体快照 |
| `federation_bridges` | `bridge_id` PK、`scope_id`、`contract_task_id`、`bridge_token_hash`、`peer_endpoint_url`、`status` |
| `idempotency_keys` | `(principal_key, method, path, idempotency_key)` PK、`request_sha256`、`response_status`、`response_body`、`expires_at` |
| `prompt_templates` | `(prompt_key, version)` PK、`content`、`is_active`、`change_note`、`updated_by`、`created_at`（支持管理后台版本历史、热更新与回滚） |
| `pending_notifications` | `notif_id` PK、`user_id`、`task_id`、`trigger_kind`、`scheduled_after`（默认创建时 `+5s` 撤销防抖窗，遇免打扰自动推迟至次日 `WORK_START`）、`cancelled_at`、`dispatched_at` |
| `user_notifications` | `notif_id` PK、`user_id`、`category`（`schedule`/`platform`/`security`）、`kind`、`title`、`body`、`detail_json`、`action_type`、`action_target_id`、`read_at`、`created_at`（支撑全局通知中心与未读计数） |
| `tasks_fts` | SQLite FTS5 虚表（索引 `task_id`, `scope_id`, `title`, `checklist_text`, `deliverable`, `source_text`），通过同事务仓储更新保持零漂移 |

### 3.2 并发与原子事务规范

* **写入锁策略**：所有涉及跨表状态切换（如 `complete` 触发下游解锁 + 释放忙碌块 + 写 `domain_events` + 入队 `pending_notifications`；`rebalance` 两阶段切换；组织邀请与工作区归属变更）必须在单个原子事务内提交：SQLite 使用 `BEGIN IMMEDIATE`，PostgreSQL 使用 `pg_advisory_xact_lock` / `SELECT ... FOR UPDATE`，MySQL 使用 `GET_LOCK`（在 `COMMIT`/`ROLLBACK` 后释放）及 `SELECT ... FOR UPDATE` + CAS 状态校验。
* **防双花与乐观锁**：更新任务或腾挪事务时核验 `WHERE task_id = ? AND version = ?`，影响行数为 `0` 时立即抛出并发异常映射为 `409 VERSION_CONFLICT`。
* **5 秒撤销防抖窗（Undo Grace Window）**：任务 `complete` 在同事务写入 `pending_notifications` 时将 `scheduled_after` 设为 `now + 5s`；若用户在 5 秒内调用 `undo_complete`，事务同步将未发送的 `pending_notifications` 置为 `cancelled_at = now`，从根源上保证“手滑点错然后秒撤回”不会对外发出通知。

---

## 4. 分层测试标准与质量门禁（Testing Standard）

“**不提供 Mock，只提供测试**”意味着必须拥有比普通演示项目更扎实的多层自动化测试金字塔，以确保无论是否连接大模型，核心系统皆可严密验证：

### 4.1 测试分层矩阵

| 层级 | 目录与技术栈 | 允许替身策略 | 核心覆盖必测项 |
| ----- | ----- | ----- | ----- |
| **L0 静态边界与类型门禁** | `ruff` + `mypy --strict` + `test_architecture_boundaries.py` | 无 | AST 依赖方向检查、生产代码无 Mock 类检查、严格类型注解 |
| **L1 领域确定性单元测试** | `core/backend/tests/domain/`（`pytest`，覆盖率目标 **≥ 90%**） | 注入测试专用的 `FixedClock` 与内存/临时 SQLite `UnitOfWork` | • 全部 6 状态与 11 动作合法/非法跃迁<br>• DAG 有向环拦截（`CYCLE_DETECTED`）与多对一硬 AND 汇聚<br>• `READY` 实质字段修改退回 `PENDING_CONFIRM` 与 Diff 生成；`locked_fields` 锁定保护<br>• 4 场景视角对齐规则矩阵<br>• 时间锚点（`WORK_START`/`NOON`/`WORK_END`/`EVENING`）跨时区与个人作息优先查表换算<br>• 全局忙闲雷达脱敏红线断言（零任务名/来源团队泄漏）<br>• 三档空间隔离（`SHARED`/`SCOPED`/`FEDERATED`）投影裁剪<br>• 跨团两阶段腾挪提交、团队 A 拒绝回滚与本人撤回<br>• 涟漪余量计算（有余量不顺延 vs 无余量顺延）<br>• 4 小时冷却 + 免打扰次日唤醒 + 5 秒撤销防抖窗取消通知<br>• 事实改 `value` 零 LLM 同步 vs 改 `definition` 精确标红未确认卡 |
| **L2 API 与 SQLite 集成测试** | `core/backend/tests/api/`（`httpx.AsyncClient` + 每用例独立临时 SQLite） | 仅使用真实临时 SQLite 文件；无 LLM | • 统一账号注册/登录/资料/改密/多端会话注销、`GET /invites/{code}` 预览与 `SHADOW → ACTIVE` 原子认领<br>• `oc_pat_*` / `oc_bot_*` / `oc_brg_*` 权限点越权返回 `403 FORBIDDEN_SCOPE`，Bot 永不可读私事<br>• `ETag` / `If-Match` 碰撞返回 `409 VERSION_CONFLICT`<br>• `Idempotency-Key` 相同请求重放与冲突请求返回 `409 IDEMPOTENCY_CONFLICT`<br>• 未配 LLM 调用 `/ingest` 确定性返回 `503 LLM_NOT_CONFIGURED`<br>• SSE 连接、`Last-Event-ID` 断线重放、`*` 全员广播与按用户权限过滤<br>• 通知中心持久化、分类筛选、单条已读/全部已读与 LLM `/models` 发现降级<br>• Commercial SPI (`oncue.extensions.commercial`) 路由挂载与配额覆盖<br>• Outbound Webhook HMAC-SHA256 签名正确性、超时重试与死信重放<br>• `FederationBridge` 单卡同步与错误签名拦截（`401 BRIDGE_SIGNATURE_INVALID`） |
| **L3 LangGraph 编排与多语种评估** | `core/backend/tests/orchestrator/` & `core/backend/tests/evals/multilingual_cases.json` | **测试目录内**使用可控 Driver 驱动图逻辑；**另设 `@pytest.mark.live_llm` 真模型 10 场景多语种回归集** | • `IngestGraph`：按需 `tool_requests` 归档工具回路、大文本 Map-Reduce 去重、`mode="auto"` 跨语种意图识别切换 `PlannerGraph`（隔离 `{run_id}:{graph}` 检查点）与 `domain.reconcile()` 兜底<br>• `PlannerGraph`：`Verify → Fix` 重排与 `enforce_dag_chronology` 顺延<br>• `NegotiationGraph`：团队 A 拒绝重算与跨轮 `Command(resume=...)`<br>• **Multilingual Live Evals**（`@pytest.mark.live_llm`）：覆盖中文长辈口语自纠、同姓/外部人收敛、英文 EOD/FLEXIBLE、日文敬语/群聊、`code-switch` 及 `auto -> PlannerGraph` 自动转交 |
| **L4 前端与 E2E 测试** | `core/clients/web/`（Vitest + Testing Library + Playwright） | API/SSE 测试对接本地真实 FastAPI + SQLite 测试服务器 | • Vitest：Composer 中文 IME 组合输入保护、`/` `@` 键盘导航、150ms 雷达防抖替换、5s 撤销 Toast 与乐观回滚、`NotificationBell` 铃铛交互与 `ModelCombobox` 拉取/手填降级<br>• Playwright / 浏览器 E2E：单用户开箱即用全链路；双浏览器多用户跨团两阶段腾挪（B 发起 → 本人选顺延 → A 拒绝回滚 → A 同意生效）；7 日周网格拖拽改期与涟漪预览；原文↔卡片双向高亮与空槽位回填沉淀公共事实；`prefers-reduced-motion` 与全键盘无障碍通测 |

### 4.2 发布前必过校验命令（标准入口）

在项目内 `.venv` 与 `core/clients/web` 下执行并通过以下全部检查方可合并：

```powershell
# 后端静态门禁与测试（在项目根目录，使用项目内 .venv）
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm"

# 若配置了真实测试模型环境变量，可额外跑真模型契约测试
# .\.venv\Scripts\python.exe -m pytest core\backend\tests -m live_llm

# 前端类型、代码规范、单测与 E2E
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

---

## 5. 后续工程化部署演进路线（Phase 2+ Roadmap）

首期以 SQLite + `venv` 高速验证全部领域语义、人机交互与插件生态；进入工程化团队部署与云端托管阶段时，按以下既定路线平滑演进（**不破坏 `domain/` 业务内核与 `/api/v1/*` 契约**）：

| 演进维度 | 首期方案（Phase 1） | 工程化升级方案（Phase 2+） |
| ----- | ----- | ----- |
| **Python 依赖管理** | `venv` + `pyproject.toml` | 迁移至 `uv` + 锁定 `uv.lock`，确保 CI/生产字节级可复现构建 |
| **持久化存储** | SQLite（WAL + FTS5） | 实现 `oncue.storage.backend` 的 `PostgreSQL` 适配器（PostgreSQL 16 + 连接池 + `tsvector`/GIN 全文检索 + **Alembic** 严格版本迁移） |
| **LangGraph 状态与实时总线** | `SqliteSaver` + 进程内内存 SSE 广播 | `PostgresSaver` + PostgreSQL `LISTEN/NOTIFY` 或 Redis Pub/Sub 支撑多 Uvicorn Worker 横向扩容 |
| **容器与编排交付** | 本机双进程开发启动 | 多阶段构建 `Dockerfile`（前端构建产物由 Nginx/FastAPI 统一静态托管）+ 标准 `docker-compose.yml`（Web + API + Worker + Postgres） |
| **配置与密钥安全** | 本地 `.env` + 本机对称加密密钥 | 启动期强校验（Fail-fast Pydantic Settings）、KMS/Vault 托管 BYOK API Key、HTTPS + HSTS + 细粒度 CORS 与令牌速率限制 |
| **可观测性与灾备** | 基础结构化日志与 `X-Request-ID` | 全链路 JSON 日志、OpenTelemetry Tracing（关联 LangGraph 耗时与 Token 消耗）、`/metrics` Prometheus 暴露、定时数据库备份与全量 JSON 归档导出命令 |
