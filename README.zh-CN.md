<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img alt="OnCue" src="docs/assets/logo-light.svg" width="220" />
</picture>

**自部署任务协同与确定性排期系统。将群聊与会议纪要整理为清晰计划，并在不暴露团队细节的前提下协调时间冲突。**

[![CI](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml/badge.svg)](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/u4E0A/oncue-core?include_prereleases&label=Release)](https://github.com/u4E0A/oncue-core/releases)
[![Docker](https://img.shields.io/badge/Docker-u4e0a%2Foncue-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/u4e0a/oncue)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[快速开始](#快速开始) · [完整文档](docs/README.md) · [原生客户端](https://github.com/u4E0A/oncue-client) · [English](README.md)

<br />
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/zh-CN/workspace-timeline-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/zh-CN/workspace-timeline-light.png" />
  <img alt="OnCue 工作台时间轴" src="docs/assets/zh-CN/workspace-timeline-light.png" width="880" />
</picture>
<br />
<table>
  <tr>
    <td align="center" width="33%">
      <img alt="7 日周视图" src="docs/assets/zh-CN/workspace-week.png" width="280" /><br />
      <sub><b>7 日周视图</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="状态看板" src="docs/assets/zh-CN/workspace-board.png" width="280" /><br />
      <sub><b>状态看板</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="待处理与协商" src="docs/assets/zh-CN/workspace-inbox.png" width="280" /><br />
      <sub><b>待处理与协商</b></sub>
    </td>
  </tr>
</table>

</div>

---

## 为什么选择 OnCue

- **确定性内核，AI 按需开启**：不配置大模型、也没有演示兜底数据时，建卡、排期、拖拽改期、转派和状态流转均可完整使用。需要拆解长聊天记录或生成改期方案时，再接入 DeepSeek、OpenAI 或本地 Ollama。
- **跨团队保密协调**：多个工作区出现时段重叠时，系统仅交换脱敏后的忙闲时段。外部团队看不到你的任务标题、负责人和内部说明。
- **依赖与冲突校验**：自动拦截环形前置依赖，只有前序全部完成后才解锁后续任务；保存改期前可预览下游影响，误点完成支持 5 秒内撤销。
- **单机即可运行，按需扩展存储**：默认单容器 + SQLite + 本地附件目录，团队扩大后可切换 PostgreSQL、MySQL、Amazon S3 或 RustFS。

---

## 核心特性

- **三视图、深色主题与直达链接**：提供日时间轴（含本周弹性区与当前时间线）、7 日拖拽周视图和状态看板；支持浅色/深色/跟随系统主题切换，以及可复制直达的任务和视图 URL。
- **中英双语界面**：服务端与 Web 端均内置 English 与简体中文，支持随浏览器语言自动切换，并提供新增语言适配指南。
- **多语种录入与对照核对**：支持中/英/日混合文本拆解，内置成员歧义保护，保存前可对照原文逐条确认负责人、时间与依赖。
- **清晰的协作流转与附件预览**：支持工作区角色、成员移除与待认领席位邀请，区分直接拒绝与改期/转派协商，支持共享项目资料以及带安全图片预览和剪贴板粘贴截图的任务附件。
- **轻量组织、隐私控制与 Bot 授权**：可用组织统一管理成员席位、工作区归属和审计记录，组织管理员需显式加入工作区才可查看内容；对外默认仅按完整用户名搜索，被拉入外部工作区前需本人确认；个人、工作区和组织三类 Bot 均按明确授权隔离范围。
- **安全与开放集成**：内置邮件自助找回密码、滑动窗口限流、出站 SSRF 防护、二次验证 `/admin` 管理后台，以及 OpenAPI `/api/v1`、实时同步（支持可选 Redis 多实例协调）、HMAC-SHA256 Webhook、`.ics` 日历订阅、MCP（`oncue mcp`）与 Python 插件扩展点。

---

## 快速开始

### Docker 一键运行（推荐）

官方多架构镜像（`linux/amd64`、`linux/arm64`）同步发布至 Docker Hub（`u4e0a/oncue:latest`）与 GHCR（`ghcr.io/u4e0a/oncue:latest`），标签与 Release 版本对齐（如 `:v0.4.0`）：

```bash
docker run -d \
  --name oncue \
  --restart unless-stopped \
  -p 127.0.0.1:8000:8000 \
  -v oncue_data:/data \
  u4e0a/oncue:latest

curl -s http://127.0.0.1:8000/readyz
```

### Docker Compose

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core
docker compose pull
docker compose up -d
curl -s http://127.0.0.1:8000/readyz
```

可通过 `ONCUE_IMAGE=ghcr.io/u4e0a/oncue:v0.4.0` 锁定版本或切换镜像源；本地源码构建时追加 `--build`（`docker compose up -d --build`）。

访问 `http://127.0.0.1:8000` 创建首个管理员账号即可开始使用。PostgreSQL / MySQL / RustFS 与 Redis 多实例编排文件（`docker-compose.*.yml`）和 Nginx/Caddy HTTPS 反向代理示例见 [容器部署与反向代理指南](docs/guides/deployment.md)。

### 源码安装与运行

<details>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e "core/backend[dev,all]"
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

.\.venv\Scripts\python.exe -m oncue serve
```

</details>

<details>
<summary><b>macOS / Linux（bash / zsh）</b></summary>

```bash
git clone https://github.com/u4E0A/oncue-core.git
cd oncue-core

python3 -m venv .venv
./.venv/bin/python -m pip install -e "core/backend[dev,all]"
npm --prefix core/clients/web install
npm --prefix core/clients/web run build

./.venv/bin/python -m oncue serve
```

</details>

复制 [`.env.example`](.env.example) 为 `.env` 即可调整端口、数据库、对象存储、默认语言或可选全局模型；完整参数与 CLI 命令见 [配置与命令行参考](docs/guides/configuration.md)。

---

## 生态组成

| 组件 | 仓库 / 路径 | 说明 |
| ---- | ----------- | ---- |
| **开源核心服务端与 Web** | **`oncue-core`**（`core/`） | Apache-2.0 后端服务与 React 19 Web 工作台，独立运行且无配额限制 |
| **跨平台原生客户端** | [`u4E0A/oncue-client`](https://github.com/u4E0A/oncue-client) | 基于 Flutter 的 Apache-2.0 客户端，支持 Android、iOS、Windows 与 macOS |
| **可选外部扩展** | [`extensions/README.md`](extensions/README.md) | 通过独立 Python SPI 入口挂载外部扩展，无需改动核心源码 |

---

## 文档导航

完整索引位于 [docs/README.md](docs/README.md)：

- [快速入门与团队协作](docs/guides/getting-started.md) — 本地安装、成员邀请、作息设置、主题切换与可选模型接入
- [配置与命令行参考](docs/guides/configuration.md) — 完整 `ONCUE_*` 参数、限流阈值、模型示例与 `oncue` CLI 命令
- [容器部署与反向代理指南](docs/guides/deployment.md) — Docker Compose、PostgreSQL / MySQL / RustFS、备份与 Nginx/Caddy SSE 配置
- [系统架构与确定性内核](docs/guides/architecture.md) — 四层依赖边界、任务状态机、跨团队腾挪与多库持久化
- [REST API、Webhook 与 MCP 指南](docs/guides/api-and-integrations.md) — OpenAPI、鉴权令牌、事件订阅、Webhook、日历订阅与 MCP 服务
- [Python 插件开发（SPI）](docs/guides/plugin-development.md) — 基于 8 组 `importlib.metadata` 扩展点开发插件
- [多语言与翻译适配指南](docs/guides/localization.md) — 后端与 Web 端新增语言适配步骤

---

## 开发测试与参与贡献

```powershell
# 后端 lint、严格类型检查与离线测试套件
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy --config-file core\backend\pyproject.toml core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm and not live_db and not live_s3 and not live_redis" -v

# 前端类型检查、单测、生产构建与分包检查
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
npm --prefix core/clients/web run verify:bundle
```

- 提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)，安全漏洞请按 [SECURITY.md](SECURITY.md) 指引私密上报。

## 许可证

基于 [Apache License 2.0](LICENSE) 开源发布。
