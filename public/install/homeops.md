# HOMEOPS 安装与 MCP 配置

## 概述

HOMEOPS 是 homeops 的统一能力面：CLI、Skill 与 MCP 三张入口，共用同一能力注册表、
同一 Bearer Token scope 门控与同一危险操作 confirm 校验。外部机器只需一条命令即可完成
CLI + Skill 安装，MCP 则只需一段配置，均无需 clone 仓库、无需 npm。

## 适用场景（先判断，避免打扰用户）

- **外部机器 / 其他 Agent 接入 HOMEOPS** → 直接执行第一节的一条命令，**不要询问是否安装**。
- **只接 MCP、不需要 CLI/Skill** → 直接跳到第四节配置 MCP。
- **只装部分能力** → 用 `--modules` 参数；只装一个运行时用 `--runtime`。

## 一、检查并安装

```bash
command -v homeops && homeops capabilities --json
```

- 已安装 → 直接使用，不再询问。
- 未安装 → 执行：

```bash
curl -fsSL https://<HOST>/api/v1/public/install-homeops.sh | bash -s -- \
  --api-url https://<HOST> \
  --token <带 admin:tokens 的 Bearer Token>
```

> 该脚本为自包含安装器（仅要求 Node.js >= 24），会写入 `~/.homeops/` 并把 `homeops`
> 挂到 `~/.local/bin/homeops`，然后按所选运行时把 skill 软链到对应 skills 目录。

装之前可先确认线上 bundle 是当前版本（合并后应为 `5` 个文件 + 对应 revision）：

```bash
curl -sI https://<HOST>/api/v1/public/install-homeops.sh | grep -i x-homeops-bundle
# x-homeops-bundle-files: 5
# x-homeops-bundle-revision: <12 位内容指纹>
```

## 二、凭据模式（Token 引导）

在 [MCP 接入页](/agent) 签发 Token 时默认勾选全权限 `*`，包含网络写入和凭据管理。签发前可选择只读、日常助手或自定义权限。已有 Token 保留原授权。

- **`--token` + `admin:tokens`（或 `*`/OWNER）** → 创建一个 Agent Token（`homeops-agent`），
  scope 取所选模块并集，写入 `~/.homeops/.env` 的 `HOMEOPS_API_TOKEN`（0600，Token 不回显）。
- **`--token` + 普通 scope** → 不新建 Token，直接把它写成 `HOMEOPS_API_TOKEN`。
- **`--modules a,b`** → 只授予这些模块的 scope（默认取当前安装目录中所有模块的权限并集）。
- **`--user <OWNER用户名>`** → 交互式输入密码登录后创建同一个 Agent Token（需要 TTY）。
- **`--skip-tokens`** → 只安装 CLI 与 skill，凭据稍后手工补进 `~/.homeops/.env`。
- **`--dry-run`** → 只打印安装计划，不写文件、不创建 Token。

安装完成后用 `homeops capabilities --json` 验证可见能力；危险操作仍由服务端强制
`confirm=CONFIRM` 校验，`--yes` 仅在用户明确授权写操作时使用。

## 三、SKILL 安装目录

安装器默认同时写入 `openclaw` 与 `codex`（可用 `--runtime openclaw|codex|all` 指定）：

| 运行时 | Skill 目录 |
| --- | --- |
| OpenClaw | `~/.openclaw/workspace/skills/` |
| Codex | `~/.codex/skills/`（或项目下 `.agents/skills/`） |
| Claude Code | `~/.claude/skills/` |
| Cursor | `~/.cursor/skills/` |
| Windsurf | `~/.codeium/windsurf/skills/` 或项目下 `.windsurf/skills/` |

安装产物只有一个 skill（目录名 `homeops`），内部按模块分节；`--modules homeops-home,homeops-netdash`
只收窄 Agent Token 的 scope，不影响 skill 数量。
新安装的 skill 需要**新会话或重启对应 Agent** 才会被识别，运行中的会话不会自动加载。

### Skill 是薄封装

唯一的 SKILL.md 只描述“怎么发现、怎么调用、各模块规矩”，**不内联 verb 清单和参数 schema**，
真源始终是服务端能力注册表：

```bash
homeops capabilities --domain netdash --json  # 该 Token 在本域可见的 verb
homeops describe netdash dashboard               # 单个 verb 的入参、scope、confirm 要求
```

因此服务端新增或下线能力时不需要重装 skill；但 skill 文件本身的改动仍要新会话才生效。

## 四、MCP 配置方案

统一 MCP 端点：`https://<HOST>/api/v1/mcp`（协议版本 `2026-07-28`，server 名 `homeops`，兼容旧版 Streamable HTTP）。
认证支持任意有效 Bearer Token 或 OWNER Session；工具按 Token scope 与功能开关动态过滤，
工具名统一为 `{domain}_{verb}`（如 `backup_trigger`）。

### Codex（已验证）

```sh
codex mcp add homeops --url https://<HOST>/api/v1/mcp \
  --bearer-token-env-var HOMEOPS_API_TOKEN
```

等价 `~/.codex/config.toml`：

```toml
[mcp_servers.homeops]
url = "https://<HOST>/api/v1/mcp"
bearer_token_env_var = "HOMEOPS_API_TOKEN"
```

Codex 进程需要能读到 `HOMEOPS_API_TOKEN` 环境变量；不会自动加载 `~/.homeops/.env`。
一键安装器按 Skill 保存的是独立 Token，MCP 用的 Token 需另外配置到该环境变量。

### OpenClaw

1. 打开 HOMEOPS 的 `/admin/security/tokens`，点击「填入推荐缩小权限」，再创建 Token。
2. 在 OpenClaw 所在机器的 `~/.openclaw/.env` 中设置 `HOMEOPS_MCP_API_TOKEN=<刚创建的 Token>`，
   文件权限设为 `0600`。
3. 将以下内容**合并**到 `~/.openclaw/openclaw.json`，不要覆盖现有配置。

```json
{
  "mcp": {
    "servers": {
      "homeops": {
        "url": "https://<HOST>/api/v1/mcp",
        "transport": "streamable-http",
        "headers": { "Authorization": "Bearer ${HOMEOPS_MCP_API_TOKEN}" }
      }
    }
  }
}
```

4. 验证真实连接（OpenClaw 2026.9.8 的 CLI 已提供以下命令）：

```sh
openclaw mcp probe homeops --json
```

应返回 `homeops_describe`。其余工具取决于令牌权限和模块开关。
新开 Agent 会话即可调用；已运行的 Gateway 若未应用配置，使用其重载或重启流程。
`homeops capabilities` 只能验证普通 HTTP 能力面，不能替代 MCP probe。

### 推荐开放的能力

| 能力 | 工具示例 | 推荐 scope |
| --- | --- | --- |
| 首页服务目录：查询、新增、修改、排序、删除 | `home_groups_list`, `home_services_list/describe/create/update/reorder/delete`, `home_widgets_list/test` | `home:widgets:read`, `home:services:write` |
| 网络状态、设备、异常、历史趋势、操作日志 | `netdash_dashboard/devices/anomalies/trends/operation_list` | `netdash:read` |
| 网关、DNS、代理、主机与容器状态 | `netdash_gateway_status`、`netdash_adguard_settings`、`netdash_clash_overview`、`netdash_infra_hosts`、`netdash_docker_overview` | `netdash:read` |
| 网关配置、设备管控、容器操作、主动测速 | `netdash_gateway_apply_lan`、`netdash_device_limits_set`、`netdash_docker_action`、`netdash_speedtest_run` | `netdash:write` |
| AI 用量、费用与历史分析 | `aiUsage_summary`, `aiUsage_analysis` | `aiUsage:read` |
| 智能家居概览、设备查询与户型分享状态 | `smartHome_overview`, `smartHome_search`, `smartHome_share_status` | `smartHome:read` |
| 备份清单与保留设置查询 | `backup_list`, `backup_retention_get` | `backup:read` |

业务功能关闭时，对应工具不会出现在清单中。「填入推荐缩小权限」允许修改首页服务目录，
不包含凭据管理、网络控制或备份恢复。需要查询智能家居时，另行勾选 `smartHome:read`。

### 首页服务卡片

- 先 `home_services_list` 和 `home_groups_list`。已有相同地址就 `home_services_update`，不要再建一张。
- 新增用 `home_services_create`，最少传 `name` 和 `href`。例如 `{"name":"Multica","href":"https://multica.example.com"}`。
  不传 `group` 时公网归 `public`，局域网归 `intranet`。不传 `widgetId` 时只做入口。
  要在卡片上显示在线状态，再传 `widgetId: "probe"` 和 `probePath`（如 `/health`）。
- 修改用 `home_services_update`，只传要改的字段。去掉 Widget 传 `widgetId: null`。隐藏传 `enabled: false`。
- 删除用 `home_services_delete`，传 `id` 和 `confirm: "CONFIRM"`。删掉的卡片不会自动加回来。
- 参数/业务错误以 MCP `isError: true` 返回，文本 JSON 含 `status/message/details`，不要把工具调用成功等同于业务成功。

### 通用 mcpServers 格式（Claude Code 等，参考）

```json
{
  "mcpServers": {
    "homeops": {
      "type": "http",
      "url": "https://<HOST>/api/v1/mcp",
      "headers": { "Authorization": "Bearer <TOKEN>" }
    }
  }
}
```

或：

```sh
claude mcp add --transport http homeops https://<HOST>/api/v1/mcp \
  --header "Authorization: Bearer <TOKEN>"
```

## 五、验证

```bash
homeops capabilities --json               # 当前 Token 可见能力清单
homeops capabilities --domain netdash   # 只看一个域
homeops describe netdash dashboard         # 单个能力的入参、scope、confirm 要求
homeops health ready                      # 服务就绪探活
```

MCP 接入后，schema 较小的工具可直接调用；`home_services_create`、`home_services_update` 的入参不在清单里，调用前用 `homeops_describe` 或 `homeops://capabilities` 取完整 schema。
修改配置或新装 skill 后需重启/新开会话验证，不要仅凭“已写入配置”声称安装成功。

## 六、安全提示

- Token 只写入 `~/.homeops/.env`（0600），不要在对话或日志中回显 Token。
- 优先用 `admin:tokens` Token 引导，让每个 skill 持有最小 scope；普通 Token 会共享降级。
- 危险操作必须显式 `confirm=CONFIRM`；创建、编辑、评论等普通写操作按工具 schema 调用。
