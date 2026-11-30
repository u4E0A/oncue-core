# OnCue 文档与设计资产索引

本目录集中存放 OnCue 的正式架构规格说明书（Specification Suite）与早期视觉原型归档。

## 规格说明书体系（权威规范）

| 文档 | 覆盖范围 | 路径 |
| ----- | ----- | ----- |
| **总规格说明书（SPEC v2.0）** | 产品定位、非目标、四层单向依赖架构、核心领域模型、有限状态机、确定性引擎规则与 LangGraph 三图总览 | [specs/spec.md](specs/spec.md) |
| **第三方开发接口与扩展标准** | REST `/api/v1/*`、RFC 7807、乐观锁与幂等性、SSE/Webhook、6 大 Python 插件 SPI、MCP Server 与 `FederationBridge` | [specs/extensibility-and-api.md](specs/extensibility-and-api.md) |
| **人机交互与前端工程规范** | Calm Tech 6 条红线、动态手势教学与失败重放规范、React 19/Motion 技术栈、7 日周网格拖拽与涟漪预览 | [specs/hci-and-frontend.md](specs/hci-and-frontend.md) |
| **首期工程约束与测试标准** | 统一账号同构模型、SQLite WAL/FTS5、项目内 `venv` 隔离、生产零 Mock 铁律、AST 门禁与 L0–L4 测试 | [specs/engineering-and-testing.md](specs/engineering-and-testing.md) |

## 原型归档（只读参考）

- [prototypes/oncue_ref.html](prototypes/oncue_ref.html)：项目初期的静态交互参考基线。正式 Web 生产客户端位于 [clients/web](../clients/web)，并已按 [hci-and-frontend.md §10](specs/hci-and-frontend.md#10-与参考原型-oncue_refhtml-的差异修正对照表) 完成全面工程化重构。
