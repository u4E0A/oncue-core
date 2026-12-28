# OnCue 功能与架构规格说明书（SPEC.md v2.0）

> [!NOTE]
> **历史设计规格（Phase 1 基线）**：本文档保留自早期设计阶段，部分细节（如 SQLite-only 约束、早期的 11 动作/7 SPI/5 Prompt 计数及早期视觉配色）已被后续迭代演进。当前运行契约、API 规范与扩展接口请以 [`docs/guides/`](../README.md)、实时 `/api/v1/openapi.json` 及 `core/backend/oncue/domain/` 源码为准。

> **定位**：面向编程 Agent、第三方集成开发者与开源贡献者的无二义性总规格说明书。所有核心功能、领域边界、状态流转、多团队隔离、跨团排期腾挪、确定性规则以及与专项规范的约束均在此锁定；开发阶段不得引入黑盒打分、隐式记忆篡改、Mock 降级或破坏确定性的逻辑。

## 0. 规格文档体系索引（Specification Suite）

[`docs/specs/spec.md`](spec.md) 作为权威总纲，与同目录下三份专项标准共同组成完整规格体系（若无冲突，均具有同等强制效力）：

| 文档 | 权威范围 | 链接 |
| ----- | ----- | ----- |
| **总规格说明书（本文件）** | 产品定位、非目标、四层解耦架构、领域实体模型、状态机、确定性核心规则与三图总览 | [`spec.md`](spec.md) |
| **第三方开发接口与插件扩展标准** | REST `/api/v1/*` 完整契约、RFC 7807 错误码、乐观锁与幂等性、SSE/Webhook 协议、6 大 Python SPI、MCP Server 与 `FederationBridge` 协议 | [`extensibility-and-api.md`](extensibility-and-api.md) |
| **人机交互（HCI）与前端工程规范** | 6 条核心体验红线、动态手势教学、React/Motion 技术栈、7 日周网格拖拽与涟漪预览、与参考原型的差异修正 | [`hci-and-frontend.md`](hci-and-frontend.md) |
| **首期工程约束与无 Mock 测试标准** | 首期范围（统一账号单人/多人同构、仅 SQLite、项目内 `venv`、生产零 Mock）、AST 边界门禁、SQLite 表清单、L0–L4 测试门禁与二期演进路线 | [`engineering-and-testing.md`](engineering-and-testing.md) |

---

## 1. 产品核心理念与非目标

**OnCue**（备选名：Baton）是一个基于 **LangGraph** 的开源 AI 原生多人动态备忘与排期协调引擎——平时安静隐身，前置条件就绪或需要人类决策时精准发出提示（Cue）。

### 1.1 三大核心能力（Core Value）

1. **宽进严出的结构化转换**：允许发起人倾倒任意杂乱文字（一句话、群聊粘贴、多篇会议纪要与文件），但强制向执行者交付极简四要素微卡片（扫读决策耗时 ≤ 3 秒）。
2. **“事的依赖”与“人的时间/隐私”双维联动**：底层维护全队共享的任务依赖与状态真相，视觉上为每个人裁剪出一份跨团队唯一的干净个人排期；上游完成自动解锁下游，排期撞车先拦发起人或由本人居中腾挪，且严格保护个人与跨团隐私。
3. **确定性内核与规范化事实引用**：LLM 仅在语义抽取、按需冷库检索、模糊目标规划与多方冲突试算时介入；所有身份归属、时间换算、冲突扫描、提醒触发、权限隔离、事实同步与跨团安全裁剪均由确定性代码兜底。

### 1.2 明确的非目标与工程红线（Non-Goals）

* **不做聊天软件**：不自建群聊、好友体系、已读回执或重型甘特图编辑后台。
* **不做长聊天上下文硬吞**：禁止将未经切分的历史群聊全文直接塞入 LLM Prompt。
* **不做玄学打分与黑盒调参**：禁止使用“人物匹配置信度阈值”、“提醒价值打分模型”、“任务优先级黑盒评分”或“后台静默修改用户作息记忆”。
* **生产代码严禁 Mock（No Mock）**：不在生产代码或 UI 中内置模拟 LLM、虚假拆解或预设演示假账号切换；AI 能力通过真实 BYOK 配置接入，未配置时确定性能力 100% 可用，LLM 端点确定性返回 `LLM_NOT_CONFIGURED`，一切可控替身严格限定在测试目录内。

---

## 2. 四层单向解耦架构（Strict One-Way Dependencies）

系统采用严格单向依赖的分层架构（下层绝不感知上层），并辅以 `infra/` 基础设施实现层与自动化 AST 边界测试，为 Web SPA、桌面/移动端 C/S、CLI、MCP Server 及外部第三方应用提供统一的 Headless 协议：

| 架构层 | 代码目录（`core/backend/oncue/`） | 职责边界 | 依赖与隔离约束 |
| ----- | ----- | ----- | ----- |
| **1. 确定性领域内核** | `domain/` | 纯 Python 业务引擎与领域端口（Ports / Commercial SPI）：状态机、DAG 依赖计算、全局忙闲冲突扫描、涟漪余量试算、规范化事实同步、`ContextBuilder`、三档空间隔离、脱敏裁剪、冷却与防抖提醒。 | **零 LLM、零 LangGraph、零 FastAPI、零 SQLite/ORM 驱动**；拔掉大模型仍可独立运行与通过 L1 单测。 |
| **2. LangGraph 编排层** | `orchestrator/` | 将 `domain/` 的查询与试算包装为受限 Tools，编排 **3 张互不耦合的独立图**：`IngestGraph`、`PlannerGraph`、`NegotiationGraph`。 | 仅依赖 `domain/` 端口与 `langgraph`；**严禁直写 SQL 或直连 IM SDK**。通过 Persistence / Stores / Interrupts 持久化跨轮状态。 |
| **3. API 网关层** | `api/` | FastAPI 薄路由层，对外暴露版本化 **REST (`/api/v1/*`) + SSE (`/api/v1/me/events`, `/api/v1/scopes/{scope_id}/events`) + OpenAPI + MCP Server**。执行双路径分发：约 80% 确定性操作直通 `domain/`；约 20% 语义拆解、模糊规划与多方协商路由至 `orchestrator/`。 | 依赖 `domain/` 与 `orchestrator/`，不承载复杂状态机逻辑与裸 SQL；所有异常映射为 RFC 7807 `application/problem+json`。 |
| **4. 客户端与开放通道** | `core/clients/`、`adapters/` & `extensions/` | React 19 生产级 Web SPA（`core/clients/web/`）、CLI、第三方集成，以及基于 7 大 Python SPI（`ChannelAdapter`、`IngestionParser`、`CalendarSyncAdapter`、`DomainEventHook`、`CommercialExtension` 等）的插件生态。 | **仅依赖 `/api/v1/*` 契约或标准 SPI Protocols**，彼此完全隔离。 |
| **基础设施实现层** | `infra/` | 依赖注入与驱动适配层：首期提供基于 **SQLite（WAL + FTS5 + `SqliteSaver`）** 的 `UnitOfWork`/仓储实现与真实 BYOK `LLMProvider`（OpenAI-compatible / Ollama）；二期可零侵入插拔 PostgreSQL 等实现。 | 实现 `domain/ports` 与 `adapters` 契约，在启动装配期注入上层。 |

---

## 3. 核心领域数据模型（Canonical Schemas）

**关键模型解耦**：`User`（全局人、个人私有空间、全局忙闲总线）与 `Scope`（团队/项目空间）相互独立，一人可加入多个独立团队，但时间线全局唯一（无分身）。**单人与多用户共享同一套完整账号体系与核心模型：1 个注册账号搭配未关联的 `SHADOW` 虚拟席位即为平滑个人使用，N 个注册账号在注册或登录后通过邀请链接明确确认接受认领，即演进为完整多人协作。**

### 3.1 全局用户、偏好与忙闲总线（`User`, `UserPreference`, `UserAvailability`）

* `user_id: str`：全局唯一主键。
* `auth_identity`: 统一的账密/邮箱身份凭证（`scrypt` 密码哈希与多端会话 `AuthSession`管理），首名注册用户自动初始化 `default` 工作空间与 `personal/{user_id}`；后续新成员支持独立注册（注册接口可选携带 `invite_code`，仅用于 `invite_only` 准入与原子账号绑定，不自动入组或认领 `SHADOW` 席位；登录接口不再接受 `invite_code`），须在注册或登录后明确确认接受工作区邀请，才加入工作区并认领历史任务。
* `personal_scope_id: str`：每人天生自带的私有空间 `personal/{user_id}`，用于记录私事备忘，**100% 仅本人会话或本人的 PAT 可见（Bot 不可读）**。
* `work_preset: WorkPreset`、`work_start_min` / `work_end_min`：个人显式作息档位（如 `STANDARD_9_18`、`DEV_10_20` 或自定义起止），全局生效。
* `timezone: str`：IANA 时区（如 `Asia/Shanghai`），时间确定性换算必读。
* `quiet_hours: tuple[int, int] | None` & `cooldown_minutes: int = 240`：免打扰静默窗口与同任务重复通知冷却窗（默认 4 小时）。
* `platform_uids: dict[str, str]`：外部平台绑定 ID（如 `{"feishu": "ou_xxx", "discord": "123"}`）。
* `global_time_blocks: list[TimeBlock]`（**全局忙闲总线**）：
  * 无论用户在私有空间记了私事（如“周四 15:00–18:00 医院”）、在团队 A 点击 `[接受]` 任务，还是通过外部日历适配器同步了外部忙碌区间，均自动在全局时间线上生成占用块；
  * 每个 `TimeBlock` 带唯一刚性属性 `rigidity: Literal["HARD_LOCK", "NEGOTIABLE"]`：**所有团队任务与普通待办默认均为 `NEGOTIABLE`（可协商）**，由用户在卡片上**手动点击锁图标一键上锁**切换为 `HARD_LOCK`（刚性不可动，同时防他团插队与防 AI 静默改期），再次点击即可随时解锁；
  * **绝对脱敏铁律**：任何其他团队的排期雷达、冲突错误详情或跨团通知查询时，**严禁暴露来源 `scope_id`、团队名、任务标题或私事原因**，仅返回 `(start_at, end_at, rigidity)`。

### 3.2 作用域、成员绑定与认证主体（`Scope`, `ScopeMember`, `Principal`）

* `scope_id: str`：树状或稳定主键，如 `org/project-x/backend`（单人/MVP 默认为 `default`）。
* `parent_scope_id: str | None`：父作用域，用于同项目下公共事实继承。
* `liaison_user_id: str`：本空间对外接口人（跨组/联邦协同的默认投递目标）。
* `default_work_preset: WorkPreset`：团队级默认作息档位（当成员未设个人档位时兜底）。
* `version: int` & `extensions: dict[str, dict[str, Any]]`：乐观锁版本号与第三方命名空间扩展字段。
* `ScopeMember`（成员在具体空间内的投影）：
  * `user_id: str`、`display_name: str`、`unique_aliases: list[str]`（本 Scope 内强制唯一防重名）；
  * `status: Literal["ACTIVE", "SHADOW"]`：
    * `ACTIVE`：已入驻真实用户，接收确认卡与提醒；
    * `SHADOW`：单人或预分配场景下的影子成员（未入驻），不发外部通知、不阻塞在待确认，由创建者代管状态；一旦用户通过邀请链接或定向邀请明确确认接受认领，**原子原地无缝转为 `ACTIVE` 并接管名下所有卡片与忙碌块**。
* `Principal`（统一权限主体）：无论请求来自浏览器 Session、个人访问令牌（`oc_pat_*`）、空间机器人（`oc_bot_*`）还是联邦契约桥（`oc_brg_*`），均解析为携带 `permissions` 与 `allowed_scope_ids` 的 `Principal` 交由 `domain/` 裁剪数据。

### 3.3 三档空间隔离模型（`ScopeLink`）

任意两个空间之间的协同边界由单一确定性枚举 `tier` 控制，严禁模糊越权（界面展示对应中文标签 `共享` / `隔离` / `外部`），且**REST / SSE / Webhook / MCP / `ChannelAdapter` 必须严格遵循同一隔离裁剪规则**：

| 现实关系 | `tier` 枚举（界面标签） | 任务细节可见性 | 成员名单与排期雷达 | 公共事实表 | 协调方式 |
| ----- | ----- | ----- | ----- | ----- | ----- |
| **同小组的不同组件**（如支付 vs 鉴权模块） | `SHARED`（共享） | 互相完全可见，仅视图按组件标签过滤 | 共享同一花名册，直接 `@任何人` 派活与预热 | 完全共享同一份事实表 | 直接建任务与依赖边，无需契约卡 |
| **同项目的不同工作小组**（如前端组 vs 后端组） | `SCOPED`（隔离） | 组内任务对外黑盒，仅暴露对外契约卡 | 跨组默认仅对接接口人，不越权查询或指派对方内部成员 | 继承父项目公共事实，各自维护组内私有事实 | 通过接口人流转跨组契约卡 |
| **两家公司的甲乙方**（独立外部组织） | `FEDERATED`（外部） | 严格绝对隔离，仅同步桥接的那一张契约卡 | 完全不可见对方成员名单、组织架构与内部日程（`radar` 接口禁用） | 完全隔离不继承，仅共享契约卡交付物链接 | 通过外部契约桥（`FederationBridge`）单卡同步状态 |

### 3.4 规范化公共事实表（`CanonicalFact`）

* `fact_id: str`：不可变稳定主键（如 `fact_repo_backend`）。
* `scope_id: str`：所属作用域（`SHARED` 共享、`SCOPED` 仅继承父级、`FEDERATED` 严禁继承）。
* `label: str`、`definition: str`（唯一语义说明防同义词冲突）、`value: str`、`version: int`、`semantic_version: int`。
* `extensions: dict[str, dict[str, Any]]`：开放命名空间扩展载荷。
* **指针引用与同步规则**：任务卡只存 `fact_refs: list[str]`（不硬拷贝 `value`）。更新时必须显式区分 `value_only` 与 `semantic_definition`：仅改 `value` 时所有引用卡片零 LLM 自动同步并亮 `已更新`；修改 `definition` 时递增 `semantic_version`，通过反向索引精确标记未确认卡片 `关联事实语义已变，请核对`。

### 3.5 结构化任务微卡片（`TaskCard`）与跨团腾挪事务（`RebalanceTransaction`）

每张 `TaskCard` 严格锁死四要素，杜绝长文段落：

* `task_id: str`、`scope_id: str`、`creator_id: str`、`assignee_id: str | Literal["UNASSIGNED"]`、`pending_handoff_to: str | None`
* `state: Literal["PENDING_CONFIRM", "WAITING", "READY", "CONFLICT", "DONE", "CANCELLED_NOTICE"]`
* **要素 1（做什么）**：`title: str`（动词开头，按 Unicode 东亚视觉宽度上限 **`30` 视觉单位**，即 `<= 15` 汉字或 `<= 30` 英文字符，保持与用户输入同语种输出）、`checklist: list[str]`（`<= 3` 条，每条 `<= 50` 视觉单位，即 `<= 25` 汉字或 `<= 50` 英文字符）。
* **要素 2（交什么与时间）**：`deliverable: str | None`、`due_at: datetime | None`、`duration_minutes: int = 60`、`time_mode: Literal["EXACT", "FLEXIBLE", "TBD"]`、`flex_window_end: datetime | None`、`rigidity: Literal["HARD_LOCK", "NEGOTIABLE"]`。
* **要素 3（上下游与资料锚点）**：`depends_on: list[str]`（硬 AND 前置，入库强检有向无环）、`fact_refs: list[str]`、`missing_slots: list[MissingSlot]`（≤ 2 个虚线空槽位）。
* **控制、并发、溯源与开放扩展字段**：
  * `version: int`（乐观锁版本，映射 `ETag` / `If-Match`）；
  * `locked_fields: set[str]`（人工修改锁，AI 严禁静默覆写，支持显式解除）；
  * `pending_diff: dict[str, Any] | None`（`READY` 实质变更后保存前后字段快照供 3 秒重确认）；
  * `source_spans: list[SourceSpan]`、`contract_bridge_id: str | None`、`upstream_cancelled: bool`、`last_notified_at: datetime | None`；
  * `external_refs: dict[str, str]`（外部系统主键索引，如 Jira/GitHub Issue）与 `extensions: dict[str, dict[str, Any]]`（单实体上限 16KB）。

`RebalanceTransaction`（跨团两阶段腾挪事务实体）：

* `rebalance_id: str`、`user_id: str`、`team_a_task_id: str`、`team_b_scope_id: str`、`team_b_creator_id: str`、`team_b_payload: dict[str, Any]`
* `proposed_new_start_at: datetime`、`proposed_new_end_at: datetime`、`slack_summary: str`
* `status: Literal["PENDING_USER", "AWAITING_TEAM_A", "COMPLETED_DEFER", "COMPLETED_HANDOFF", "DECLINED", "WITHDRAWN"]`
* `attempt_count: int`、`last_rejection_reason: str | None`、`version: int`

---

## 4. 有限状态机、边界流转与跨团排期腾挪

### 4.1 状态定义与合法流转（6 状态 · 11 标准动作）

统一动作枚举为：`accept`、`request_reschedule`、`complete`、`undo_complete`、`handoff`、`complete_and_relay`、`toggle_rigidity`、`cancel`、`ack_cancel`、`fill_slot`、`request_slot_fill`。

| 状态枚举 | 界面展示名 | 含义 | 个人总排期视图表现 | 触发下一状态的确定性事件 |
| ----- | ----- | ----- | ----- | ----- |
| `PENDING_CONFIRM` | **待确认** | 刚派发、转派或 `READY` 需求实质变更，待执行者/接口人确认 | 待处理区 / 顶部提示条 | 点 `accept` → 前置全 `DONE` 转 `READY`，否则转 `WAITING`；点 `request_reschedule` → 转 `CONFLICT`；点 `cancel` → 静默归档。 |
| `WAITING` | **等待前置** | 已确认接收，但存在未完成的 AND 前置任务 | 排期主列表（视觉轻化，显示 `等待：小王 1/2`） | 所有 `depends_on` 变为 `DONE` → 自动转 `READY` 并触发唯一一次解锁提醒（受 5 秒防抖窗保护）。 |
| `READY` | **可执行** | 前置就绪，当前可直接推进 | 排期主列表（正常高亮） | 点 `complete` → 转 `DONE`；点 `complete_and_relay` → 原卡 `DONE` 并建接力新卡；修改实质字段 → 退回 `PENDING_CONFIRM`；点 `cancel` → 转 `CANCELLED_NOTICE`；遇硬冲突/延期 → 转 `CONFLICT`。 |
| `CONFLICT` | **排期冲突** | 时间撞车、执行者申请改期、上游延期或跨团紧急协调 | 待处理区 / 顶部提示条（高亮） | 发起人或本人确认调整方案并通过 `accept` 或 `Command(resume=...)` 恢复 → 回到 `READY` / `WAITING` / `PENDING_CONFIRM`。 |
| `DONE` | **已完成** | 已完成，移出热图谱进入历史冷表 | 默认隐藏（可查归档） | 释放全局忙碌块并重算下游；若在撤销有效期内点 `undo_complete`，恢复回 `READY` 并同步撤回尚未投递的下游解锁提醒。 |
| `CANCELLED_NOTICE` | **已取消** | 已处于 `READY` 的任务被发起人取消，防无效投入 | 待处理区强提示（任务已终止） | 执行者点 `ack_cancel` → 归档、释放忙碌块并标记下游 `upstream_cancelled = true`。 |

### 4.2 跨团队紧急协调的两阶段腾挪（Two-Phase Rebalance）

当团队 B 的紧急任务撞上某成员在团队 A 的 `NEGOTIABLE` 排期时，严禁团队 B 越权修改团队 A 任务，亦严禁泄露任何一方信息，全程由**夹在中间的本人**一键居中协调：

1. **紧急请求送达本人（`PENDING_USER`）**：团队 B 在排期雷达看到 `已有安排（可协商）` 后触发跨团协调，本人待处理区收到并排的「跨团冲突裁决卡」（团队 A 原任务 + 确定性算出的下游时间余量结论 vs 团队 B 紧急任务）。
2. **本人一键选择 3 种调整方案之一**：
   * **`defer`（接受团队 B，向团队 A 申请顺延至 `T`）**：纯代码基于团队 A 下游依赖余量算出无雪崩的最早空档 `T`，进入中间态 `AWAITING_TEAM_A` 并为目标新时段加上防并发双花临时锁；
   * **`handoff`（接受团队 B，将团队 A 任务转派 `@某人`）**：先校验新人雷达空闲，复用中途转派规则；
   * **`decline`（婉拒团队 B）**：保留团队 A 原排期并通知团队 B 改期或换人。
3. **两阶段事务提交、撤回与回滚（双向保密）**：
   * 系统向团队 A 发起人推送顺延确认卡时，**理由仅写“因突发高优排期冲突”，绝不提及团队 B 名称、任务内容或人员**，仅客观注明“顺延至 `T` 不影响下游节点”；
   * **团队 A 审批前**：本人拥有随时 `withdraw` 撤回顺延申请的控制权，撤回后释放临时锁并回到 `PENDING_USER`；
   * **团队 A 点 `approve`（同意顺延）**：团队 A 卡片改期至 `T`、原时段释放、团队 B 紧急卡自动确认生效为 `READY`（事务进入 `COMPLETED_DEFER`）；
   * **团队 A 点 `reject`（维持原时间）**：事务原子回滚并释放临时锁，退回 `PENDING_USER`（由本人改选转派/婉拒，或由 `NegotiationGraph` 重算新空档）。

### 4.3 五大高频边界硬规则

1. **中途转派 / 扁平拆卡**：当前负责人与发起人均可发起 `handoff` 并触发新人雷达冲突检查；**在新人点 `accept` 前，原负责人仍为兜底人**；接手后下游自动改挂。拆卡不做父子嵌套，采用 `complete_and_relay`（完结并接力 `@某人`）——原卡直接变 `DONE`，生成 `depends_on=[原卡]` 的新卡，原下游自动改挂至新卡末尾。
2. **需求实质变更与取消**：
   * **实质变更判定集合**：当任务处于 `READY` 时，若由其他人修改且命中 `{title, checklist, deliverable, due_at, depends_on}` 任意字段，**确定性退回 `PENDING_CONFIRM` 并生成 `pending_diff`**；本人修改、个人空间、未指派任务及 `SHADOW` 虚拟成员任务豁免额外确认（仍遵守依赖与排期规则）。修改 `PENDING_CONFIRM` / `WAITING` 任务则原地更新并标 `已更新`；
   * **取消**：未进入执行（`PENDING_CONFIRM` / `WAITING`）时 `cancel` 直接静默归档；已进入执行（`READY`）时 `cancel` 转 `CANCELLED_NOTICE` 并推送高优终止提醒。
3. **多对一汇聚依赖**：严格执行硬 AND 逻辑。部分前置完成仅静默刷新进度数字（`等待：1/2 · 差阿杰`），绝不提前打扰；最后一个前置完成时一次性转 `READY` 并入队唯一一次解锁提醒。
4. **跨组/联邦契约**：`SCOPED` 与 `FEDERATED` 契约卡内部拆解对外黑盒不可见；跨组/全局硬约束须经对应组接口人或 `FederationBridge` 确认生效。
5. **弹性待办（`time_mode == "FLEXIBLE"`）**：不编造具体时刻、不占全局忙碌块、不报时间冲突，收在个人视图底部的 **`弹性待办`** 折叠区，不触发普通临期提醒（注：现行实现暂不新增弹性窗口提醒机制，与早期草案不同）。

---

## 5. 确定性引擎规则（零玄学打分）

### 5.1 身份与视角对齐（4 场景硬矩阵）

每条自然语言或适配器输入必须携带视角元数据 `PerspectiveMeta(speaker_id, addressee_id, input_mode)`：

| 输入场景 | 视角元数据来源 | 确定性归属规则 |
| ----- | ----- | ----- |
| **1. 自己对着输入条打字** | `speaker = Me, addressee = System` | “我”与无主语祈使句（如 `明天测投影仪`）**100% 归属为 `Me`**；明确 `@人` 归该人；出现“你去…”且无 `@人` 落 `UNASSIGNED`。 |
| **2. IM Adapter 私聊消息** | 平台原生 `sender_uid` / `receiver_uid` | 直接按平台 UID 硬映射（说话人的“我”= 发送者，“你”= 接收者）。 |
| **3. 手动粘贴他人私聊片段** | 前端检测含第二人称代词（`你/你们/您/you/your/あなた`）且无发言人头时，浮现 1 行视角胶囊 | 默认高亮 `[他人发给我：“你”=我]`，可一键切换 `[我发给他人：选对象▾]` 或 `[多人混聊]`，补齐硬元数据后再送内核。 |
| **4. 群聊/多语种/指代不明** | LLM 输出结构化 `assignee_relation`（`self`/`addressee`/`delegated_member`/`outsider`/`ambiguous`/`unspecified`）及成员候选 ID | 由 `domain/` 确定性内核核验白名单、原文提及证据（`_is_member_grounded`）、同姓/重名歧义（`_has_ambiguous_name_reference`）与外部人员拒绝兜底；**凡歧义或成员外委派一律收敛为 `UNASSIGNED`**，交由人在核对视图 1 秒点选。 |

### 5.2 时间确定性换算

* LLM 禁止自行换算“下班前”是几点，只能输出：`exact_datetime`，或 `(date, anchor)`（`anchor ∈ {WORK_START, NOON, WORK_END, EVENING}`），或 `TBD` / `FLEXIBLE`。
* 纯 Python 确定性函数注入当前精确时间与用户 `timezone`，按 **个人作息档位 > Scope 默认档位** 查表换算成精确带时区 `datetime`；无法锚定的模糊词直接落 `TBD`。

### 5.3 防打扰提醒（三条硬触发 + 冷却窗 + 5 秒撤销防抖窗）

仅在以下 3 个确定性条件满足，且距离 `last_notified_at` 超过冷却期（默认 4 小时），且不在接收人 `quiet_hours` 静默时段时触发推送（静默时段内自动排队至次日 `WORK_START`）：

1. 上游任务变为 `DONE`，导致下游任务从 `WAITING` 切换为 `READY`（**入队时带 5 秒撤销防抖窗 `Undo Grace Window`，5 秒内发起人执行 `undo_complete` 则自动取消发送**）；
2. 任务进入 `CONFLICT`（含跨团紧急协调）或 `CANCELLED_NOTICE`；
3. `time_mode == "EXACT"` 且 `due_at` 非空、状态为 `READY` 或 `PENDING_CONFIRM`（执行人为有效非 `SHADOW` 成员），距 `due_at` 不足预警阈值（默认 2 小时；`WAITING`、`CONFLICT`、`DONE`、`CANCELLED_NOTICE`、`TBD` 与 `FLEXIBLE` 不触发普通临期提醒）。用户修改提醒、免打扰、作息或时区偏好后会重排待发提醒；同一任务、接收人及截止时间最多发送一次临期提醒（修改 `due_soon_minutes` 或 `cooldown_minutes` 不会重复触发），任务实际改期（含联邦桥同步）会取消旧提醒并允许针对新截止时间重新提醒。派发前服务端会再次核对当前提醒偏好、免打扰时段、任务状态、执行人、时间模式与剩余窗口，顺延或取消失效（含顺延至截止时间及之后）的提醒；实际派发时会依据最新任务标题、剩余时间与接收人语言重新生成 `DUE_SOON` 的标题和正文，确保通知中心与 SSE 推送一致。（注：历史草案曾仅列 `READY` 并设想弹性窗口提醒，现行实现统一以本条规则为准。）

---

## 6. 规模化 `ContextBuilder` 与 LangGraph 三图编排

### 6.1 确定性 `ContextBuilder`（位于 `domain/`）

* **空间与隔离分区**：严格依据 `scope_id` 与 `ScopeLink.tier` 裁剪上下文——`SHARED` 加载同组全员与事实；`SCOPED` 仅加载本组核心成员、兄弟组接口人及父项目公共事实；`FEDERATED` 严禁加载外部组织任何人员与事实；
* **冷热分离**：默认只查询 `state != "DONE"` 的热任务图谱，确保单次默认上下文严格锁在 **≤ 2K Token**。

### 6.2 LangGraph 三张独立编排图（位于 `orchestrator/`）

所有图均通过调用 `domain/` 暴露的 Service/Tools 读写数据，且系统 Prompt 均源自数据库版本化模板（[`domain/prompts.py`](../../core/backend/oncue/domain/prompts.py) 注册表 + `prompt_templates` 表，支持管理后台热更新与回滚），互不耦合；若系统与当前用户未配置可用真实 LLM，编排入口直接返回 `503 LLM_NOT_CONFIGURED`（**绝不执行 Mock 伪拆解**）：

1. **`IngestGraph`（摄入拆解、按需检索与意图分流图）**：
   * 处理中/英/日及混合语种口语输入、短记录或超长会议纪要（`mode="batch"` 或 `> 2,000` 字符走 `ArchiveQueryPlan` + Map-Reduce 分片去重，结果进暂存盒）；
   * **按需工具回路（On-Demand `tool_requests`）**：短/常规输入不再前置额外大模型检索规划轮次，而是在 `extract_tasks` 中按需输出 `search_archive_tasks` / `lookup_fact` 请求进入有界 1 轮 `execute_tools -> extract_tasks` 回路，节省零引用场景 1 次往返延迟；
   * **跨语种自动意图分流（`mode="auto"`）**：依据模型结构化 `detected_intent`（`extract` / `plan`）而非硬编码中文关键词切换至 `PlannerGraph`，并在 `SqliteSaver` 使用 `{run_id}:{graph_name}` 隔离检查点；
   * **神经符号收敛校验（`domain.reconcile()`）**：核验 `assignee_relation`、同姓/重名与外部人员拒绝、`flex_window_end` 确定性 `TBD -> FLEXIBLE` 升级以及 30/50 视觉宽度裁剪。
2. **`PlannerGraph`（模糊目标自检规划图）**：
   * 当发起人输入高层模糊目标（如“规划下周五 50 人沙龙分工”）时触发；
   * 执行 **Plan → Verify → Fix 闭环**：LLM 生成初始 DAG 草案 → 调用 `domain.check_conflicts()` 自检成员忙闲与时间依赖冲突 → 若存在硬冲突自动调整排期重算，直至零硬冲突后通过 `interrupt()` 提交发起人核对确认。
3. **`NegotiationGraph`（多方冲突试算与长周期协商图）**：
   * 负责跨天确认、跨团两阶段腾挪事务以及多方复杂撞车；
   * 遇到多方撞车（如原顺延方案被团队 A 拒绝）时，Agent 节点自主调用 `domain.get_member_radar` 与 `domain.simulate_ripple` 反复试算 2–3 套无雪崩调整方案，经 `interrupt()` 交付人类决策并支持通过 `SqliteSaver` 持久化跨天多轮 `Command(resume=...)` 恢复。

---

## 7. 前端工程、HCI 微交互与无障碍总览

> 完整细节与交互红线参见 [`hci-and-frontend.md`](hci-and-frontend.md)。

* **生产级工程栈（`core/clients/web/`）**：React 19 + TypeScript + Vite（路由与弹层按需代码分割 + Rollup vendor 分包）+ Tailwind CSS v4 + Radix UI / shadcn/ui + Lucide React + Motion（`motion/react`）+ TanStack Query + Zustand + 原生 `EventSource`（带 `Last-Event-ID` 断点续传与全局通知中心同步）。严禁使用手写原生 HTML/JS 或 CDN 运行时脚本。
* **核心交互亮点与体验打磨**：
  * **Notion Calendar × Linear Light 极简质感**：零解释文案，3 秒扫读微卡片；列表页 `980px` 舒适宽，完整 **7 日周网格**自适应扩至 `1280px` 并支持拖拽改期、15 分钟吸附、边缘调时长与 200ms 停顿实时涟漪虚线预览；
  * **CJK IME 绝对友好 Composer**：`/` 与 `@` 双语补全严格受 `isComposing` 保护；无发言人头含“你”精准浮现视角胶囊；150ms 防抖脱敏雷达支持一键替换为最近空闲时段；流式阶段进度可取消且不阻塞浏览；
  * **零后悔直接操作**：乐观更新 + 5 秒倒计时撤销 Toast（配合后端 5 秒通知防抖窗）；Inspector Drawer 全字段内联编辑自动锁定 `locked_fields`、展示实质变更 Diff 对比、支持 `完结并接力` 与新人雷达预检；
  * **全局动效与键盘优先**：全交互 120–240ms 阻尼弹簧微反馈，自动遵守 `prefers-reduced-motion: reduce`；支持 `⌘K`/`Ctrl+K` 全局命令面板与全套键盘单键跳转。

---

## 8. 开放扩展接口、测试体系与阶段演进

> 接口全量契约参见 [`extensibility-and-api.md`](extensibility-and-api.md)；工程目录、SQLite 表与测试门禁参见 [`engineering-and-testing.md`](engineering-and-testing.md)。

### 8.1 标准化开放协议

* **REST API v1 & OpenAPI 3.1**：提供 `/api/v1/capabilities` 能力自发现、RFC 7807 机器错误码、`ETag`/`If-Match` 乐观锁、`Idempotency-Key` 24 小时幂等窗口、Cursor 分页与零 LLM 结构化任务直建端点；
* **令牌与插件 SPI**：支持个人 PAT（`oc_pat_*`）、空间 Bot（`oc_bot_*`，禁读私事）与联邦桥密钥（`oc_brg_*`）；基于 `importlib.metadata.entry_points` 自动发现 `ChannelAdapter`、`LLMProvider`、`CalendarSyncAdapter`、`IngestionParser`、`DomainEventHook`、`StorageBackendFactory` 与 `CommercialExtension`（商业计费扩展 SPI，`extensions/`）7 类插件；
* **事件总线、通知中心、MCP 与联邦桥**：内置 `Last-Event-ID` 断点续传 SSE（含 `"*"` 全员配置/通知广播）、持久化通知中心（`user_notifications`）、HMAC-SHA256 签名与指数退避重试的 Outbound Webhooks、标准 iCalendar (`.ics`) 订阅源、内置 MCP Server 与零信任单卡 `FederationBridge`。

### 8.2 分阶段实施路线（首期约束与二期工程化）

1. **首期版本（Phase 1：Open-Core 分层 + 统一账号单人/多人同构，SQLite 单栈先行）**：
   * 同一套后端与前端采用**统一的账号与会话模型**：完整覆盖账号注册、登录、资料维护、改密、多会话管理、邀请预览以及 `SHADOW → ACTIVE` 原子认领；单人使用时只需一个账号，对外部协作者使用未关联 `SHADOW` 席位即可，无需切换运行模式；
   * 持久化限定采用 **SQLite（WAL + 外键强约束 + FTS5 + `SqliteSaver`）**，通过 `infra/sqlite/` 实现 `domain/` 仓储协议，确保核心零 SQLite 耦合；
   * 开发与依赖严格遵循项目内 **`venv`（`.venv/`）** 与 `core/clients/web/node_modules` 隔离；
   * **不提供 Mock，只提供测试**：严禁生产代码内置 Mock 数据或假模型；通过 L0（AST 架构边界 + `ruff` + `mypy --strict`）、L1（`domain/` ≥ 90% 纯单测）、L2（FastAPI + 真实 SQLite 集成测）、L3（`tests/orchestrator/` 受控测试及 `@pytest.mark.live_llm` 真模型验收）与 L4（Vitest + Playwright E2E）保障高质量交付。
2. **二期工程化部署升级（Phase 2+：高并发团队自部署与云托管）**：
   * 依赖工具升级为 `uv` + `uv.lock`；
   * `oncue.storage.backend` 平滑切换至 **PostgreSQL 16 + Alembic 迁移 + `PostgresSaver` + `LISTEN/NOTIFY`/Redis** 支撑多 Worker 水平扩展；
   * 交付多阶段 `Dockerfile`、`docker-compose.yml`、OpenTelemetry 链路追踪、Prometheus 指标与自动化全量数据备份归档。
