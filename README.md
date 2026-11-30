# OnCue

> **开源 AI 原生多人动态备忘与排期协调引擎（LangGraph + FastAPI + React 19）**  
> 平时安静隐身，前置条件就绪或需要人类决策时精准发出提示（Cue）。

OnCue 将杂乱的自然语言、聊天片段或长篇会议纪要转化为严格**四要素微卡片**，并在底层维护团队共享的任务 DAG 依赖，同时为每个人聚合成跨团队唯一且严格脱敏的个人全局时间线。

---

## 核心特性

- **宽进严出 + 双向溯源 Review**：支持一句话、乱序聊天与超长会议纪要分片导入；强制交付 3 秒扫读微卡片；长文抽取出后支持原文 ↔ 卡片双向高亮核对与一键补录。
- **确定性领域内核（零玄学打分）**：身份视角 4 场景矩阵、个人作息时间锚点换算、DAG 成环拦截与硬 AND 前置解锁、拓扑涟漪余量试算、4 小时冷却 + 免打扰时段 + **5 秒撤销防抖窗**全由纯 Python 确定性代码兜底。
- **全局唯一忙闲总线 & 跨团隐私脱敏**：支持一键手动上锁（`HARD_LOCK` / `NEGOTIABLE`）；外部与兄弟团队查询排期雷达仅返回脱敏时间块；跨团撞车由夹在中间的本人发起**两阶段隐私保密腾挪**，支持随时撤回与原子回滚。
- **三档空间隔离 + 规范化公共事实**：`SHARED`（共享）/ `SCOPED`（隔离，接口人协作）/ `FEDERATED`（外部契约桥）；任务仅引用 `CanonicalFact` 指针，改值零 LLM 自动同步，改语义精确标红待核对。
- **统一账号体系与协作者平滑升级（无 Mock）**：单人与多人团队共享同一套账号认证模型（注册、登录、会话管理、邀请链接预览与 `SHADOW → ACTIVE` 原子认领）；个人使用仅需创建账号即可排期，未入驻成员的待办自动归入 `未关联账号` 虚拟席位，后续受邀注册一键接管；未配置 BYOK 大模型时，全部确定性功能 100% 离线可用（无假数据/Mock 降级）。
- **面向生态的开放协议**：标准 OpenAPI 3.1（`/api/v1/*`）、RFC 7807 错误码、乐观锁 `ETag`/`If-Match`、`Idempotency-Key`、支持 `Last-Event-ID` 断点续传的 SSE、HMAC 签名 Outbound Webhooks、iCalendar (`.ics`)、6 大 Python 插件 SPI 与内置 MCP Server。

---

## 四层单向解耦架构

```text
clients/web (React 19 + TS + Motion) & adapters/ (Plugins / Webhooks)
                         │  REST / SSE / MCP / SPI
                         ▼
               api/ (FastAPI 薄网关 + RFC 7807 + Principal 鉴权)
                         │                  │
        ~80% 确定性直通   │                  │  ~20% 语义/规划/协商
                         ▼                  ▼
              domain/ (纯 Python 内核) ◄── orchestrator/ (LangGraph 3 图)
                         ▲
                         │  Dependency Injection
               infra/ (SQLite WAL + FTS5 + SqliteSaver + BYOK LLM)
```

- `IngestGraph`：按需冷库检索 Tool-Use Loop + 大文本 Map-Reduce 暂存盒 + `domain.reconcile()` 校验 + `interrupt()` 人工核对。
- `PlannerGraph`：模糊目标 `Plan → Verify → Fix` 零硬冲突闭环规划。
- `NegotiationGraph`：跨天、跨团冲突试算与多轮 `Command(resume=...)` 协商。

---

## 快速开始（30 秒本地运行）

### 环境要求
- Python `>= 3.11`（首期使用标准库 `venv` 隔离在项目根目录 `.venv/`）
- Node.js `>= 20` 与 `npm`

### 1. 初始化后端环境

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "backend[dev]"
```

### 2. 安装并构建前端（或启动开发服务器）

```powershell
npm --prefix clients/web install
npm --prefix clients/web run build
```

### 3. 启动服务

```powershell
# 启动单体服务（同时托管 API、SSE 与已构建的 Web SPA）
.\.venv\Scripts\python.exe -m oncue serve
```

浏览器访问 `http://127.0.0.1:8000` 即可使用（首次访问自动引导创建首个账号即可开始使用；需要多人协作时在「设置 → 空间成员」生成邀请链接发送给队友）。

*可选：如需在开发时启用前端热更新，可额外运行 `npm --prefix clients/web run dev` 并访问 `http://127.0.0.1:5173`。*

### 4. 配置大模型（BYOK，可选）

在前端 **设置 → AI 模型** 填写任意 OpenAI-compatible（如 OpenAI、DeepSeek、本地 Ollama `http://127.0.0.1:11434/v1`）Base URL、Model 与 Key，点击 **测试连接** 即可启用自然语言拆解与智能规划；未配置时可随时使用结构化快建与全部排期/协同能力。

### 5. 启动 MCP Server（供 Cursor / Claude / Antigravity 等调用）

```powershell
.\.venv\Scripts\python.exe -m oncue mcp
```

---

## 运行全量测试与质量门禁

```powershell
.\.venv\Scripts\python.exe -m ruff check backend
.\.venv\Scripts\python.exe -m mypy backend\oncue
.\.venv\Scripts\python.exe -m pytest backend\tests -m "not live_llm"

npm --prefix clients/web run typecheck
npm --prefix clients/web run test
npm --prefix clients/web run build
```

---

## 规格与文档导航

- [docs/README.md — 文档总览与原型归档索引](docs/README.md)
- [docs/specs/spec.md — 功能与架构总规格说明书](docs/specs/spec.md)
- [docs/specs/extensibility-and-api.md — 第三方开发接口、开放协议与插件 SPI 标准](docs/specs/extensibility-and-api.md)
- [docs/specs/hci-and-frontend.md — 人机交互、动效微交互与前端工程规范](docs/specs/hci-and-frontend.md)
- [docs/specs/engineering-and-testing.md — 首期工程约束、无 Mock 测试门禁与演进路线](docs/specs/engineering-and-testing.md)
- [docs/prototypes/oncue_ref.html — 初期静态 UI 参考原型（归档）](docs/prototypes/oncue_ref.html)
- [CONTRIBUTING.md — 贡献指南](CONTRIBUTING.md) · [LICENSE (MIT)](LICENSE)
