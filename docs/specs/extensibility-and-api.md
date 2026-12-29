# OnCue 第三方开发接口、开放协议与插件扩展标准

> [!NOTE]
> **历史设计规格（Phase 1 基线）**：本文档保留自早期设计阶段，部分细节（如 SQLite-only 约束、早期的 11 动作/7 SPI/5 Prompt 计数及早期视觉配色）已被后续迭代演进。当前运行契约、API 规范与扩展接口请以 [`docs/guides/`](../README.md)、实时 `/api/v1/openapi.json` 及 `core/backend/oncue/domain/` 源码为准。

> **文档状态**：权威规范（与 [`spec.md`](spec.md) 同效）  
> **适用对象**：第三方应用开发者、插件/通道贡献者、CLI/MCP/桌面端开发者、核心后端与网关工程师  
> **核心目标**：在不破坏确定性领域内核与跨团隐私脱敏铁律的前提下，提供**协议开放、能力可自发现、安全可审计、双向可集成**的通用扩展底座。

---

## 1. 开放架构定位与版本演进策略

OnCue 的全部外部能力均建立在严格的四层单向依赖架构之上：`api/` 与 `adapters/` 均作为无状态或薄协议适配层，所有业务校验、状态跃迁、权限裁剪与隐私脱敏**强制收口于 `domain/` 内核**，确保第三方无论通过 REST API、SSE、Webhook、MCP Server、外部通道插件还是联邦契约桥接入，均遵守完全一致的确定性语义。

### 1.1 API 版本策略

* **URI 主版本化**：所有 HTTP 端点与 SSE 流统一挂载于 `/api/v1/*`；系统探针（`/healthz`、`/readyz`）除外。
* **机器可读契约导出**：
  * `GET /api/v1/openapi.json`：自动导出完整 OpenAPI 3.1 规范（含全部请求/响应 Schema、安全方案与扩展枚举），作为 TypeScript、Python、Go、Rust 等客户端 SDK 自动生成的唯一事实源。
  * `GET /api/v1/schemas/events.json`：导出 `DomainEvent` 与 Webhook/SSE Payload 的 JSON Schema 集合。
* **向后兼容红线**：
  * 在同一主版本（`v1`）内，**仅允许向响应体新增可选字段**，严禁删除字段、变更既有字段类型或收窄枚举取值；
  * 请求体新增字段必须具备合理默认值或为可选项；
  * 任何字段或端点拟废弃时，必须先提前至少 1 个次版本标记 `deprecated: true`，并在响应头下发 `Deprecation: true` 与 `Sunset: <RFC 7231 Date>`。

---

## 2. 通用 HTTP / REST 协议规范

### 2.1 请求上下文与追踪头

| 请求头 / 响应头 | 方向 | 必填 | 语义与格式 |
| ----- | ----- | ----- | ----- |
| `Authorization` | 请求 | 视端点 | `Bearer <session_token \| oc_pat_* \| oc_bot_* \| oc_brg_*>` |
| `X-Request-ID` | 双向 | 可选/必返 | 客户端可传入 UUID/ULID；未传时网关自动生成并在响应头与错误体中回传 |
| `Idempotency-Key` | 请求 | 写操作推荐 | 长度 1–128 的 ASCII 幂等键（见 2.4 节） |
| `If-Match` | 请求 | 并发更新推荐 | 乐观锁前置版本，格式为 `"v{version}"`（如 `"v3"`） |
| `ETag` | 响应 | 资源端点必返 | 当前实体版本，格式为 `"v{version}"` |
| `X-OnCue-Locale` | 请求 | 可选 | 提示信息语言偏好，如 `zh-CN`（默认）或 `en-US` |

### 2.2 统一错误模型（RFC 7807 Problem Details 扩展）

所有 `4xx` / `5xx` 错误响应 `Content-Type` 固定为 `application/problem+json`，结构严格锁定如下：

```json
{
  "type": "https://oncue.dev/errors/HARD_LOCK_CONFLICT",
  "title": "Target time slot conflicts with a hard-locked schedule block",
  "status": 409,
  "code": "HARD_LOCK_CONFLICT",
  "detail": "该成员在 2026-12-03 15:00-18:00 已有不可调整的日程安排。",
  "instance": "/api/v1/tasks/t_123/actions",
  "request_id": "01JDX9K7A2M5N8P1Q4R6S7T8V9",
  "meta": {
    "conflicting_blocks": [
      { "start_at": "2026-12-03T15:00:00+08:00", "end_at": "2026-12-03T18:00:00+08:00", "rigidity": "HARD_LOCK" }
    ],
    "suggested_slots": [
      { "start_at": "2026-12-04T10:00:00+08:00", "end_at": "2026-12-04T11:30:00+08:00" }
    ]
  }
}
```

> **脱敏警告**：即便在错误详情 `detail` 与 `meta` 中，若冲突来源属于私有空间或其他非授权团队，**严禁返回冲突任务的标题、来源空间或原因**，仅允许返回脱敏后的时间区间与 `rigidity`。

#### 标准机器错误码表

| 错误码 `code` | HTTP Status | 触发条件与恢复指引 |
| ----- | ----- | ----- |
| `VALIDATION_ERROR` | `422` | 请求 Schema、字段长度（如标题 > 15 字、清单 > 3 条）或时区格式非法；`meta.fields` 给出逐字段错误 |
| `UNAUTHORIZED` | `401` | 缺失或无效的会话、PAT、Bot Token，或签名过期 |
| `INVALID_PASSWORD` / `PASSWORD_CONFIRM_REQUIRED` | `401` | 改密、敏感操作或管理员 Step-up 密码校验失败；**客户端不得据此注销当前有效会话** |
| `FORBIDDEN_SCOPE` | `403` | 当前 `Principal` 缺少所需权限点，或试图访问未授权 `scope_id` / 他人 `personal/{uid}` |
| `NOT_FOUND` | `404` | 资源不存在；**注：对无权探知的跨团私有资源可按最小暴露原则返回 `404` 或 `403`** |
| `VERSION_CONFLICT` | `409` | `If-Match` 版本与数据库当前 `version` 不一致；`meta.current_version` 与 `meta.current_etag` 返回最新值 |
| `IDEMPOTENCY_CONFLICT` | `409` | 相同 `Idempotency-Key` 携带了不同方法、路径或请求体哈希 |
| `INVALID_STATE_TRANSITION` | `409` | 当前任务或腾挪事务状态不允许执行目标动作；`meta.current_state` 与 `meta.allowed_actions` 指明合法路径 |
| `HARD_LOCK_CONFLICT` | `409` | 操作时段撞上 `HARD_LOCK` 忙碌块，且未显式允许强覆盖（他团永不可强覆盖） |
| `CYCLE_DETECTED` | `422` | 新增或修改 `depends_on` 将在任务 DAG 中形成有向环；`meta.cycle_path` 返回成环节点 |
| `LLM_NOT_CONFIGURED` | `503` | 调用了需要大模型的语义拆解/规划/试算接口，但系统与当前用户均未配置可用 LLM Provider（**无 Mock 降级**） |
| `LLM_UPSTREAM_ERROR` | `502` | 上游 LLM 服务超时、鉴权失败或返回无法通过 Schema 校验的结构化输出 |
| `RATE_LIMITED` | `429` | 触发接口或令牌限流，响应头附带 `Retry-After`（秒） |
| `BRIDGE_SIGNATURE_INVALID` | `401` | 外部联邦桥或入站 Webhook 的 HMAC-SHA256 签名验证失败或时间戳偏移超出 ±300 秒 |

### 2.3 统一 Cursor 分页契约

所有列表接口禁止使用不稳定 `offset` 分页，统一采用不透明 Cursor 分页：

* **查询参数**：`cursor: str | None`、`limit: int = 50`（最小 `1`，最大 `200`）。
* **响应包装**：

```json
{
  "items": [],
  "next_cursor": "eyJ2IjoxLCJrIjoiMjAyNi0xMi0wM1QxMDowMDowMFoifQ==",
  "has_more": true
}
```

### 2.4 乐观并发控制与幂等性

1. **乐观并发（`ETag` / `If-Match`）**：
   * `TaskCard`、`CanonicalFact`、`Scope`、`RebalanceTransaction` 均维护单调递增 `version: int`；
   * 写接口支持通过 `If-Match: "v{version}"`（或请求体 `expected_version`）声明预期版本；版本不匹配时事务原子中止并返回 `409 VERSION_CONFLICT`。
2. **写操作幂等性（`Idempotency-Key`）**：
   * 所有 `POST` / `PATCH` / `DELETE` 状态变更端点均支持 `Idempotency-Key`（特别是外部 Bot、Webhook 回调、移动端弱网重试与 `actions` 接口）；
   * 服务端持久化 `(principal_key, method, path, idempotency_key, request_sha256, response_status, response_body, expires_at)`，**默认保留窗口 24 小时**；
   * 同一 `Idempotency-Key` 且请求指纹一致时，不重复执行副作用，直接重放初次响应（附 `Idempotent-Replayed: true` 响应头）；指纹不一致则返回 `409 IDEMPOTENCY_CONFLICT`。

### 2.5 能力自发现端点（Capabilities Discovery）

任何第三方客户端（CLI、桌面/移动端 C/S、IDE 插件、MCP Server、第三方 SaaS 集成）连接实例时，均应优先请求免鉴权或弱鉴权的发现端点：

* `GET /api/v1/capabilities`

```json
{
  "api_version": "v1",
  "server_version": "0.1.0",
  "initialized": true,
  "registration_open": true,
  "storage_backend": "sqlite",
  "llm_configured": true,
  "llm_roles": {
    "extraction": true,
    "planning": true,
    "negotiation": true
  },
  "features": {
    "unified_accounts": true,
    "multi_user": true,
    "federation_bridges": true,
    "webhooks": true,
    "sse": true,
    "ics_feed": true,
    "mcp_server": true
  },
  "plugins": {
    "channels": ["web_sim"],
    "calendars": [],
    "parsers": ["plain_text", "markdown_minutes"]
  },
  "limits": {
    "max_ingest_chars": 200000,
    "batch_threshold_chars": 2000,
    "max_task_title_chars": 15,
    "max_checklist_items": 3,
    "max_checklist_item_chars": 25,
    "max_missing_slots": 2,
    "max_extensions_bytes": 16384
  }
}
```

---

## 3. 鉴权体系、作用域授权与隐私脱敏铁律

### 3.1 统一主体模型（`Principal`）

无论请求来自浏览器 Cookie/Session、个人访问令牌、集成机器人还是外部联邦桥，网关认证中间件必须将其统一解析为 `Principal` 并注入 `domain/` 调用上下文：

```python
@dataclass(frozen=True, slots=True)
class Principal:
    principal_type: Literal["user", "pat", "bot", "bridge"]
    user_id: str | None                 # bridge 与纯 scope bot 可为 None
    token_id: str | None                # session_id 或 api_token_id
    permissions: frozenset[str]         # 细粒度权限点集合
    allowed_scope_ids: frozenset[str] | None  # None 表示按成员所属 Scope 判定；非 None 时取交集
```

### 3.2 凭证类型与存储安全

| 凭证类型 | 前缀/载体 | 典型用途 | 作用域约束 |
| ----- | ----- | ----- | ----- |
| **用户会话（Session）** | HttpOnly Cookie / Bearer `oc_ses_*` | Web SPA、官方 C/S 客户端（单人/多人统一凭证） | 按用户在各 Scope 成员身份判定 |
| **个人访问令牌（PAT）** | `oc_pat_<random32>` | CLI、MCP Server、个人自动化脚本 | 可指定最小权限集与允许的 `scope_ids`，可设过期时间 |
| **Bot 凭证（Bot Token）** | `oc_bot_<random32>` | 个人、工作区或组织自动化集成 | 按 `bot_kind`（`personal` / `workspace` / `organization`）配合 `bot_scope_grants` 逐工作区授权；工作区与组织 Bot 禁止访问 `personal/{uid}`，个人 Bot 默认仅生成草稿待本人确认 |
| **联邦桥密钥（Bridge Secret）** | `oc_brg_<random32>` | `FEDERATED` 外部组织单卡同步 | **仅限读写所绑定的那一条 `contract_bridge_id` 状态与交付物链接** |

* **安全存储**：所有 `oc_pat_*`、`oc_bot_*`、`oc_brg_*` 仅在创建瞬间返回一次明文，服务端仅持久化 `token_prefix`（前 10 位用于 UI 识别）与 **SHA-256 哈希**，支持即时吊销与审计最后使用时间 `last_used_at`。

### 3.3 细粒度权限点目录

| 权限点 | 适用能力 |
| ----- | ----- |
| `schedule:read` | 读取个人总排期、空间排期视图与任务详情 |
| `tasks:read` | 检索任务列表、历史审计与冷库检索 |
| `tasks:write` | 结构化直建任务、编辑任务四要素、补充空槽位 |
| `tasks:act` | 执行 `actions` 状态流转（接受、完成、撤销、转派、上锁、取消等） |
| `facts:read` | 读取规范化公共事实与关联任务引用 |
| `facts:write` | 新增公共事实、修改 `value` 或修改 `definition` |
| `radar:read` | 查询团队成员脱敏排期雷达与推荐空档 |
| `ingest:run` | 触发 `IngestGraph` / `PlannerGraph` 及提交/恢复人工确认 |
| `rebalance:act` | 发起或响应跨团两阶段腾挪（仅允许代表本人或团队 A 发起人本人操作，Bot 默认禁用） |
| `scopes:admin` | 创建/编辑空间、邀请与管理成员、配置 `ScopeLink` 隔离关系 |
| `webhooks:manage` | 管理 Outbound Webhook 订阅、密钥轮换与重试投递 |
| `bridges:manage` | 生成/吊销 `FEDERATED` 外部联邦契约桥 |

### 3.4 领域层强制脱敏铁律（不可绕过）

`domain/` 内核在构造任何对外 DTO（无论返回给 REST、SSE、Webhook、MCP 还是 `ChannelAdapter`）前，强制执行以下裁剪：

1. **个人私事绝对隔离**：`scope_id == f"personal/{uid}"` 的任务卡片、`title`、`checklist`、`source_spans` 仅允许 `principal.user_id == uid` 且 `principal_type in {"user", "pat"}` 读取；任何 Bot 或同团队其他成员永不可读其内容。
2. **全局忙闲雷达脱敏**：调用 `get_member_radar` 仅返回 `(start_at, end_at, rigidity)`、所属时段脱敏标签（`HARD_LOCK` / `NEGOTIABLE`）与基于该雷达算出的推荐空档；**严禁出现来源 `scope_id`、来源团队名、任务 ID、标题或任何备注**。
3. **三档空间投影裁剪**：
   * `SHARED`：同组全员任务明细、花名册与公共事实互相可见；
   * `SCOPED`：仅返回本组内部任务 + 与本组对接的跨组契约卡；兄弟组内部未桥接任务与内部成员排期不可查询；
   * `FEDERATED`：仅返回桥接绑定的一张契约卡的必要字段（标题、截止时间、状态、交付物链接、最近更新时间戳），成员列表与组织结构返回空集。
4. **跨团腾挪双向保密**：团队 A 发起人收到的顺延审批卡与事件流中，仅包含团队 A 原任务、目标新时间 `T`、下游余量结论与统一脱敏理由（如 `"因突发高优排期冲突"`），**绝不携带团队 B 的 `scope_id`、名称、任务标题或发起人**。

---

## 4. 标准化 Headless REST API v1 完整契约

### 4.1 系统、认证与个人配置

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `GET /healthz` | 公开 / `api/` | 进程存活探针 |
| `GET /readyz` | 公开 / `api/` | 检查 SQLite 连通性、Schema 版本与插件注册表 |
| `GET /api/v1/capabilities` | 公开或已认证 / `api/` | 能力发现与限额元数据 |
| `POST /api/v1/auth/register` | 公开 / `domain/` | 统一账号注册（首位用户初始化 `default` 工作区；可选 `invite_code` 仅用于 `invite_only` 准入与原子账号绑定，写入 `bound_user_id` 并返回 `invite_bound: true`，不会自动加入工作区或认领 `SHADOW` 席位/历史任务；加入工作区及 `SHADOW → ACTIVE` 认领须在注册后由用户调用 `POST /api/v1/invites/{code}/accept` 或 `POST /api/v1/me/invites/{invite_id}/accept` 明确确认） |
| `POST /api/v1/auth/login` | 公开 / `domain/` | 账密或邮箱登录（v0.4.0 起不再接受 `invite_code`；新账号注册准入绑定请用注册接口，加入工作区请登录后显式接受邀请），签发 30 天 Session |
| `POST /api/v1/auth/logout` | 已认证 / `domain/` | 销毁当前会话 |
| `POST /api/v1/auth/logout-all` | 已认证 / `domain/` | 注销其他或全部活跃会话 |
| `GET /api/v1/auth/me` | 已认证 / `domain/` | 获取当前账号主信息与作息偏好 |
| `PATCH /api/v1/auth/profile` | `user` / `domain/` | 更新显示昵称与绑定邮箱（同步更新个人私有空间花名册） |
| `POST /api/v1/auth/change-password` | `user` / `domain/` | 校验旧密码并更换新密码，可选保留当前设备、自动注销其他会话 |
| `GET/DELETE /api/v1/auth/sessions` | `user` / `domain/` | 列出或踢出活跃登录会话 |
| `GET /api/v1/invites/{code}` | 公开 / `domain/` | 只读校验并预览邀请链接详情、来源团队、绑定状态（`bound`）与待认领 `SHADOW` 席位任务数 |
| `GET/POST/DELETE /api/v1/tokens` | 已认证 / `domain/` | 管理 `oc_pat_*` 与 `oc_bot_*` 令牌（仅创建响应返回明文 `token`） |
| `GET/PATCH /api/v1/me/preferences` | `user`/`pat` / `domain/` | 管理 `work_preset`、自定义起止时段、`timezone`、免打扰时段 `quiet_hours`、冷却分钟数 `cooldown_minutes`（默认 240） |
| `GET/PUT/DELETE /api/v1/me/llm-config` | `user` / `infra/` | 管理 BYOK 模型配置（`base_url`、`model`、角色路由、加密保存的 `api_key`）。仅当 `allow_user_byok=true` 且端点、模型与已存密钥齐全时报告 `source="user_byok"` 并豁免个人与组织工作区商业 AI 调用额度；使用实例模型时按实际资源承担方扣减并在上游失败时幂等返还；工作区/组织 Bot 永不使用创建者 BYOK，个人 Bot 仅在 `personal/{user_id}` 使用本人 BYOK |
| `POST /api/v1/me/llm-config/test` | `user` / `infra/` | 真实向目标模型发起极简连通性探活，返回延迟与支持的结构化能力（**严禁假测试**） |

### 4.2 个人聚合视图与全库检索

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `GET /api/v1/me/schedule` | `schedule:read` / `domain/` | 聚合 `personal/{uid}` 与所有已加入 Scope 的干净个人排期；支持 `?from=&to=&scope_id=&state=&include_flex=true&include_done=false` |
| `GET /api/v1/me/inbox` | `schedule:read` / `domain/` | 聚合当前用户所有待决策项：跨团裁决卡、团队 A 顺延审批、`PENDING_CONFIRM`、`CONFLICT`、`CANCELLED_NOTICE` 与他人定向空槽位请求 |
| `GET /api/v1/me/search` | `tasks:read` / `domain/` | 基于 SQLite FTS5 的权限裁剪全局搜索（支持搜热任务、归档冷任务 `include_archive=true`、公共事实与当前空间成员） |

### 4.3 空间、成员、邀请与三档隔离

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `GET/POST /api/v1/scopes` | `schedule:read` / `scopes:admin` | 列出可见空间或创建新空间（指定 `parent_scope_id`、`liaison_user_id`、`default_work_preset`） |
| `GET/PATCH /api/v1/scopes/{scope_id}` | `schedule:read` / `scopes:admin` | 查看或更新空间元数据与默认作息 |
| `GET /api/v1/scopes/{scope_id}/schedule` | `schedule:read` / `domain/` | 获取空间任务视图；`SHARED` 可按 `assignee_id` 筛选；`SCOPED` 隐藏兄弟组内部；`FEDERATED` 仅返桥接卡 |
| `GET/POST /api/v1/scopes/{scope_id}/members` | `schedule:read` / `scopes:admin` | 列出空间花名册（含 `ACTIVE`/`SHADOW` 与 `unique_aliases`），或创建 `SHADOW` 影子成员 |
| `POST /api/v1/scopes/{scope_id}/invites` | `scopes:admin` / `domain/` | 生成邀请链接（可指定绑定的 `shadow_user_id` 以便认领） |
| `POST /api/v1/invites/{code}/accept` | 已认证用户 / `domain/` | 用户明确确认接受邀请并加入工作区；若绑定了 `SHADOW` 成员，**原子将名下全部任务/忙碌块原地认领**——若接受者已是该工作区 `ACTIVE` 成员则保留其原有角色与资料（避免唯一 `OWNER` 被降级为 `MEMBER`），否则将其转为 `ACTIVE`（已在注册时绑定账号的邀请仅允许该绑定账号接受，否则返回 `403 INVITE_BOUND_OTHER`） |
| `GET/POST/DELETE /api/v1/scopes/{scope_id}/links` | `scopes:admin` / `domain/` | 管理空间与目标空间的 `SHARED` / `SCOPED` / `FEDERATED` 确定性隔离边界（`DELETE` 通过 `?target_scope_id=` 对称移除） |
| `GET /api/v1/scopes/{scope_id}/bot-grants` | `scopes:admin` / `domain/` | 列出当前工作区的所有 Bot 授权记录（含待审批 `pending`、已生效 `active`、已暂停 `paused` 与已撤销 `revoked`） |

### 4.4 任务直建、编辑、确定性动作与涟漪试算

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `POST /api/v1/scopes/{scope_id}/tasks` | `tasks:write` / `domain/` | **零 LLM 结构化直建任务**：供确定性客户端、CLI、Webhook 自动化或前端直接创建；同样执行视角检查、时间锚点换算、DAG 环检测与忙闲冲突扫描；支持附带 `external_refs` 与 `extensions` |
| `GET /api/v1/tasks/{task_id}` | `tasks:read` / `domain/` | 获取单张任务详情、前后置关联摘要、引用事实快照与最近实质变更 Diff |
| `PATCH /api/v1/tasks/{task_id}` | `tasks:write` / `domain/` | 更新四要素字段与 `extensions`。支持 `duration_minutes`（`1..1440`）与 `clear_flex_window_end: bool`。人工编辑自动写入 `locked_fields`；支持传入 `unlock_fields: list[str]` 显式解除字段锁；若任务处于 `READY`、由其他人修改且改动命中实质字段集合（`title`、`checklist`、`deliverable`、`due_at`、`duration_minutes`、`depends_on`），**确定性退回 `PENDING_CONFIRM` 并生成结构化 `pending_diff`**（本人修改、个人空间、未指派与 `SHADOW` 成员任务豁免，仍遵守依赖与排期规则） |
| `POST /api/v1/tasks/{task_id}/actions` | `tasks:act` / `domain/`（或恢复 `interrupt`） | 统一状态机动作入口（详见 4.5 节），单次请求原子完成状态流转、全局忙碌块同步、下游解锁与事件派发 |
| `POST /api/v1/tasks/{task_id}/ripple-preview` | `tasks:read` / `domain/` | **零 LLM 纯计算**：输入 `proposed_due_at`（及可选 `proposed_duration_minutes`），返回自身新冲突校验 + 所有下游节点的最早顺延时间、剩余余量 `slack_minutes` 与是否雪崩 |
| `GET /api/v1/tasks/{task_id}/history` | `tasks:read` / `domain/` | 查询不可变审计流水（创建、确认、人工改写锁、转派、状态变化、变更 Diff 历史） |
| `GET /api/v1/tasks/by-external-ref` | `tasks:read` / `domain/` | 按 `?system=jira&external_id=PROJ-42` 在授权空间内反查已关联任务（极大方便第三方双向同步） |

### 4.5 `/api/v1/tasks/{task_id}/actions` 标准动作协议

请求体统一格式：`{"action": "<action_name>", "payload": { ... }}`（建议同时传 `If-Match` 与 `Idempotency-Key`）。

| `action` | `payload` 核心字段 | 允许前置状态 | 确定性语义与副作用 |
| ----- | ----- | ----- | ----- |
| `accept` | `{}` | `PENDING_CONFIRM`, `CONFLICT`（含重确认 Diff） | 若 `depends_on` 全为 `DONE` 转 `READY`，否则转 `WAITING`；清除 `pending_diff`；在全局总线生成/确认 `TimeBlock` |
| `request_reschedule` | `{"proposed_due_at"?: datetime, "reason": str}` | `PENDING_CONFIRM`, `READY`, `WAITING` | 转 `CONFLICT`，通知发起人或触发 `NegotiationGraph` |
| `complete` | `{}` | `READY` | 转 `DONE`、释放 `TimeBlock`；重算全部下游 `depends_on`，所有前置均 `DONE` 的下游一次性转 `READY` 并入队解锁提醒（**受 5 秒撤销防抖窗保护**） |
| `undo_complete` | `{}` | `DONE` | 仅当任务自己刚由本人在有效窗口或无不可逆冲突时，恢复回 `READY`、重新占回 `TimeBlock`；若下游仅因本次完成而解锁且尚未进一步变更，一并回退为 `WAITING` |
| `handoff` | `{"to_user_id": str, "note"?: str}` | `PENDING_CONFIRM`, `WAITING`, `READY`, `CONFLICT` | 先触发新人雷达检查；**在新人点击 `accept` 前保持原负责人为兜底人**（记录 `pending_handoff_to`），接手后切换 `assignee_id` 并重算下游依赖展示 |
| `complete_and_relay` | `{"next_assignee_id": str, "next_title": str, "next_due_at"?: datetime, "next_checklist"?: list[str]}` | `READY` | 扁平拆卡：原卡立即转 `DONE`，原子创建 `depends_on=[原卡]` 的新卡，并将原卡所有未完成下游的依赖边从原卡改挂至新卡 |
| `toggle_rigidity` | `{"rigidity": "HARD_LOCK" \| "NEGOTIABLE"}` | `PENDING_CONFIRM`, `WAITING`, `READY` | 切换卡片及关联全局 `TimeBlock` 的刚性锁（仅本人或个人私有卡可执行） |
| `cancel` | `{"reason"?: str}` | `PENDING_CONFIRM`, `WAITING`, `READY`, `CONFLICT` | 若在 `PENDING_CONFIRM` / `WAITING` 直接静默归档并释放块；若在 `READY` 转 `CANCELLED_NOTICE` 并向执行者发高优终止提醒 |
| `ack_cancel` | `{}` | `CANCELLED_NOTICE` | 执行者确认知晓：归档任务、释放忙碌块、标记下游 `upstream_cancelled = true` 并提醒下游 |
| `fill_slot` | `{"slot_id": str, "value": str, "save_as_fact"?: bool, "fact_label"?: str, "fact_definition"?: str}` | 非 `DONE` / `CANCELLED_NOTICE` | 消除指定虚线空槽位；勾选 `save_as_fact` 时同步沉淀为本 Scope 的 `CanonicalFact` 并自动绑定 `fact_refs` |
| `request_slot_fill` | `{"slot_id": str, "target_user_id"?: str, "note"?: str}` | 非 `DONE` / `CANCELLED_NOTICE` | 将槽位标记为 `requested = true` 并向发起人（或指定接口人）发出定向补充请求 |

### 4.6 脱敏排期雷达与规范化公共事实

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `GET /api/v1/scopes/{scope_id}/members/{uid}/radar` | `radar:read` / `domain/` | 查询目标成员在 `?from=&to=` 区间内的脱敏 `TimeBlock` 列表、进行中任务计数与若干确定性空闲窗建议；**`SCOPED` 仅允许查询本组成员与兄弟组接口人，`FEDERATED` 禁止调用返回 `403`** |
| `GET/POST /api/v1/scopes/{scope_id}/facts` | `facts:read` / `facts:write` | 列出（含继承自父作用域的只读共享事实）或创建规范化公共事实 |
| `PATCH /api/v1/facts/{fact_id}` | `facts:write` / `domain/` | 必须显式传入 `update_mode`: `"value_only"`（零 LLM 同步引用卡并标 `recently_updated`）或 `"semantic_definition"`（经反向索引精确标红引用卡 `semantic_change_pending = true`） |
| `GET /api/v1/facts/{fact_id}/references` | `facts:read` / `domain/` | 通过反向索引列出引用该事实的所有在途与归档任务 ID（跨空间按权限裁剪） |
| `POST /api/v1/tasks/{task_id}/facts/{fact_id}/ack-semantic-change` | `tasks:act` / `domain/` | 执行者核对语义变更后消除核对告警红标 |

### 4.7 LangGraph 异步编排运行与人工中断恢复（Runs & Interrupts）

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `POST /api/v1/scopes/{scope_id}/ingest` | `ingest:run` / `orchestrator/` | 提交文本、规范化纪要文档或模糊目标；参数 `mode`: `"auto" \| "parse" \| "plan" \| "batch"`、必填 `perspective_meta`（`speaker_id`, `addressee_id`, `input_mode`）以及可选 `idempotency_key`。未配置 LLM 时立即返回 `503 LLM_NOT_CONFIGURED` |
| `GET /api/v1/runs/{run_id}` | `ingest:run` / `orchestrator/` | 查询运行状态（`RUNNING` / `WAITING_HUMAN` / `COMPLETED` / `FAILED` / `CANCELLED`）、当前阶段、消费 Token 统计及 `interrupt_payload`（如草稿微卡片 + `source_spans`、暂存盒分组、或 Planner DAG 草案） |
| `POST /api/v1/runs/{run_id}/resume` | `ingest:run` / `orchestrator/` | 携带 `{resume, draft_hash}`（必传匹配当前待确认草稿的 `draft_hash`，不匹配返回 `409 DRAFT_HASH_MISMATCH`）调用 `Command(resume=...)` 恢复挂起图，复核调用方写权限及原 Bot 授权状态，原子入库返回正式 `task_ids` / `fact_ids` |
| `DELETE /api/v1/runs/{run_id}` | `ingest:run` / `orchestrator/` | 取消正在运行或挂起等待确认的图，不写入任何正式业务数据 |

### 4.8 跨团两阶段腾挪（Two-Phase Rebalance）

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `POST /api/v1/me/rebalance` | `rebalance:act` / `orchestrator/` | 团队 B 发起人针对某成员的 `NEGOTIABLE` 时段发起紧急协调，创建 `RebalanceTransaction`（进入 `PENDING_USER`）并向夹在中间的本人投递并排裁决卡（含确定性算出的无雪崩新时段 `proposed_new_start_at` 及下游余量结论） |
| `POST /api/v1/rebalance/{rebalance_id}/decide` | `rebalance:act`（本人） / `orchestrator/` | 本人选择：`{"decision": "defer"}`（置为 `AWAITING_TEAM_A` 并锁定目标时段防双花，向团队 A 发脱敏顺延卡）、`{"decision": "handoff", "to_user_id": "..."}` 或 `{"decision": "decline", "reason"?: "..."}` |
| `POST /api/v1/rebalance/{rebalance_id}/team-a-respond` | `rebalance:act`（团队 A 发起人） / `orchestrator/` | 团队 A 决定：`{"decision": "approve"}`（原子改期团队 A 任务、释放原时段、团队 B 紧急任务生效为 `READY`）或 `{"decision": "reject", "reason"?: "..."}`（事务原子回滚，释放临时锁，退回 `PENDING_USER` 供本人重选或经 `NegotiationGraph` 重算备选方案） |
| `POST /api/v1/rebalance/{rebalance_id}/withdraw` | `rebalance:act`（本人） / `domain/` | 在团队 A 尚未响应前（`AWAITING_TEAM_A`），允许本人主动撤回顺延申请并回到 `PENDING_USER` |

### 4.9 第三方外部日历双向同步、Webhook 与联邦契约桥

| 方法与路径 | 权限 / 路由 | 说明 |
| ----- | ----- | ----- |
| `GET/POST/PATCH/DELETE /api/v1/webhooks`（单条：`PATCH/DELETE /api/v1/webhooks/{webhook_id}`） | `webhooks:manage` / `domain/` | 管理 Outbound Webhook 订阅（指定 `url`、`scope_id` 过滤、`events` 白名单、只读随机 `secret`）；`PATCH` 支持启停（`active`）与更新 `events`；成员移出工作区时自动停用其名下订阅 |
| `GET /api/v1/webhooks/{webhook_id}/deliveries` | `webhooks:manage` / `domain/` | 查询投递成功/失败日志与响应码 |
| `POST /api/v1/webhooks/{webhook_id}/deliveries/{delivery_id}/replay` | `webhooks:manage` / `api/` | 手动重放失败或死信投递 |
| `GET/POST/DELETE /api/v1/scopes/{scope_id}/bridges`（吊销：`DELETE /api/v1/scopes/{scope_id}/bridges/{bridge_id}`） | `bridges:manage` / `domain/` | 为 `FEDERATED` 空间创建、查询或吊销外部契约桥（生成 `bridge_url` 与 `oc_brg_*` 密钥）；`GET` 同样校验当前主体在 `scope_id` 上的有效成员身份与 `bridges:manage` 权限 |
| `POST /api/v1/bridges/{bridge_id}/inbound` | `oc_brg_*` + HMAC / `domain/` | 接收外部 OnCue 实例或外部系统推入的单张契约卡状态/交付物更新 |
| `GET /api/v1/me/calendar.ics` | PAT（带 `?token=` 或 Header） / `domain/` | 标准 iCalendar (`text/calendar`) 订阅源；支持 `?privacy=full`（仅本人）或 `?privacy=busy_only`（输出脱敏 `BUSY` 块） |
| `POST /api/v1/me/external-blocks/sync` | `tasks:write` 或 Calendar Adapter | 导入外部日历（Google Calendar / CalDAV / Outlook / 飞书日历）的忙闲区间为脱敏 `global_time_blocks`（支持 `source_calendar_id` 幂等全量/增量覆盖） |

---

## 5. 实时事件总线：SSE 与 Outbound Webhooks 协议

### 5.1 统一领域事件信封（`DomainEvent`）

所有持久化状态变更在事务提交的同一数据库事务内写入 `domain_events` Outbox 表（保障状态与事件绝对一致），随后同时推送给在线 SSE 连接与异步 Webhook 投递器：

```json
{
  "event_id": 10482,
  "event_uid": "evt_01JDX9P3...",
  "event_type": "task.unlocked",
  "schema_version": 1,
  "occurred_at": "2026-11-30T09:15:00.123456Z",
  "scope_id": "scope_salon",
  "actor_id": "u_wang",
  "target_user_ids": ["u_li"],
  "payload": {
    "task_id": "t_salon_poster",
    "previous_state": "WAITING",
    "new_state": "READY",
    "unlocked_by_task_id": "t_salon_venue",
    "version": 4
  }
}
```

### 5.2 标准事件目录（`event_type`）

| 分类 | `event_type` | 核心 Payload 摘要 |
| ----- | ----- | ----- |
| **任务状态** | `task.created`, `task.updated`, `task.state_changed`, `task.unlocked`, `task.completed`, `task.completion_undone`, `task.cancelled`, `task.cancel_acked`, `task.handed_off`, `task.relayed`, `task.rigidity_changed`, `task.slot_requested`, `task.slot_filled` | `task_id`, `scope_id`, `version`, 变更前后状态/字段列表、`pending_diff` 标记（严格按订阅者权限脱敏） |
| **公共事实** | `fact.created`, `fact.value_updated`, `fact.definition_changed`, `fact.semantic_ack` | `fact_id`, `scope_id`, `version`, `affected_task_ids`（仅含接收者可见的任务 ID） |
| **跨团腾挪** | `rebalance.requested`, `rebalance.deferred_to_team_a`, `rebalance.approved`, `rebalance.rejected_rollback`, `rebalance.declined`, `rebalance.withdrawn`, `rebalance.handed_off` | `rebalance_id`, `status`, 严格脱敏后的时段信息（永不向团队 A 泄漏团队 B 信息） |
| **AI 编排** | `run.stage_changed`, `run.interrupted`, `run.completed`, `run.failed`, `run.cancelled` | `scope_id` 置空（仅通过 `/api/v1/me/events` 定向推送给发起人，不在工作区流广播）；`payload` 含 `run_id`, `scope_id`, `graph_name`, `stage`, `status`, `error_code` |
| **成员、组织、邀请与 Bot** | `member.added`, `member.shadow_promoted`, `scope.member_removed`, `scope.updated`, `invite.created`, `invite.updated`, `organization.updated`, `organization.member_removed`, `bot.grant_updated`, `billing.updated`, `notification.queued`, `notification.dispatched`, `notification.created`, `instance.settings_updated` | `scope_id`, `org_id`, `invite_id`, `token_id`, `grant_id`, `user_id`, `channel`, `task_id`, `title`, `body`, `source`（`instance.settings_updated` 与广播通知使用 `target_user_ids=("*",)` 且跳过 Webhook 投递） |

### 5.3 SSE 断点续传与心跳规范

* **端点**：`GET /api/v1/me/events`（聚合本人可见的全部跨团事件与私事事件）及 `GET /api/v1/scopes/{scope_id}/events`（团队级实时刷新流，Bot 可订阅）。
* **重放与区间游标机制**：连接时若携带 HTTP 头 `Last-Event-ID`（或查询参数 `?after_event_id=`），服务端先按权限过滤重放缺失事件，再无缝切换至实时流。游标为不透明字符串：无缺口时为整数 ID；若慢事务导致 ID 空洞或匹配事件尚未交付，则编码为紧凑闭区间 `<safe_id>:<lo>-<hi>,...`（如 `100:102-180`），在 `/api/v1/me/events` 过滤其他用户事件时同步合并已确认跳过的 ID 并保留未提交缺口，避免重连漏推或重复推送。多节点 Redis 唤醒携带 `min_event_id` 并按主键探测超窗未闭合缺口，实时连接亦可补发延迟超过 200 条的事件；若缺口超过跟踪跨度、60 秒超时或连续队列溢出，服务端在推进游标或断开前下发 `event: stream.resync_required`（`payload: {reason, latest_event_id}`，不带 `id:` 头）触发客户端全量快照刷新。
* **格式与心跳**：每条消息带 `id: <cursor>\nevent: <event_type>\ndata: <json>\n\n`；无业务事件时每 **15 秒**发送注释心跳 `: ping\n\n` 保活。

### 5.4 Outbound Webhook 安全签名与重试机制

* **安全签名**：每个 HTTP POST 投递请求携带：
  * `X-OnCue-Event-Id`: `<event_uid>`
  * `X-OnCue-Event-Type`: `<event_type>`
  * `X-OnCue-Timestamp`: `<unix_seconds>`
  * `X-OnCue-Signature-256`: `sha256=<HMAC_SHA256(secret, f"{timestamp}.{raw_body}")>`
* **防重放建议**：接收方应校验时间戳与当前 UTC 时间差 `<= 300s`，并采用常量时间比较校验 HMAC。
* **超时与退避重试**：单次投递连接+读取超时 **10 秒**；返回 `2xx` 视为成功；非 `2xx` 或网络错误按指数退避重试最多 **5 次**（10s、30s、2m、10m、30m）；耗尽后标为 `DEAD_LETTER`，可通过 API 与设置界面查看与重放。

---

## 6. 七大第三方与商业插件 SPI（Python Protocols）与自动发现

OnCue 使用 Python 标准 `importlib.metadata.entry_points` 自动发现已安装在本项目环境中的第三方扩展与商业插件包。外部插件只需在自己的 `pyproject.toml` 中声明对应 entry-point 即可零侵入注册，无需修改 OnCue 核心源码。

| Entry-Point Group | Protocol 接口 | 职责定位 |
| ----- | ----- | ----- |
| `oncue.adapters.channel` | `ChannelAdapter` | 飞书、Discord、Slack、Telegram、企微、钉钉等外部 IM 通道双向适配 |
| `oncue.adapters.llm` | `LLMProvider` | OpenAI-compatible、Ollama、Anthropic、DeepSeek 等大模型接入（**严禁 Mock 实现**） |
| `oncue.adapters.calendar` | `CalendarSyncAdapter` | Google Calendar、CalDAV、Outlook、飞书日历忙闲导入与可选导出 |
| `oncue.parsers.ingest` | `IngestionParser` | 腾讯会议、飞书妙记、Otter、Markdown、DOCX、PDF 等会议纪要与导出格式预处理 |
| `oncue.hooks.domain` | `DomainEventHook` | 自定义审计日志、指标统计、自定义消息路由规则等只读确定性钩子 |
| `oncue.storage.backend` | `StorageBackendFactory` | 仓储与事务工厂（首期内置 `sqlite`；二期及社区可扩展 `postgres` 等） |
| `oncue.extensions.commercial` | `CommercialExtension` / `BillingProvider` | 独立商业扩展插件（支付渠道、套餐定价与账单路由，位于 `extensions/`，详见 [`extensions/README.md`](../../extensions/README.md)） |

### 6.1 通用外接通道接口：`ChannelAdapter`

扩展原 `spec.md` 第 8.2 节定义，补齐能力声明、平台无关语义卡片渲染与入站签名验证：

```python
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol


@dataclass(frozen=True, slots=True)
class AdapterCapabilities:
    supports_interactive_cards: bool
    supports_in_place_update: bool
    supports_threads: bool
    supports_direct_message: bool
    max_text_length: int
    supported_action_buttons: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True, slots=True)
class InboundEvent:
    channel_name: str
    external_event_id: str
    event_kind: Literal["message", "card_action", "command"]
    channel_chat_type: Literal["dm", "group"]
    external_sender_id: str
    external_receiver_id: str | None     # 私聊必填，用于确定性视角对齐
    external_channel_id: str
    received_at: datetime
    text: str | None = None
    action_name: str | None = None
    action_task_id: str | None = None
    action_payload: dict[str, Any] = field(default_factory=dict)
    raw_metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class InteractiveCardSpec:
    """平台无关的语义微卡片：由具体 Adapter 降级渲染为飞书卡片 / Discord Embed / 纯文本指令。"""
    card_kind: Literal[
        "task_confirm", "task_unlocked", "task_conflict",
        "task_cancelled", "rebalance_choice", "rebalance_team_a", "slot_fill_request"
    ]
    title: str
    scope_label: str
    time_display: str | None
    checklist: tuple[str, ...]
    fact_links: tuple[tuple[str, str], ...]   # (label, value)
    actions: tuple[dict[str, str], ...]       # [{"id": "accept", "label": "接受", "style": "primary"}]
    deep_link_url: str


@dataclass(frozen=True, slots=True)
class OutboundAction:
    recipient_external_uid: str | None
    recipient_channel_id: str | None
    thread_id: str | None
    card: InteractiveCardSpec | None
    fallback_text: str
    correlation_id: str


class ChannelAdapter(Protocol):
    channel_name: str
    capabilities: AdapterCapabilities

    async def verify_inbound(self, headers: dict[str, str], raw_body: bytes) -> bool: ...
    async def parse_inbound(self, raw_payload: dict[str, Any]) -> InboundEvent: ...
    async def dispatch_action(self, action: OutboundAction) -> str | None:
        """发送消息或交互卡片；若支持原地更新，返回平台 message_id。"""
        ...
    async def update_message(self, external_message_id: str, action: OutboundAction) -> None: ...
```

* **身份与视角硬规则**：平台私聊事件（`channel_chat_type == "dm"`）的 `external_sender_id` 与 `external_receiver_id` 通过 `IdentityResolver` 映射到 OnCue `user_id` 后直接构成场景 2 的确定性 `PerspectiveMeta`；`group` 群聊消息若未 `@` 或无法唯一映射，强制落入 `UNASSIGNED`。
* **降级协议**：若通道不支持交互按钮（`supports_interactive_cards == False`），内核自动结合 `fallback_text` 与一次性带签名操作短链发送文本。

### 6.2 大模型提供方接口：`LLMProvider`

```python
from typing import Literal, Protocol, TypeVar
from pydantic import BaseModel

TModel = TypeVar("TModel", bound=BaseModel)
LLMRole = Literal["extraction", "planning", "negotiation"]


class LLMProvider(Protocol):
    provider_id: str

    async def generate_structured(
        self,
        *,
        role: LLMRole,
        messages: list[dict[str, str]],
        output_schema: type[TModel],
        temperature: float = 0.0,
        timeout_seconds: float = 45.0,
    ) -> TModel:
        """强制按 Pydantic JSON Schema 返回结构化结果。"""
        ...

    async def test_connection(self, *, role: LLMRole = "extraction") -> dict[str, Any]:
        """向真实模型端点发起轻量校验请求并返回模型名与耗时。"""
        ...
```

> **无 Mock 铁律**：严禁在生产代码中注册或分发 `MockLLMProvider`；当用户未配置合法 API Key/本地模型端点时，确定性工具直接返回 `LLM_NOT_CONFIGURED`，由客户端引导用户完成 BYOK 配置。

### 6.3 纪要与文件预处理器：`IngestionParser`

```python
@dataclass(frozen=True, slots=True)
class UtteranceSegment:
    segment_index: int
    speaker_name: str | None
    timestamp_hint: datetime | None
    text: str


@dataclass(frozen=True, slots=True)
class NormalizedDocument:
    doc_id: str
    source_filename: str | None
    detected_format: str
    document_date: datetime | None
    segments: tuple[UtteranceSegment, ...]
    raw_text: str


class IngestionParser(Protocol):
    parser_id: str
    supported_extensions: tuple[str, ...]  # e.g. (".txt", ".md", ".vtt", ".docx")

    def can_parse(self, *, filename: str | None, content_type: str | None, sample_text: str) -> float:
        """返回格式匹配度（仅用于格式路由，严禁用于任务语义打分）。"""
        ...

    def parse(self, raw_bytes: bytes, *, filename: str | None = None) -> NormalizedDocument: ...
```

### 6.4 外部日历双向适配器：`CalendarSyncAdapter`

```python
@dataclass(frozen=True, slots=True)
class ExternalBusySlot:
    external_event_id: str
    start_at: datetime
    end_at: datetime
    default_rigidity: Literal["HARD_LOCK", "NEGOTIABLE"] = "HARD_LOCK"
    # 注：导入到雷达时即抛弃外部日程标题与参与者，严禁跨团泄漏


class CalendarSyncAdapter(Protocol):
    adapter_id: str

    async def fetch_busy_slots(
        self, *, credentials: dict[str, Any], start_at: datetime, end_at: datetime
    ) -> list[ExternalBusySlot]: ...
```

### 6.5 领域事件钩子：`DomainEventHook`

```python
class DomainEventHook(Protocol):
    hook_id: str

    async def on_event(self, event: DomainEvent) -> None:
        """异步只读钩子：在主业务事务提交后触发；钩子抛错绝不回滚主业务，仅记错误日志。"""
        ...
```

### 6.6 存储与工作单元接口：`StorageBackendFactory` / `UnitOfWork`

* `domain/` 仅依赖抽象的 `UnitOfWork` 与仓储协议（`TaskRepository`、`UserRepository`、`ScopeRepository`、`FactRepository`、`AvailabilityRepository`、`RebalanceRepository`、`EventOutboxRepository`），不感知 SQLite、PostgreSQL 或任何 ORM 框架。
* 首期在 `infra/sqlite/` 提供完整 ACID 事务实现；二期无需改动任何领域代码即可并入 `infra/postgres/` 插件。

---

## 7. MCP Server 与跨实例 `FederationBridge` 协议

### 7.1 MCP Server（Model Context Protocol）

OnCue 提供内置可独立启动的 MCP Server（支持 `stdio` 与 `Streamable HTTP` 传输），作为 `domain/` 与 `orchestrator/`（或本地 REST API）的极薄封装，供 Cursor、Claude Desktop、Antigravity 等外部 AI Agent 在取得用户明确授权的 `oc_pat_*` 后安全读写个人与团队排期：

* **暴露 Tools（均强制携带调用方 `Principal` 与脱敏边界）**：
  1. `get_my_schedule(from_iso, to_iso, scope_id?, include_flex?)` — 获取个人干净排期；
  2. `get_inbox()` — 列出待决策与跨团冲突裁决项；
  3. `ingest_text(scope_id, text, mode?, speaker_mode?)` — 触发 `IngestGraph` 返回待确认草稿列表或运行 ID；
  4. `create_task_deterministic(scope_id, title, due_at?, assignee_id?, checklist?, depends_on?)` — 零 LLM 结构化直建任务；
  5. `check_member_radar(scope_id, member_uid, from_iso, to_iso)` — 获取脱敏忙闲区间；
  6. `preview_ripple(task_id, proposed_due_at)` — 试算下游涟漪影响与余量；
  7. `perform_task_action(task_id, action, payload?)` — 执行标准动作（高危如 `cancel` / `complete_and_relay` 支持 MCP 确认提示）；
  8. `query_facts(scope_id, query?)` — 查询当前可见空间的规范化公共事实。
* **暴露 Resources**：
  * `oncue://me/schedule`
  * `oncue://me/inbox`
  * `oncue://scopes/{scope_id}/facts`

### 7.2 跨实例零信任协议：`FederationBridge`

当甲方与乙方分别部署了独立的 OnCue 实例（或乙方使用遵守该协议的第三方工具）时，通过 `FEDERATED` 契约桥仅同步单张交付契约卡，彻底屏蔽双方内部人员、作息与拆解子任务：

* **桥接建立**：甲方创建 `scope_id` 为 `FEDERATED` 的桥接记录，生成 `bridge_id`、入站 Endpoint `POST /api/v1/bridges/{bridge_id}/inbound` 与一次性协商密钥 `oc_brg_*`（用于 HMAC-SHA256 签名）。
* **标准同步消息体（仅允许以下 4 类动作 `msg_type`）**：

```json
{
  "bridge_id": "brg_01JDX9...",
  "protocol_version": 1,
  "msg_type": "CONTRACT_STATUS_SYNC",
  "idempotency_key": "sync_20261203_001",
  "sent_at": "2026-12-03T10:12:00Z",
  "payload": {
    "contract_task_title": "交付沙龙主视觉与易拉宝源文件",
    "state": "READY",
    "due_at": "2026-12-03T18:00:00+08:00",
    "deliverable_url": "https://figma.com/file/oncue-salon-poster",
    "note": "已更新带出血位 PDF 版本"
  }
}
```

* **`msg_type` 枚举**：
  1. `CONTRACT_CREATED` — 建立或更新单张契约卡基本目标与交付期限；
  2. `CONTRACT_STATUS_SYNC` — 同步 `PENDING_CONFIRM` / `READY` / `DONE` / `CANCELLED_NOTICE`（**严禁同步内部 `WAITING` 依赖人数或内部责任人姓名**，对外统一展示 `外部接口人`）；
  3. `CONTRACT_DELIVERABLE_UPDATED` — 更新交付物链接与版本；
  4. `CONTRACT_RESCHEDULE_PROPOSAL` — 甲乙任一方提出改期提议及对方接受/拒绝回执。

---

## 8. 实体开放扩展字段规范（Custom Extensions）

为保证第三方系统（如 Jira、Linear、GitHub Issues、飞书审批、CRM 工单）与 OnCue 双向绑定而无需修改核心表结构，核心实体 `TaskCard`、`CanonicalFact`、`Scope` 与 `User` 均保留两类确定性扩展字段：

1. **`external_refs: dict[str, str]`（带索引外键映射）**：
   * 键为外部系统标识，值为外部唯一主键，例如：`{"github_issue": "org/repo#142", "jira": "PAY-881"}`；
   * 仅限用于 `GET /api/v1/tasks/by-external-ref` 反查与双向去重，**不向无权限空间暴露**。
2. **`extensions: dict[str, dict[str, Any]]`（命名空间化扩展载荷）**：
   * 顶级 Key 必须采用反向域名或插件前缀（如 `"com.acme.billing": {"cost_center": "RD-02"}`），防止多插件键名冲突；
   * 单实体 `extensions` JSON 序列化后上限 **16 KB**；
   * 扩展字段严禁破坏卡片默认四要素的 3 秒扫读密度（前端主列表默认不直接渲染 `extensions`，仅允许插件通过专门扩展槽或外部链接跳转查看）。
