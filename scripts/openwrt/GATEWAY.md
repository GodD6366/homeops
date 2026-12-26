# OpenWrt 统一网关配置（最小权限 ACL 与回滚保护）

本文档说明 HomeOps `/admin/netdash/v2/settings`（OpenWrt 统一网关配置）在路由器侧的最小权限配置、回滚保护机制与排查方法。

## 1. 权限范围与安全边界

HomeOps 复用现有的 OpenWrt ubus 登录凭据（`OPENWRT_ROUTER_URL`、`OPENWRT_ROUTER_USERNAME`、`OPENWRT_ROUTER_PASSWORD`），后端对所有 RPC 实行硬编码白名单约束，**严禁调用 `file.exec`、`rc` 或任意 shell 命令**。

仅允许调用以下受限 RPC：

| 类别 | ubus 对象与方法 | 受限范围 |
| --- | --- | --- |
| UCI 只读 | `uci.get`, `uci.changes` | 仅限 `network`、`dhcp`、`firewall` |
| UCI 受控写入与回滚 | `uci.add`, `uci.set`, `uci.delete`, `uci.revert`, `uci.apply`, `uci.confirm`, `uci.rollback` | 仅限 `network`、`dhcp`、`firewall` 的白名单节与字段 |
| 接口状态与重拨 | `network.interface.dump`, `network.interface.<wan>.{status,up,renew}` | 排除 `lan` 与 `loopback` |
| 动态租约 | `luci-rpc.getDHCPLeases` | 只读 |
| 系统信息与重启 | `system.{board,info,reboot}` | 重启需二次确认且禁止在待确认窗口内执行 |

## 2. 安装最小权限 rpcd ACL（推荐）

如果 `OPENWRT_ROUTER_USERNAME` 为 `root`（拥有 OpenWrt 默认完整 rpcd 权限），可直接读写上述受限 RPC。
如果你在 OpenWrt 上使用独立受限 `rpcd` 登录账号，或希望显式声明权限集合，可按以下步骤安装 `homeops-gateway.json`：

```sh
# 1. 将脚本目录复制到路由器临时目录
scp scripts/openwrt/homeops-gateway.json scripts/openwrt/install-gateway-acl.sh root@192.0.2.1:/tmp/

# 2. 登录路由器安装 ACL 并重启 rpcd
ssh root@192.0.2.1 'sh /tmp/install-gateway-acl.sh install'

# 3. 检查安装状态
ssh root@192.0.2.1 'sh /tmp/install-gateway-acl.sh status'
```

### 可选：为专用受限 rpcd 账号授权

如果使用独立账号（例如 `homeops`）而非 `root`：

```sh
uci add rpcd login
uci set rpcd.@login[-1].username='homeops'
uci set rpcd.@login[-1].password='$p$homeops'
uci add_list rpcd.@login[-1].read='homeops-gateway'
uci add_list rpcd.@login[-1].write='homeops-gateway'
# 若有多个 WAN 接口（如 wan2），请在 homeops-gateway.json 中追加对应 network.interface.<name>
uci commit rpcd
/etc/init.d/rpcd restart
```

> 卸载命令：`sh /tmp/install-gateway-acl.sh uninstall`

## 3. 连接异常超时自动回滚保护机制

所有通过 HomeOps 执行的 UCI 配置变更（WAN、LAN、DHCP、静态租约、端口转发、防火墙规则与快照恢复）均受四层保护：

1. **前置冲突拦截**：写前检查 `uci.changes`，若检测到 LuCI 等外部渠道存在未提交的挂起修改则立即中止，防止误提交陌生改动。
2. **变更前自动快照**：每次写入前自动捕获脱敏配置快照（不含 PPPoE 密码）存入本地数据库（最多保留 20 份），后续支持按域恢复。
3. **暂态应用与倒计时回滚**：全部 UCI 变更通过 `uci.apply({ rollback: true, timeout })`（默认 60 秒，可选 30–180 秒）下发，由 OpenWrt `rpcd` 守护进程接管自动回滚定时器。
4. **连通性探针与显式确认**：页面与 MCP 提供 `probe` 探测路由器连通性；管理员点击「确认保留」或调用 `netdash_gateway_confirm` 执行 `uci.confirm` 后才会正式固化。若修改 LAN IP 或防火墙规则导致失联，`rpcd` 会在超时到期后自动恢复变更前配置并重载网络服务。

## 4. 常见问题排查

- **提示 `UBUS_PERMISSION_DENIED`（ubus 错误码 5/6）**：确认 OpenWrt 账号具备 `homeops-gateway` ACL 授权，且 `rpcd` 已重启（已登录的旧会话会自动重登刷新权限）。
- **提示 `EXTERNAL_UCI_PENDING`**：路由器 `/tmp/.uci` 中有未提交的挂起配置（常见于 LuCI 未点击“保存并应用”）。请先在 LuCI 提交或放弃后重试。
- **提示 `PENDING_TRANSACTION_EXISTS`**：当前已有一笔暂态变更正在等待确认。请先在页面顶部横幅点击「确认保留」或「立即回滚」，或等待倒计时自动回滚结束。
- **多 WAN 接口**：若路由器 WAN 接口名不是 `wan`（如 `wan_pppoe`），请同步在 `homeops-gateway.json` 中将对应 `network.interface.<iface>` 加入 `read`/`write` 权限。

## Tailscale

在 OpenWrt 25.12 使用官方软件源安装 `tailscale`、`luci-app-tailscale-community` 和 `luci-i18n-tailscale-community-zh-cn`，启用并启动 tailscale 服务。
HomeOps 使用社区版 LuCI 提供的只读 ubus 方法 `tailscale.get_status` 和 `tailscale.get_settings`。如果使用受限 rpcd 账号，只需额外授予这两项读取权限。
在「OpenWrt → Tailscale」查看状态，使用「打开 LuCI」进入路由器的「服务 → Tailscale」自行登录。登录、路由宣告、DNS 和防火墙配置由路由器管理。
