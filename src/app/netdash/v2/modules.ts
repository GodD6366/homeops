/** 原版模块复用 HomeLab OS 组件和页内选项卡，扩展页沿用同一套控件。 */
export const NETDASH_MODULES = {
  overview: '家庭概览',
  topology: '网络拓扑',
  clients: '网络终端',
  hardware: '硬件与射频',
  timeline: '时光机',
  proxy: '代理与分流',
  docker: '容器管理',
  drive: '存储管理',
  speed: '网络测速',
  settings: 'OpenWrt',
  policy: '安全与策略',
} as const;

export const NETWORK_TOOLS = {
  servers: '服务器',
  clash: 'Clash 配置',
  adguard: 'AdGuard Home',
  chinadns: 'ChinaDNS-NG',
  devices: '设备访问分析',
  trace: '链路分析',
} as const;

export type NetworkTool = keyof typeof NETWORK_TOOLS;

export function isNetworkTool(value: string): value is NetworkTool {
  return Object.hasOwn(NETWORK_TOOLS, value);
}

function networkTab(id: keyof typeof NETDASH_MODULES | NetworkTool, label: string) {
  return { id, label, href: '/admin/netdash/v2/' + id };
}

export const PROXY_TOP_TABS = [
  { id: 'overview', label: '全球流向', href: '/admin/netdash/v2/proxy' },
  { id: 'policy', label: '分流策略', href: '/admin/netdash/v2/proxy?tab=policy' },
  { id: 'flows', label: '实时连接', href: '/admin/netdash/v2/proxy?tab=flows' },
  { id: 'clash', label: NETWORK_TOOLS.clash, href: '/admin/netdash/v2/clash' },
] as const;

/** 首页、侧栏和页内导航共用分组。每组首项是默认页，保留所有原有链接。 */
export const NETWORK_GROUPS = [
  {
    id: 'dns', label: 'DNS',
    tabs: [
      networkTab('adguard', NETWORK_TOOLS.adguard),
      networkTab('chinadns', NETWORK_TOOLS.chinadns),
    ],
  },
  {
    id: 'proxy', label: NETDASH_MODULES.proxy,
    tabs: PROXY_TOP_TABS,
  },
] as const;

export function getNetworkGroup(section: string) {
  return NETWORK_GROUPS.find(group => group.id === section || group.tabs.some(tab => tab.id === section));
}
