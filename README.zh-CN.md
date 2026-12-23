<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
  <img alt="OnCue" src="docs/assets/logo-light.svg" width="220" />
</picture>

**自部署任务协同与确定性排期系统——把群聊和纪要整理成可执行计划，并在不暴露团队细节的前提下协调冲突。**

[![CI](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml/badge.svg)](https://github.com/u4E0A/oncue-core/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/u4E0A/oncue-core?include_prereleases&label=Release)](https://github.com/u4E0A/oncue-core/releases)
[![Docker](https://img.shields.io/badge/Docker-u4e0a%2Foncue-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/u4e0a/oncue)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](core/backend/pyproject.toml)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=18181B)](core/clients/web/package.json)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[快速开始](#快速开始) · [完整文档](docs/README.md) · [原生客户端](https://github.com/u4E0A/oncue-client) · [English](README.md)

<br />
<img alt="OnCue 工作台时间轴" src="docs/assets/workspace-timeline.png" width="880" />
<br />
<table>
  <tr>
    <td align="center" width="33%">
      <img alt="7 日周视图" src="docs/assets/workspace-week.png" width="280" /><br />
      <sub><b>7 日周视图</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="状态看板" src="docs/assets/workspace-board.png" width="280" /><br />
      <sub><b>状态看板</b></sub>
    </td>
    <td align="center" width="33%">
      <img alt="待处理与协商" src="docs/assets/workspace-inbox.png" width="280" /><br />
      <sub><b>待处理与协商</b></sub>
    </td>
  </tr>
</table>

</div>

---

## 为什么选择 OnCue？

- **无模型也能完整使用，按需接入 AI**：建卡、排期、拖拽改期、转派和状态流转完全不依赖大模型，零内置假数据兜底；需要整理杂乱聊天记录或生成改期方案时，可随时接入 DeepSeek、OpenAI 或本地 Ollama。
- **跨团队保密协调**：跨工作区出现时段撞车时，系统仅交换脱敏后的忙闲余量，帮助成员腾挪时间，同时绝不向外部团队暴露任务标题和项目内部细节。
- **依赖与冲突防错**：自动拦截环形前置依赖、严格按前序完成状态解锁任务，并在保存改期前实时推演下游影响；误点完成可在 5 秒内撤销。
- **开箱单机运行，也可平滑扩展**：默认单进程 + SQLite + 本地附件目录开箱即用；生产环境可平滑切换 PostgreSQL / MySQL、S3 / MinIO 对象存储、Webhook、日历订阅与 MCP 工具。

---

## 核心特性

- **三视图协同工作台**：内置日时间轴（含本周弹性区与当前时间线）、7 日拖拽周视图和状态看板，支持个人空间与多团队工作区无缝切换。
- **多语种录入与归属核对**：支持中/英/日混合文本拆解，提交前可对照原文逐条核对负责人、时间与前置依赖，避免成员同姓或转发视角搞混。
- **清晰的拒绝与协商流转**：区分直接拒绝和改期/转派协商，无需 AI 即可结合成员忙闲给出可选方案，并可按需开启 AI 补充建议。
- **项目资料共享与任务附件**：任务可关联共享资料（常规数值更新自动同步，口径变化会提醒确认），并支持上传、图片预览和下载任务附件。
- **管理控制台与开放集成**：二次验证 `/admin` 后台统一管理站点配置、公告、模型探测、Prompt 版本与热备份；提供 OpenAPI `/api/v1`、实时同步、HMAC Webhook、MCP 服务（`oncue mcp`）及 8 组 Python 扩展入口。

---

## 快速开始

### Docker 一键运行（推荐）

官方多架构镜像（`linux/amd64`、`linux/arm64`）同步发布到 Docker Hub（`u4e0a/oncue:latest`）与 GHCR（`ghcr.io/u4e0a/oncue:latest`），版本号与 GitHub Release tag 对齐（如 `:v0.1.1`）：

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

可通过 `ONCUE_IMAGE=ghcr.io/u4e0a/oncue:v0.1.1` 指定版本或镜像源，或在本地源码构建时追加 `--build`（`docker compose up -d --build`）。

浏览器访问 `http://127.0.0.1:8000`，按引导注册首个管理员账号即可开始使用。PostgreSQL / MySQL / MinIO 编排文件（`docker-compose.*.yml`）与 Nginx/Caddy HTTPS 反向代理配置见 [容器部署与反向代理指南](docs/guides/deployment.md)。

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

复制 [`.env.example`](.env.example) 为 `.env` 即可自定义端口、数据库连接或可选全局模型；全量 `ONCUE_*` 参数与 CLI 命令参见 [配置与命令行参考](docs/guides/configuration.md)。

---

## 生态组成

| 组件 | 仓库 / 路径 | 说明 |
| ---- | ----------- | ---- |
| **开源核心服务端与 Web** | **`oncue-core`**（`core/`） | Apache-2.0 后端服务与 React 19 Web 工作台，独立运行且无任何配额限制 |
| **跨平台原生客户端** | [`u4E0A/oncue-client`](https://github.com/u4E0A/oncue-client) | 基于 Flutter 的 Apache-2.0 客户端，支持 Android、iOS、Windows 与 macOS |
| **可选外部扩展** | [`extensions/README.md`](extensions/README.md) | 通过独立 Python SPI 入口挂载外部扩展，无需改动核心源码 |

---

## 文档导航

完整索引位于 [docs/README.md](docs/README.md)：

- [快速入门与团队协作](docs/guides/getting-started.md) — 本地隔离环境安装、成员邀请、工作作息与自定义模型配置
- [配置与命令行参考](docs/guides/configuration.md) — 完整 `ONCUE_*` 环境变量表、模型示例与 `oncue` CLI 命令
- [容器部署与反向代理指南](docs/guides/deployment.md) — Docker Compose、PostgreSQL / MySQL / MinIO、数据库备份与 Nginx/Caddy 配置
- [系统架构与确定性内核](docs/guides/architecture.md) — 四层依赖边界、任务状态机、跨团队腾挪与多库持久化
- [REST API、Webhook 与 MCP 指南](docs/guides/api-and-integrations.md) — OpenAPI、鉴权令牌、事件订阅、Webhook 与内置 MCP Server
- [Python 插件开发（SPI）](docs/guides/plugin-development.md) — 通过 8 组 `importlib.metadata` 扩展点开发插件
- [多语言与翻译适配指南](docs/guides/localization.md) — 后端与 Web 端新增语言接入步骤、占位符/复数规范与构建校验

---

## 开发测试与参与贡献

```powershell
# 后端 lint、严格类型检查与离线测试套件
.\.venv\Scripts\python.exe -m ruff check core\backend
.\.venv\Scripts\python.exe -m mypy --config-file core\backend\pyproject.toml core\backend\oncue
.\.venv\Scripts\python.exe -m pytest core\backend\tests -m "not live_llm and not live_db and not live_s3" -v

# 前端类型检查、单测与生产构建
npm --prefix core/clients/web run typecheck
npm --prefix core/clients/web run test
npm --prefix core/clients/web run build
```

- 提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)，安全漏洞请按 [SECURITY.md](SECURITY.md) 指引私密上报。

## 许可证

基于 [Apache License 2.0](LICENSE) 开源发布。
