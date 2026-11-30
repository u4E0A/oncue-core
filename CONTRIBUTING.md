# Contributing to OnCue

欢迎参与 OnCue 开源项目！请在提交代码或 PR 前了解并遵守以下核心约定。

## 1. 必读规格文档

在开发任何功能或扩展前，请先阅读 [文档总览](docs/README.md)：

- 总纲：[docs/specs/spec.md](docs/specs/spec.md)
- 第三方开放协议与插件 SPI：[docs/specs/extensibility-and-api.md](docs/specs/extensibility-and-api.md)
- 人机交互与前端工程规范：[docs/specs/hci-and-frontend.md](docs/specs/hci-and-frontend.md)
- 首期工程约束与无 Mock 测试标准：[docs/specs/engineering-and-testing.md](docs/specs/engineering-and-testing.md)

## 2. 不可妥协的工程红线

1. **严格四层单向依赖**：
   - `backend/oncue/domain/` 必须保持零外部框架、零 LLM SDK、零 FastAPI、零 SQLite/ORM 导入。
   - `backend/oncue/orchestrator/` 仅依赖 `domain/` 端口与 LangGraph，严禁直写 SQL。
   - `backend/tests/test_architecture_boundaries.py` 会通过 AST 静态扫描强制阻断任何违规跨层依赖。
2. **严禁 Mock 生产代码**：
   - `backend/oncue/` 与 `clients/web/src/` 中不得包含 `MockLLMProvider`、关键词伪拆解分支或硬编码演示数据。
   - 测试专用的可控替身仅允许放置在 `backend/tests/` 或 `clients/web/tests/`。
3. **项目内虚拟环境隔离**：
   - 后端统一使用项目根目录 `.venv/`，禁止向系统或 Conda `base` 安装包。
   - 前端依赖统一安装在 `clients/web/node_modules/`。
4. **隐私与确定性兜底**：
   - 所有排期雷达对外仅返回脱敏后的 `(start_at, end_at, rigidity)`。
   - 不得引入任何黑盒评分或隐式作息修改。

## 3. 本地开发与验证命令

```powershell
# 1. 创建并安装项目内 Python 虚拟环境
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "backend[dev]"

# 2. 运行后端静态检查与 L0-L3 测试
.\.venv\Scripts\python.exe -m ruff check backend
.\.venv\Scripts\python.exe -m mypy backend\oncue
.\.venv\Scripts\python.exe -m pytest backend\tests -m "not live_llm"

# 3. 安装前端依赖并运行前端校验
npm --prefix clients/web install
npm --prefix clients/web run typecheck
npm --prefix clients/web run test
npm --prefix clients/web run build
```

## 4. 插件与适配器扩展（SPI）

你无需修改 OnCue 主仓代码即可发布第三方扩展包。只需在你的 `pyproject.toml` 中声明对应 `entry-points`：

- `oncue.adapters.channel` — IM 通道适配器（飞书、Discord、Slack、Telegram 等）
- `oncue.adapters.llm` — 模型提供方适配器
- `oncue.adapters.calendar` — 外部日历忙闲同步适配器
- `oncue.parsers.ingest` — 会议纪要与文档预处理器
- `oncue.hooks.domain` — 领域事件异步钩子
- `oncue.storage.backend` — 仓储后端工厂

## 5. Commit 规范

请采用 [Conventional Commits](https://www.conventionalcommits.org/) 格式（如 `feat(domain): ...`、`fix(web): ...`、`docs(specs): ...`、`test(api): ...`）。
