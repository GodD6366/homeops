# NetDash V2

开发时运行 `npm run dev`，管理员从首页管理面板进入。原版 HomeLab OS 的版本固定在 `build.sh`。修改前端适配器或 Three.js 场景后，在项目根目录运行 `bash scripts/netdash-v2/build.sh`，重新生成 `public/netdash-v2` 的静态页面与许可证。构建需要 Git、Node 和 pnpm，应用运行时不依赖上游站点。

管理员从 `/admin/netdash` 默认进入 `/admin/netdash/v2`。原 `/netdash/v2` 及子路径仍可用。旧书签走兼容跳转。

延迟探测图标按服务 ID 匹配。Google 沿用 HomeLab 的 SVG。其余图标来自 [OpenAI](https://openai.com/favicon.ico)、[YouTube](https://www.youtube.com/s/desktop/10f48ce7/img/favicon_48x48.png)、[哔哩哔哩](https://www.bilibili.com/favicon.ico) 和 [淘宝](https://www.taobao.com/favicon.ico) 的站点图标，经 Vite 内联，浏览器无需外连。

## 原版组件与扩展

构建脚本先把 `homeops.patch` 应用到固定版本的上游源码，再将 `overlay/` 下新增的数据适配器和必要的功能扩展复制到其 `src/`，在上游依赖和 tsconfig 下检查类型。宿主使用 `sync-styles.mjs` 从这份源码生成 `src/app/homelab.css`，与内嵌应用共用主题变量、侧栏、搜索、分段控件、标签和按钮。修改样式时请调整上游补丁或提取脚本，避免手改生成文件。

| 页面 | 原版组件与数据 |
| --- | --- |
| 概览、拓扑、终端、硬件、时光机 | OverviewV5、TopologyV5、ClientsV5、HardwareRadioV5、TimelineView，宿主下发采集快照 |
| 代理与分流 | ProxyV5 显示活动连接和策略组，操作调用 Clash API，规则编辑进入高级配置 |
| 测速 | SpeedV5，内置引擎与局域网传输接口，保留历史、分享、定时与告警 |
| 容器 | DockerV5，按主机读取容器、镜像、挂载、日志及启停操作 |
| 存储 | DriveV5，只读空间、磁盘健康及 SMART，支持 `?host=` 定位 |
| OpenWrt | SettingsV5，网关设置、操作确认、快照与自动回滚 |
| 安全与策略 | PolicyV5，数据范围见下文 |

多主机接入、飞牛以外的服务目录、Nikki 高级配置、AdGuard Home、ChinaDNS-NG、设备访问分析和链路分析需要原版以外的能力，沿用宿主扩展。首页、插件、MCP 与系统管理同样使用共享样式。

独立模块在收到同源父窗口的初始化消息后读取自己的 API。只放行 `entry.tsx.in` 中列出的路径及 HTTP 方法，服务端仍需逐项鉴权。切换模块时由宿主重新选择数据源，同一模块切换标签时保留历史记录。

## 网络管理

所有页面由宿主统一提供侧栏、移动端抽屉和主题。原版组件负责页面布局与交互，宿主提供鉴权、遥测与同源 API。路由定义在 `src/app/netdash/v2/modules.ts`，首页和全站导航共用 `src/app/components/homeops-navigation.ts`。修改宿主菜单无需重建静态页面。

- `/admin/netdash/v2/chinadns` 查看 ChinaDNS-NG 分流与上游配置。保存配置或重启会先请求确认。
- `/admin/netdash/v2/adguard` 展示 AdGuard Home 查询、拦截、活跃客户端和上游统计。域名进入链路分析，客户端 IP 进入设备访问分析。
- `/admin/netdash/v2/devices?ip=…` 按客户端汇总 Mihomo 连接与近期 DNS 查询，点域名带上来源 IP。
- `/admin/netdash/v2/trace?domain=…&ip=…` 复用链路追踪流程。域名探测是全网结果，单独列出与来源 IP 匹配的实测连接。打开链接只发起查询，变更规则需要手动操作。

除 AdGuard Home 外，以上工具依赖 OpenWrt。单独配置的面板开关仍然生效。缺少权限的会话不会加载仪表盘数据。

## 安全与策略

`/admin/netdash/v2/policy` 复用 HomeLab OS 的 `PolicyV5` 和 `DevicePolicyEditor`，保留 `tab=zones|unified|device` 和 `mac` 参数。首页管理面板和侧栏的「网络管理 → 安全与策略」均可进入，仅限管理员使用 OpenWrt 数据源。

- 安全域矩阵通过 `/api/netdash/firewall` 只读调用 ubus 的 `uci.get`，需要 firewall 配置读取权限。网关行、列分别显示 output、input。同区域显示区域 forward，跨区显示无条件转发或全局 forward。点击查看匹配的规则，计数含停用项。配置不能证明流量实际放行或内核已加载。
- 策略总表合并区域转发、访问规则、端口映射与设备限制。页面打开或手动刷新时读取，两个来源独立报错。
- 设备管控复用 `/api/netdash/device-limits` 和 `homeops.upload`，只限制直连 WAN 转发，不含 Nikki 代理流量。

## 私有户型配置

户型页位于 `/admin/netdash/v2/topology?tab=floorplan`。仅 OWNER 会话可导入、读取或删除。布局和 AP 点位加密存入 `app_configs`，随数据库备份。旧版的私有 JSON 可由管理员在该页手动导入（最大 1 MiB）。请勿把原文件放入 public、Git 或镜像。旧版浏览器已有的副本不会自动导入或清除。

布局沿用 HomeLab OS 的 version 1 格式，坐标单位为毫米。尺寸未经现场测量时，房间信号和热力图仅供参考。

- `defaultApPins` 保存所有设备坐标，`controllerId` 标记无射频的 AC，计算两个频段时过滤该节点。
- `apAddresses` 按点位名映射管理 IP。地址发生变化时同步调整该映射。Mesh 表的连接数来自原厂拓扑页的 onlines 字段，包含主节点报告的连接数。
- `walls` 以分段墙体留出门洞，`doors` 表示门槛和开启示意，`links` 用 source、target、viaY 及可选 viaX 表示连接示意。后两项不参与穿墙损耗计算。
- `rooms[].referenceGrade` 仅展示参考图上的等级。拖动节点后同步到数据库，复位还原导入时的默认点位。

## Mesh 设备明细

在系统参数的网络监控中使用 `NETDASH_MESH_URL` 指定小米 AC 的局域网源地址。服务端只为管理员会话读取 `topo_graph`，缓存 10 秒，不切换 OpenWrt 主路由数据源。

使用 `NETDASH_MESH_PASSWORD` 指定 AC 独立密码，或在两者使用相同管理密码时设置 `NETDASH_MESH_USE_XIAOMI_PASSWORD` 以复用已有小米路由密码。未配置时仅显示拓扑汇总。终端明细来自登录后的 `devicelist`，按 parent 匹配 AP 的 MAC，再按终端 MAC 匹配 OpenWrt 别名和速率。拓扑总数与在线明细来自两个接口，可能不一致。

点击节点或列表行查看终端，支持按名称、IP 和 MAC 筛选。蓝色代表上行，绿色代表下行。粒子密度按匹配到的终端速率变化。选择连接视图显示网络流向，5G 和 2.4G 视图叠加覆盖估算。

带有 `controllerId` 的户型使用有线组网的 AC 和面板 AP 示意模型。安装点投影到最近的连续实墙，避开门洞和玻璃。墙两侧按点位所在侧定向，AC 网口朝下。贴墙点位用于射频估算，画面单独放大机身方便点击，机身高度和指示灯仅作示意。设备详情支持拖动模型和切换接口视角。


## 终端频段

无线总数分别来自小米 `misystem/newstatus` 的 `5g.online_sta_count` 和 `2g.online_sta_count`。仅服务端读取这两个计数，不记录或转发原始响应。RP01 的单台终端按 `misystem/devicelist` 的 `type` 推断，1 为有线，2 为 2.4 GHz，3 为 5 GHz。9 等未明确标识频段的类型保持未知。终端页按可识别的 MAC 筛选，不能用全网统计给未识别的设备分配频段。频段也不能用于推断 RSSI。

- OpenWrt 图标取自 [Simple Icons](https://cdn.simpleicons.org/openwrt)，随页面打包，不向外站请求图标。
- 终端详情通过 HomeOps 的 `rename-device` 动作保存 MAC 别名。Tailscale 使用 OpenWrt 社区版 LuCI 的状态接口，账号授权在路由器上完成。
- 拓扑图支持按设备类型、按链路频段与按成员（按人）三种聚合方式。成员与 MAC 归属映射通过 `/api/netdash/device-owners` 持久化保存在 `netdash_configs['device-owners']`，支持在拓扑图侧栏/顶栏批量管理以及在终端详情页单台切换。
