/**
 * Nikki / Mihomo / Clash 管控台类型定义。
 * 所有读取结果均为脱敏白名单投影，不携带控制器密钥或原始订阅 Token URL。
 */

export type ClashMode = 'rule' | 'global' | 'direct';

export type ClashLogLevel = 'silent' | 'error' | 'warning' | 'info' | 'debug';

export type ClashReloadStrategy = 'hot' | 'nikki-reload' | 'nikki-restart';

export type NikkiSubscriptionPrefer = 'remote' | 'local';

export type NikkiRuleType =
  | 'DOMAIN'
  | 'DOMAIN-SUFFIX'
  | 'DOMAIN-KEYWORD'
  | 'DOMAIN-WILDCARD'
  | 'DOMAIN-REGEX'
  | 'IP-CIDR'
  | 'IP-CIDR6'
  | 'SRC-IP-CIDR'
  | 'DST-PORT'
  | 'GEOSITE'
  | 'GEOIP'
  | 'RULE-SET'
  | 'PROCESS-NAME'
  | 'MATCH';

export interface ClashProxyHistoryPoint {
  time: string;
  delay: number;
}

export interface ClashProxyNode {
  name: string;
  type: string;
  alive: boolean | null;
  udp: boolean | null;
  xudp: boolean | null;
  tfo: boolean | null;
  delay: number | null;
  checkedAt: number | null;
  isGroup: boolean;
  hidden: boolean;
  history: ClashProxyHistoryPoint[];
}

export interface ClashProxyGroup {
  name: string;
  type: string;
  now: string;
  /** 递归解析策略组链后的最终出口节点名称（若存在）。 */
  resolvedNode: string | null;
  /** 最终出口节点延迟（毫秒）。 */
  resolvedDelay: number | null;
  /** 是否允许在控制台手动切换节点。 */
  selectable: boolean;
  /** 自动策略组（URLTest/Fallback）是否被手动固定在某一节点。 */
  fixed: string | null;
  all: string[];
  alive: boolean | null;
  delay: number | null;
  checkedAt: number | null;
  hidden: boolean;
  icon: string | null;
  testUrl: string | null;
  aliveCount: number;
  totalCount: number;
}

export interface ClashSubscriptionTrafficInfo {
  upload: number | null;
  download: number | null;
  used: number | null;
  total: number | null;
  available: number | null;
  expire: number | null;
}

export interface NikkiSubscriptionItem {
  id: string;
  name: string;
  /** 脱敏后的订阅链接（隐藏 query 与 token 路径段）。 */
  maskedUrl: string;
  maskedInfoUrl: string | null;
  hasUrl: boolean;
  userAgent: string;
  prefer: NikkiSubscriptionPrefer;
  /** Nikki UCI 原始文本或解析后的流量/到期信息。 */
  usedText: string | null;
  totalText: string | null;
  availableText: string | null;
  expireText: string | null;
  updatedText: string | null;
  traffic: ClashSubscriptionTrafficInfo;
  isActive: boolean;
}

export interface NikkiProfileFile {
  id: string;
  name: string;
  size: number | null;
  mtime: number | null;
  isActive: boolean;
}

export interface ClashProxyProviderItem {
  name: string;
  vehicleType: string;
  updatedAt: string | null;
  nodeCount: number;
  aliveCount: number;
  testUrl: string | null;
  subscriptionInfo: ClashSubscriptionTrafficInfo | null;
  proxies: Array<{
    name: string;
    type: string;
    alive: boolean | null;
    delay: number | null;
  }>;
}

export interface ClashRuleItem {
  index: number;
  type: string;
  payload: string;
  proxy: string;
  size: number | null;
  disabled: boolean;
  hitCount: number | null;
  hitAt: string | null;
  missCount: number | null;
  missAt: string | null;
}

export interface ClashRuleProviderItem {
  name: string;
  behavior: string;
  format: string;
  vehicleType: string;
  ruleCount: number;
  updatedAt: string | null;
}

export interface NikkiCustomRuleItem {
  id: string;
  enabled: boolean;
  type: string;
  matcher: string;
  node: string;
  noResolve: boolean;
  owner: string | null;
  managedByHomeOps: boolean;
}

export interface ClashRulesResponse {
  sampledAt: number;
  controllerReachable: boolean;
  total: number;
  filtered: number;
  offset: number;
  limit: number;
  items: ClashRuleItem[];
  typeCounts: Array<{ type: string; count: number }>;
  proxyCounts: Array<{ proxy: string; count: number }>;
  providers: ClashRuleProviderItem[];
  uciRulesEnabled: boolean;
  uciRules: NikkiCustomRuleItem[];
  warnings: string[];
}

export interface ClashRuntimeConfig {
  mode: ClashMode | null;
  logLevel: ClashLogLevel | null;
  allowLan: boolean | null;
  ipv6: boolean | null;
  mixedPort: number | null;
  httpPort: number | null;
  socksPort: number | null;
  redirPort: number | null;
  tproxyPort: number | null;
  findProcessMode: string | null;
  tun: {
    enable: boolean;
    stack: string | null;
    device: string | null;
  } | null;
}

export interface NikkiServiceMeta {
  enabled: boolean;
  activeProfile: string | null;
  testProfile: boolean;
  fastReload: boolean;
  scheduledRestart: boolean;
  scheduledRestartCron: string | null;
  uciMode: ClashMode | null;
  uciLogLevel: ClashLogLevel | null;
  uciRulesEnabled: boolean;
  uciRuleProvidersEnabled: boolean;
  apiPort: number | null;
  appVersion: string | null;
  coreVersion: string | null;
}

export interface ClashOverviewSnapshot {
  sampledAt: number;
  canWrite: boolean;
  controllerReachable: boolean;
  mihomoVersion: string | null;
  mihomoMeta: boolean | null;
  runtime: ClashRuntimeConfig;
  nikki: NikkiServiceMeta;
  groups: ClashProxyGroup[];
  nodes: ClashProxyNode[];
  subscriptions: NikkiSubscriptionItem[];
  profileFiles: NikkiProfileFile[];
  proxyProviders: ClashProxyProviderItem[];
  ruleProviders: ClashRuleProviderItem[];
  uciRules: NikkiCustomRuleItem[];
  rulesSummary: {
    total: number;
    providerTotal: number;
    uciRuleCount: number;
    topTypes: Array<{ type: string; count: number }>;
    topProxies: Array<{ proxy: string; count: number }>;
  };
  warnings: string[];
}

export interface ClashProxyDelayResult {
  name: string;
  url: string;
  timeoutMs: number;
  reachable: boolean;
  delay: number | null;
  testedAt: number;
  error: string | null;
}

export interface ClashGroupDelayResult {
  group: string;
  url: string;
  timeoutMs: number;
  testedCount: number;
  reachableCount: number;
  delays: Record<string, number>;
  fastest: { name: string; delay: number } | null;
  testedAt: number;
}

export interface ClashConfigValidationResult {
  checked: boolean;
  valid: boolean;
  unsupportedByAcl?: boolean;
  controllerReachable: boolean;
  activeProfile: string | null;
  activeProfileValid: boolean;
  summary: string;
  details: string[];
  checkedAt: number;
}

export interface ClashReloadResult {
  strategy: ClashReloadStrategy;
  validated: boolean;
  controllerReady: boolean;
  mode: ClashMode | null;
  groupCount: number | null;
  durationMs: number;
  message: string;
}

export interface ClashSelectProxyResult {
  group: string;
  previous: string;
  current: string;
  fixed: string | null;
  verified: boolean;
}

export interface ClashSetModeResult {
  previousMode: ClashMode | null;
  mode: ClashMode;
  verified: boolean;
  uciPersisted: boolean;
  warning: string | null;
}

export interface ClashSwitchProfileResult {
  previousProfile: string | null;
  profile: string;
  changed: boolean;
  controllerReady: boolean;
  rolledBack: boolean;
  message: string;
}
