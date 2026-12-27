# HomeOps

家庭服务器、网络、设备与自动化控制中心，基于 [Next.js](https://nextjs.org) 构建。

特别感谢 [imetn/homelab-os](https://github.com/imetn/homelab-os) 的作者和每一位贡献者。HomeOps 的网络仪表盘、拓扑视图和测速功能都受益于你们公开的代码与设计。感谢你们把这些成果分享给自建家庭服务器的朋友们。

**源码公开，使用受限。** 本项目包含 HomeLab OS 的衍生代码，适用 [MITNC-1.0](LICENSE) 的全部条款，含第 2 条的使用及再分发限制。请先阅读许可。

## 在线体验

[打开 HomeOps Demo](https://homeops-demo.godd.cc/) · [直接进入 3D 户型图](https://homeops-demo.godd.cc/#/scene) · [查看网线和电线](https://homeops-demo.godd.cc/#/scene?layers=ethernet,power)

在线版免登录，默认进入家庭概览。可以调整灯光、开合窗帘、体验第一人称漫游，也可以在[书房](https://homeops-demo.godd.cc/#/scene?zone=书房&layers=devices)点击飞牛 EVO 4 NAS，查看模拟主机负载、存储空间和硬盘温度，或在[网络概览](https://homeops-demo.godd.cc/#/overview)查看流量。所有设备和记录均为虚构，操作只在当前页面生效，刷新即可还原。分享功能只在同一浏览器内演示。请勿输入真实凭据或导入私人资料。

GitHub Pages 和自托管版共用核心页面、菜单和样式。构建时在全新临时 SQLite 库中生成虚构数据，只导出指定接口的展示结果。页面不连接自托管实例，也不装载私人扩展。真实设备、数据库、远程命令和 MCP 等能力需要自托管。Fork 后可在 Settings → Pages 中选择 GitHub Actions，再手动运行 Deploy HomeOps demo。之后推送到 `main` 会自动构建和发布。工作流会检出锁定的 3D 子模块，仅上传 `dist/pages`，无需应用密钥或家庭数据库。

## Fork 后先选运行方式

使用 Node.js 24.2+ 和 pnpm 10。首次克隆使用 `git clone --recurse-submodules <你的仓库地址>`。已有检出或更新分支后，在项目根目录运行以下命令。

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
```

3D 家具和设备模型来自 [openhome-3d](https://github.com/GodD6366/openhome-3d)。HomeOps 通过 Git 子模块锁定版本，pnpm 工作区直接加载源码。Docker 和 CI 构建前也要检出子模块，GitHub 下载的源码 ZIP 不含子模块文件。用 `pnpm models:check` 检查模型，用 `pnpm --dir packages/openhome-3d --silent run models curtain` 查询模型源码与尺寸。新增设备可让 AI 阅读[建模指南](packages/openhome-3d/skills/openhome-3d/SKILL.md)。

演示和真实实例请用各自的工作目录，避免实例密钥进入 Demo。

### 直接试看

运行 `pnpm demo`，打开 [本机演示](http://127.0.0.1:3001/)。首启自动迁移 SQLite，生成一套虚构家庭数据和独立密钥。仅开发模式的专用回环地址免登录，直接进入家庭概览。勿转发端口、输入真实凭据或导入私人文件。

- 网络管理包含模拟网关、DNS 查询、代理与分流、防火墙、设备访问、链路分析和时光机。实时计数、历史分布和事件是合成数据，配置修改保存在演示库中。链路分析不会连接输入的域名。
- 打开 3D 户型图，在「显示图层」里分别勾选网线、电线。可点击查看每条线路。模型、走线及尺寸仅供演示。
- 停止演示后将 `.data/demo` 整体移出仓库，再次启动可重新生成。旧版展厅也按此方式升级。演示模式拒绝加载实例环境文件。

### 初始化真实实例

在全新目录执行以下命令，无需改源码。初始化脚本仅创建本机 SQLite 空库和随机密钥，不覆盖已有实例。

```bash
pnpm setup:local
pnpm dev:local
```

访问 [管理员初始化](http://127.0.0.1:3000/setup)，本人创建首个管理员。备份 `.env.local` 与数据库，密钥请离线保管。按需在「模块与插件管理」启用模块，在「系统配置」填写自己的数据源。发行版保留插件框架，内置插件清单为空。正式部署、PostgreSQL 和加密户型导入见下文。

### 交给 AI 的接入说明

可以直接把这一段交给负责本地部署的 AI。

> 阅读 README 和 AGENTS.md。先确认当前目录是否已有实例，避免覆盖任何配置、密钥和数据。新实例按 SQLite 方式初始化，已有实例保持原 provider。启动后检查 /api/health/ready 和登录边界，让我亲自创建管理员并通过后台录入服务凭据。根据我的设备逐项接入，只做只读验证，不重启或改写路由器，不把密钥、库文件和户型提交到 Git。报告已接通的模块、缺失权限及依赖。不要打开演示变量来掩盖连接问题。

1. 网关使用 OpenWrt 的 ubus，先核对[网关 ACL](scripts/openwrt/GATEWAY.md)。高级采集依赖 maofan、luci.vantage，代理需要 Nikki 和 Mihomo，DNS 需配置 AdGuard Home。链路、ChinaDNS 和限速需要路由端对应的 [rpcd 脚本与权限](scripts/openwrt)。按设备实际支持情况启用。
2. 在登录后的网络管理中先读网关状态、DNS 日志、代理连接、区域矩阵。适配其他设备可从 `src/app/server/netdash-openwrt.server.ts`、`netdash-adguard-admin.server.ts`、`netdash-flows.server.ts` 和 `netdash-clash.server.ts` 入手。保留鉴权、输入校验和写入确认。演示适配器只在专用库启用，真实模式不回退到模拟数据。
3. 真实主机和智能家居分别按下方 SSH、Home Assistant 的流程配置。按需开启后台任务，公网部署前改用自己的 HTTPS 源并检查访问控制。

## 智能家居与 3D 户型图

自托管实例支持 Home Assistant、按小时记录的能源与环境趋势、维护待办、设备目录、施工图层、AP 接入关系和户型内的设备控制。只读访客链接可选 1、7 或 30 天，所有者可随时撤销。开启实时效果时访客可见模型灯光、窗帘等变化。访客可查看全部图层，包括房间、设备名称和备注、布线、施工照片与网络接入信息。请先检查内容并仅向可信接收人分享。旧版本的几何预览链接已失效，需由所有者重新签发。

私有数据仅在导入时读取。将自己的 `floorplan.json`、`interior.json` 和可选的 `network-bindings.json`、`survey.json`、`survey-frames/` 暂存于已忽略的 `.data/netdash-v2/`，结构见 [户型校验](src/app/server/smart-home/floorplan.ts) 和 [模型说明](packages/openhome-3d/README.md)。仅在导入进程中提供 `HA_BASE_URL`、`HA_TOKEN`、可选的 `HA_AREA_OVERRIDES` 和目标数据库、加密密钥。先执行 `pnpm exec tsx src/scripts/smart-home-publish.ts` 校验，确认目标后增加 `--apply`。导入后移走暂存文件，重启服务。运行时只从数据库读取加密的家庭配置、凭据和图纸。仅在可信的本机操作，勿将文件和密钥放进公开目录。

需要将同一家庭的 Mesh 连接地址加密入库时，先导入户型，再在导入进程提供 `HA_BASE_URL`、`NETDASH_MESH_URL`，复用同一家庭的路由器密码需显式设置 `NETDASH_MESH_USE_XIAOMI_PASSWORD=true`。使用上述脚本加 `--mesh` 校验，确认后用 `--mesh --apply` 导入。

## 导航与模块

- `/homepage` 是独立的可配置服务启动台。需要外部 AI 用量站点时，添加 ID 为 `ai-dashboard` 的服务卡，旧链接会使用其站点地址。
- 首页管理面板与其余管理页使用同一份[导航定义](src/app/components/homeops-navigation.ts)。窄屏从左上角打开菜单。
- `/admin/netdash/v2` 进入家庭概览。网络监控使用内嵌 HomeLab 视图，写操作由宿主鉴权和执行。详见[适配说明](scripts/netdash-v2/README.md)。
- `/admin/features` 管理模块和插件，`/agent` 提供 MCP 接入，`/admin/operations` 查看网络操作日志。
- AI 客户端通过 `/api/v1/public/openapi.json` 读取公开接口，通过 `/api/v1/capabilities` 发现凭据允许调用的能力。管理员会话或全权限 Token 可读取 `/api/v1/admin/openapi.json`，其中包含公开和管理接口以及当前启用的工具参数。

## 致谢与许可

感谢 [HomeLab OS](https://github.com/imetn/homelab-os) 及其贡献者。HomeOps 复用并适配了其主题与控件、网络仪表盘、拓扑、终端、硬件、时光机、代理、策略、容器、存储、网关、测速页面及[测速实现](tools/speedtest)。上游版本由 [构建脚本](scripts/netdash-v2/build.sh) 固定，适配差异保存在 [homeops.patch](scripts/netdash-v2/homeops.patch)。

本项目采用与上游相同的 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)，包含第 2 条的使用限制。再分发时请保留完整版权、许可及限制条款。内嵌依赖的许可见 [第三方声明](public/netdash-v2/LICENSE.txt)。

## 部署自己的实例

使用 Node.js 24 及以上和 pnpm。首次配置时将 `.env.example` 复制为 `.env.local`，选择独立的开发数据库，并配置登录和加密密钥。公网测速程序需要 Go 1.22 及以上，多主机 SSH 管理依赖 OpenSSH 客户端。Docker 与 Nixpacks 构建已包含这两项。

```bash
pnpm install --frozen-lockfile
bash scripts/build-speedtest-helper.sh
# 首次初始化 SQLite，路径与默认运行配置一致
mkdir -p .data
DATABASE_URL="file:$PWD/.data/homeops.db" pnpm db:migrate:deploy:sqlite
pnpm exec next dev -H 127.0.0.1
```

请先按 `.env.example` 生成独立的登录密钥和配置加密密钥，保留离线副本。首次注册完成之前仅允许本机访问。默认开发地址为 [localhost:3000](http://localhost:3000)。首次使用请在「模块与插件管理」启用需要的功能。若开发环境连接了实际家庭设备，手动执行的操作会立即作用于设备。

## 运行方式与安全边界

可选用 Dokploy 的 Nixpacks 应用托管，启动命令为 `pnpm run start:dokploy`。构建配置见 `nixpacks.toml`（corepack/pnpm 走 npmmirror，避免官方源 TLS abort）。本地开发推荐 Docker Dev（替代 PM2 常驻）：

```bash
docker compose -f compose.dev.yml up -d --build
docker compose -f compose.dev.yml logs -f
```

dev 容器运行 `next dev -p 9999`，挂载源码实时热更新，环境变量读取 `.env.local`；容器内的 `node_modules` 与 `src/generated`
与宿主隔离（Prisma 引擎按容器平台生成，宿主 macOS 生成物不会干扰）。修改 Prisma schema 后在容器内重新生成：
`docker compose -f compose.dev.yml exec homeops pnpm db:generate`。
开发模式默认设置 `APP_BACKGROUND_JOBS_ENABLED=false`，即使连接 Dokploy PostgreSQL，也不会启动备份、定时测速、
NetDash 采样/探测/恢复等后台任务。

（可选/历史）PM2 `homeops-dev`（`pnpm run pm2:dev:start`）仍可用于不启动 Docker 的本地场景。
生产发布先运行 `npm run check`，如需自动部署，在自己的仓库中配置 Dokploy；`scripts/deploy-check.mjs` 在容器启动前
校验数据库 provider、创建安全备份并执行对应迁移。

### 数据库选择（一次运行只能选择一个）

- 默认 `DATABASE_PROVIDER=sqlite`，数据文件位于 `<项目根>/.data/homeops.db`
  （目录 0700、文件 0600，启用 WAL / busy_timeout / foreign_keys / synchronous=NORMAL）。
- 选择 PostgreSQL 时：
  ```env
  DATABASE_PROVIDER=postgresql
  DATABASE_URL=postgresql://user:password@host:5432/postgres
  ```
  必须显式设置 PostgreSQL 连接串；配置错误直接启动失败，不自动回退。
- 两套 Prisma schema 与迁移分别位于 `prisma/sqlite/` 与 `prisma/postgresql/`，
  双 Prisma Client 只是构建产物（`postinstall` 自动生成到 `src/generated/`）；
  运行时工厂只实例化选中的 Client，不双写。跨库切换必须停机完成最终同步和校验。

### PostgreSQL 迁移工具（历史热备兼容）

`db-sync.ts` 可将 SQLite 一致性快照单向复制到 PostgreSQL，用于正式切库前的最终迁移；它不再由 PM2 常驻运行：

```env
POSTGRES_SYNC_ENABLED=true
POSTGRES_SYNC_ENV_FILE=.env.local.postgres.bak
POSTGRES_SYNC_SCHEMA=homeops
POSTGRES_SYNC_INTERVAL_SECONDS=300
POSTGRES_SYNC_STATE_FILE=.data/postgresql-sync-state.json
```

目标默认写入独立的 `homeops` schema，避免与同库 `public` schema 中的其他应用表冲突。每轮同步在
PostgreSQL 单个事务中按外键顺序替换普通业务表；大体量追加表按 ID 差异同步，并重置自增 sequence，随后逐表校验
行数和稳定内容 SHA-256；失败会整体回滚，只更新状态文件，不影响 SQLite 主服务。可用
`npm run db:sync:postgresql` 执行一次；`db:sync:postgresql:watch` 只保留给人工迁移窗口使用。
状态文件权限为 `0600`。正式切换时须暂停主服务，完成最后一轮同步并再次校验后再修改 provider。

生产部署请使用单个 Next.js 应用实例；进程内缓存、调度器和控制状态均以此约束为前提。

### 网络数据源

主路由使用 OpenWrt，保留小米 Mesh 无线终端采集。在系统配置中设置路由器地址和凭据。家庭网络页面需要管理员会话。未配置、无权限或设备不可达时，先检查连接和服务端日志。

- **主机与存储** 在「服务器」中登记主机，使用 SSH 时先通过可信渠道核对主机指纹。容器管理仅提供单个容器的启停、重启及查看操作。飞牛存储展示容量、磁盘与健康信息，具体指标取决于远端工具和权限。
- **跨环境部署** SSH 私钥文件必须在 HomeOps 运行环境内可读。容器部署时请只读挂载专用密钥。本机采集读取当前实例的数据，关联主机标签为 IP 时会先校验本机网卡，防止共享配置的其他实例对错误的主机执行操作。
- **SSH 一键接入** 在「服务器 → 主机配置」新增或编辑 SSH 主机，选择「一键接入」，填写地址、端口和账号，生成命令。用该账号在目标机终端执行并核对主机指纹，30 分钟内点击「验证并接入」。需要配置 `CONFIG_ENCRYPTION_KEY`，服务端安装 OpenSSH 工具。每台主机使用独立密钥，公钥加上 `restrict` 禁止端口转发等功能，仍允许以该账号执行命令，请使用最小权限账号。验证成功后才保存。服务重启或过期需重新生成。旧公钥不会自动撤销，停用、轮换或放弃接入时，请从目标账号的 `~/.ssh/authorized_keys` 中移除对应的 HomeOps 公钥。
- **网络测速** 公网测速由应用按需调用 `build/homeops-speedtest`，可通过 `SPEEDTEST_HELPER_BIN` 指定路径。内网测速测量当前浏览器到 HomeOps 的链路。主动测速会占用带宽，定时计划默认关闭，仅在后台任务和 NetDash 均启用时执行。
- **网关配置** OpenWrt 的 UCI 变更先暂时生效。确认管理连接正常后，再在倒计时结束前提交。未确认时由路由器回滚。重启、重拨、容器操作不受此回滚机制保护。
- **安全与策略** 区域矩阵和规则清单反映防火墙配置，设备管控在同一页的「设备管控」中操作。链路分析用于核对实际解析和代理路径。

### 升级与兼容

旧版 NetDash 书签会跳转至新版。首页沿用旧的 `myspeed` 卡片 ID，内置引擎独立记录测速历史，原 MySpeed 服务与数据不会被自动删除。网关配置所需的路由器权限见 [OpenWrt 接入说明](scripts/openwrt/GATEWAY.md)。

SQLite 和 PostgreSQL 的 `20261224150000_archive_artifacts` 迁移将旧版产物表改名归档，不再参与应用查询或双库同步。对象存储文件不受影响。

### 首页 Widget 模块与 MCP

每个带数据的首页 Widget 位于 `src/app/server/home-widgets/modules/`，通过 `registry.ts` 注册。模块声明自身的
ID、用途、配置键、敏感配置键、Agent 约束和只读 `fetch()`，首页 API、后台配置和 MCP 共用同一注册表。

MCP Streamable HTTP 入口为 `/api/v1/mcp/home`，需要 Session OWNER 或带 `home:widgets:read` scope 的 Bearer Token。
当前提供 `home_widgets.list`、`home_widgets.describe`、`home_widgets.test`、`home_services.list`，以及
`homeops://home/widgets` manifest resource；不会暴露秘密配置，也不提供任意代码或文件写入能力。

公网部署应启用 HTTPS，按需限制防火墙和反向代理来源。旧版 AI 配置、用量和 Lucky 状态接口需要授权。私有户型仅允许管理员会话访问，不向 API Token、MCP 或公共静态目录开放。

### 统一能力面：HTTP / MCP / CLI / Skill

整个服务的服务端能力集中在能力注册表 `src/app/server/capabilities/`，并同时输出为四张面：现有 HTTP API、
统一 MCP、统一 CLI 与运行时无关的 skill，四者共用同一 handler、同一 scope 门控与同一 Feature Manifest。

- **统一 MCP（2026-07-28，兼容旧版 Streamable HTTP）**：`/api/v1/mcp`（`homeops` server）。OWNER Session 或任意有效 Bearer Token，
  工具按 `ctx.scopes` 与功能开关动态过滤，工具名统一为 `{domain}_{verb}`（如 `netdash_dashboard`、`backup_trigger`）。
  提供 `homeops://capabilities` 清单 resource 与 `homeops_describe` 自描述工具。schema 较小的工具在
  `tools/list` 里直接带入参；`home_services_create`、`home_services_update`
  只留名字，调用前用 `homeops_describe` 取完整入参。危险操作由 input schema 中的 `confirm: "CONFIRM"` 字段在服务端强制校验。
  旧 `/api/v1/mcp/home` 保留首页工具契约。使用 `/agent` 配置客户端并按需限制新凭据的读写范围。全权限令牌等同于授权全部可用工具，请仅交给可信客户端。
- **统一 CLI**：`npm run homeops`（或 `~/.local/bin/homeops`，纯 HTTP 客户端）。
  配置顺序：仓库 `.env.local` → `~/.homeops/.env`（0600）→ `HOMEOPS_API_URL`/`HOMEOPS_API_TOKEN` 环境变量覆盖；
  凭据是单个 `HOMEOPS_API_TOKEN`（scope = 所选模块并集）。子命令镜像能力：
  `homeops capabilities [--domain <domain>]`、`homeops describe <domain> <verb>`、
  `homeops health [live|ready]`、`homeops <domain> <verb> [--data/--file/--yes/--json]`。
- **Skill（运行时无关）**：唯一 skill `skills/homeops/`（薄 SKILL.md + 薄封装脚本），
  内部按模块分节。SKILL.md 不内联 verb 清单，运行时用 `homeops capabilities --domain <module>` 与
  `homeops describe <module> <verb>` 从服务端注册表发现能力，服务端增删能力不需要重装 skill。
  外部机器一键安装，无需 clone 仓库：
  ```bash
  curl -fsSL https://<HOST>/api/v1/public/install-homeops.sh | bash -s -- \
    --api-url https://<HOST> --token <带 admin:tokens 的 Bearer Token>
  ```
  该自包含脚本会把 CLI 挂到 `~/.local/bin/homeops`，把唯一的 homeops skill 软链进
  `~/.openclaw/workspace/skills/` 与 `~/.codex/skills/`，并创建一个 Agent Token
  写入 `~/.homeops/.env` 的 `HOMEOPS_API_TOKEN`（0600）。也可用 `--modules a,b` 收窄 Token 的 scope、
  `--runtime openclaw|codex|all` 选运行时、`--dry-run` 预览；无 `admin:tokens` 权限的 Token 会降级为
  全部模块共用一个 Token。不知道 API Token 时可改用 `--user <OWNER用户名>`（交互输入密码登录创建），
  或 `--skip-tokens` 只装文件、凭据手工配置。仓库内仍可用
  `npm run skills:install -- --runtime openclaw|codex|all [--modules a,b] [--dry-run]`，
  用 `npm run skills:bundle` 生成可离线分发的 `dist/install-homeops.sh`。

对外交付（SkillHub 同款方式）：让外部 Agent 读取一行安装说明即可，无需解释参数：

> 根据 https://<HOST>/install/homeops.md 安装 HOMEOPS。

该文档即 `public/install/homeops.md`，包含一条命令的 SKILL 安装方案、凭据模式、
各运行时 skill 目录，以及 Codex（TOML/`codex mcp add`）与 OpenClaw（`openclaw.json`）
的 MCP 配置方案；MCP 端点统一为 `https://<HOST>/api/v1/mcp`。

能力分派同时提供普通 HTTP 端点：`GET /api/v1/capabilities`（可见能力清单）与
`POST /api/v1/capabilities/invoke`（`{ domain, verb, params }`，CLI 的底座）。

本地运维脚本（`db-restore`/`db-archive`/`db-sync`/`preset-import`/`netdash-operation`）维持原样；
备份恢复只经 API 生成一次性任务、仍在本机执行。

### 认证与安全边界（阶段二）

- 首次部署访问 `/` 会跳转 `/setup`：第一个注册的账户即 OWNER（管理员），
  创建后注册入口永久关闭。
- 认证由应用自身负责（Better Auth）：用户名+密码登录，内部邮箱统一为 `${username}@local.invalid`；
  必须设置 `BETTER_AUTH_SECRET`（≥32 字符）；有生产固定域名时设置 `BETTER_AUTH_URL`。
- `BETTER_AUTH_URL` 使用 `https://` 时 Session Cookie 强制 Secure；未配置固定地址或使用
  `http://` 时支持 localhost / 局域网 IP 登录，但 HTTP 链路本身不提供传输加密。
- 浏览器使用数据库 Session（默认 365 天滑动有效期，上限 400 天以符合浏览器 Cookie 规范，配合客户端保活）；
  可通过 `SESSION_MAX_AGE_DAYS`（最大 400）、`SESSION_FRESH_AGE_DAYS` 调整。
- 脚本/机器访问使用带 scopes 的 Bearer API Token（只存哈希与前缀，支持有效期与吊销）；
  恢复码只存哈希、单次使用，可重置密码。
- Cookie 写请求强制同源校验（Origin 必须匹配 Host 或受信任来源）；无 Origin 的 CLI
  写请求必须携带 Bearer Token。无全局 wildcard CORS：public API 返回
  `Access-Control-Allow-Origin: *`（无 credentials）；admin Session API 仅同源；
  admin Bearer API 仅 `ADMIN_ALLOWED_ORIGINS` 显式允许的来源。

### 功能开关（阶段三）

- 集中式 Feature Manifest：`/admin/features` 启停模块（smartHome / netdash / aiUsage / aiConfig / apiDocs / backup）。
- 禁用模块只停止页面、API 与后台任务，不删除数据；有配置的模块在升级实例时自动启用。
- 敏感配置使用 AES-256-GCM 加密存储（`CONFIG_ENCRYPTION_KEY` keyring，keyId 轮换）；
  个人明文模式 `ALLOW_PLAINTEXT_SECRETS=true` 时后台与日志持续显示高风险警告。
- 私有部署参数：`.config/preset.local.json`（0600）通过 `tsx src/scripts/preset-import.ts` 一次性导入。

### 备份与恢复（阶段五）

- 所有备份强制使用 `BACKUP_ENCRYPTION_KEY` 加密（.msbackup 逻辑归档：gzip NDJSON + manifest + SHA-256）。
- 定时备份默认每日 03:00（`BACKUP_SCHEDULE_HOURS` 调整），本地保留最近 30 份；
  在管理页配置 WebDAV 上传目标。凭据加密保存在本实例数据库。
- 管理页面 `/admin/backups`：查看备份、手动触发、选择备份生成恢复命令
  （单次使用、15 分钟过期）：`npm run db:restore -- --job <one-time-token>`。
  恢复 CLI 自动停止本地 PM2 开发进程 → 创建恢复前备份 → 验证归档 → 导入 → 重启并检查 readiness；
  失败自动用恢复前备份回退。

### 跨库迁移（停机操作）

```bash
# 导出（当前 provider）
tsx src/scripts/db-archive.ts export --provider <sqlite|postgresql> --url "$DATABASE_URL" \
  --out /tmp/archive.msbackup --key "$BACKUP_ENCRYPTION_KEY"
# 对空目标执行 migrations 后导入
npm run db:migrate:deploy:<sqlite|postgresql>
tsx src/scripts/db-archive.ts import --provider <目标> --url "$目标URL" \
  --in /tmp/archive.msbackup --key "$BACKUP_ENCRYPTION_KEY"
```

归档保留原始 ID、时间戳、关系与全部业务历史；导入前后逐表计数与 SHA-256 校验。
CLI 只输出新的 `DATABASE_PROVIDER`/`DATABASE_URL` 要求，不修改 env/PM2 文件；人工修改后启动，原库保留为回滚源。

## 系统配置

在 `/admin/settings` 中配置网络与服务。个人设置保存在所选数据库中，启动时只需从环境提供数据库连接与密钥等部署参数。旧部署如使用环境变量保存服务地址和凭据，请在后台重新录入。

首页服务使用数据库中的服务卡和组件配置。未设置路由器、设备或服务时，先填写地址再启用采集。Pocket ID 需要 HTTPS 的 `BETTER_AUTH_URL`、发行方地址、用户 subject 与绑定的管理员用户名。

如需迁移旧 Homepage 配置，请用 `--source` 指定文件。先运行 `npm run homepage:config:migrate -- --dry-run --source /path/to/services.yaml` 核对字段，再去掉 `--dry-run` 写入本地加密配置。如需一并导入 Miloco 配置，请显式设置 `MILOCO_CONFIG_PATH`。迁移后首页 Widget 不再依赖原文件。

使用飞牛影视前，在首页服务设置中填写服务地址、请求签名前缀及 API Key，再设置访问令牌或账号密码。

AI API Key 和模型由「系统配置 → AI 服务」分区管理（兼容旧地址 `/admin/ai-config` 自动跳转）。

### NetDash 网络自愈

网络自愈后台任务每分钟读取 UptimeRobot，API 请求失败时会降级到公开状态页。只有配置的公网监控全部故障、内网健康检查全部正常、iKuai API 可达、域名 A 记录仍匹配当前公网 WAN IP 时，才会判定为路由公网入口故障。若外网完全中断导致两种 UptimeRobot 数据源都不可达，只有 iKuai 同时明确报告 WAN 失败才会进入本地 WAN 故障分支；iKuai 仍报告 WAN 正常时不会因监测源不可达而重启。单服务故障、DNS 漂移或证据缺失只通过现有 Bark 通知。

路由动作使用 iKuai 官方 `/api/v4.0/system/reboot-schedules` 创建两分钟后执行的一次性计划，不调用未验证的立即重启或重拨端点。允许窗口按 `Asia/Shanghai` 计算，开始小时包含、结束小时不包含；默认是 00:00–07:00。窗口外只通知，不会排队到夜间。默认关闭自愈并启用观察模式，可在 NetDash 的“配置 → 连接”中启用；建议先观察至少一次真实告警，再关闭观察模式。状态和最近动作可从 `GET /api/netdash/recovery` 查看，同源 `POST` 可手动触发一轮检测。

NetDash 的消息中心会展示最近 50 条网络操作，包含操作人、原因、诊断证据、执行状态、iKuai 计划 ID、重启前后 WAN IP 和最终结果；主页面不单独占用内容区。人工维护通过 `npm run netdash:operation -- record ...` 在动作前写入日志，动作结束后使用 `complete --id ...` 回填；iKuai 重启必须使用 `reboot --actor NAME --reason TEXT --confirm-router-reboot --evidence "A||B"` 显式确认真实路由动作，命令会先持久化 pending 日志，再创建一次性重启计划。未传确认参数时直接拒绝，不进行验证性实机重启。

## 从同一套代码构建私人实例

直接使用本仓库即可启动空插件版或虚拟家庭。个人配置、模型和业务扩展应由独立的私有仓库维护。核心升级时锁定已审核的提交和源码归档摘要。不要把真实部署目录直接复制进发行版。

外部构建器先解包干净的核心源码，在解包目录中调用以下函数，然后执行依赖安装、类型检查和构建。插件拥有应用代码权限，只打包自己审核过的源码。安装阶段不需要生产凭据。

```js
import { composeExtensions } from './scripts/compose-extensions.mjs';

composeExtensions('/path/to/extensions', ['example']);
```

每个扩展以目录名作为 ID。以下为最小的目录结构。

- `extension.json` 声明 `feature`、`label`、`description`、`scopes` 数组。可提供 `settings`、`requiredSettings` 和 `skill`。敏感字段禁止设置默认值。
- `plugin/manifest.ts` 导出以 feature 加 `PluginManifest` 命名的纯元数据，`plugin/index.ts` 导出以 feature 加 `Plugin` 命名的服务端对象。接口见 `src/plugins/types.ts`。前端清单不得依赖服务器对象。
- `files/src/app/` 放 Next.js 页面、路由、服务与测试，遵循应用中的相对目录。仅允许新增文件。每个路由自行校验会话、权限及模块开关。菜单隐藏不等于接口鉴权。
- 新增能力时 `skill` 提供 name、domain、suffix、scopes。配套 `skill.md` 以 `### 域名 — 说明` 开头。能力由插件对象返回。运行 `npm test` 核对权限、目录和文档。
- 可选第三参数 `{ avatar: '/path/to/avatar.ts' }` 仅影响当前构建，导出的 `createAvatar` 必须匹配默认角色的动作及释放接口。

增减扩展要重新生成源码树。移除时不会执行卸载 SQL。不要在演示目录安装私人扩展，也不要把真实库的配置注入构建进程。
