/**
 * OpenWrt 统一网关配置共享类型（前后端与能力注册表共用）。
 *
 * 所有配置模型均按白名单字段建模，不包含 PPPoE 密码明文或原始脚本/命令字段。
 */

export const GATEWAY_TABS = [
  'wan',
  'lan',
  'dhcp',
  'leases',
  'forwards',
  'firewall',
  'snapshots',
  'system',
] as const;

export type GatewayTab = (typeof GATEWAY_TABS)[number];

export const WAN_PROTOS = ['dhcp', 'pppoe', 'static'] as const;
export type WanProto = (typeof WAN_PROTOS)[number];

export const DHCPV6_MODES = ['server', 'relay', 'hybrid', 'disabled'] as const;
export type Dhcpv6Mode = (typeof DHCPV6_MODES)[number];

export const REDIRECT_PROTOS = ['tcp', 'udp', 'tcp udp', 'all'] as const;
export type RedirectProto = (typeof REDIRECT_PROTOS)[number];

export const FIREWALL_RULE_PROTOS = ['tcp', 'udp', 'tcp udp', 'icmp', 'all'] as const;
export type FirewallRuleProto = (typeof FIREWALL_RULE_PROTOS)[number];

export const FIREWALL_TARGETS = ['ACCEPT', 'REJECT', 'DROP'] as const;
export type FirewallTarget = (typeof FIREWALL_TARGETS)[number];

export const ADDRESS_FAMILIES = ['any', 'ipv4', 'ipv6'] as const;
export type AddressFamily = (typeof ADDRESS_FAMILIES)[number];

export const SNAPSHOT_DOMAINS = ['wan', 'lan', 'dhcp', 'leases', 'forwards', 'firewall'] as const;
export type SnapshotDomain = (typeof SNAPSHOT_DOMAINS)[number];

export interface InterfaceRuntimeAddress {
  address: string;
  mask: number;
}

export interface InterfaceRuntimeStatus {
  interface: string;
  up: boolean;
  pending: boolean;
  available: boolean;
  proto: string;
  device: string;
  l3Device: string;
  uptime: number | null;
  ipv4Addresses: InterfaceRuntimeAddress[];
  ipv6Addresses: InterfaceRuntimeAddress[];
  gateway: string;
  dnsServers: string[];
  errors: string[];
}

export interface GatewayWanConfig {
  section: string;
  proto: WanProto;
  rawProto: string;
  device: string;
  peerdns: boolean;
  dns: string[];
  mtu: number | null;
  metric: number | null;
  ipv6: 'auto' | '1' | '0' | '';
  disabled: boolean;
  /** static 协议字段 */
  ipaddr: string;
  netmask: string;
  gateway: string;
  /** pppoe 协议字段（绝不回传密码明文） */
  username: string;
  hasPassword: boolean;
  keepalive: string;
  /** dhcp 协议字段 */
  hostname: string;
  runtime: InterfaceRuntimeStatus | null;
}

export interface GatewayWanUpdateInput {
  section?: string;
  proto: WanProto;
  device?: string;
  peerdns: boolean;
  dns: string[];
  mtu: number | null;
  metric: number | null;
  ipv6: 'auto' | '1' | '0' | '';
  disabled: boolean;
  ipaddr?: string;
  netmask?: string;
  gateway?: string;
  username?: string;
  /** 留空或不传时保留路由器原密码，不覆盖。 */
  password?: string;
  keepalive?: string;
  hostname?: string;
}

export interface GatewayLanConfig {
  section: string;
  proto: string;
  device: string;
  ipaddr: string;
  netmask: string;
  gateway: string;
  dns: string[];
  mtu: number | null;
  ip6assign: number | null;
  delegate: boolean;
  runtime: InterfaceRuntimeStatus | null;
}

export interface GatewayLanUpdateInput {
  ipaddr: string;
  netmask: string;
  gateway?: string;
  dns: string[];
  mtu: number | null;
  ip6assign: number | null;
  delegate: boolean;
}

export interface GatewayDhcpConfig {
  section: string;
  interface: string;
  ignore: boolean;
  start: number;
  limit: number;
  leasetime: string;
  force: boolean;
  dynamicdhcp: boolean;
  dhcpv6: Dhcpv6Mode;
  ra: Dhcpv6Mode;
  raSlaac: boolean;
  dhcpOptions: string[];
  /** 仅展示/修改局域网后缀与基础 dnsmasq 信息 */
  dnsmasqSection: string;
  localDomain: string;
  rebindProtection: boolean;
  /** 根据 LAN IP/掩码与 start/limit 计算的动态地址池范围（无法计算时为空） */
  poolRange: { startIp: string; endIp: string; maxHosts: number } | null;
}

export interface GatewayDhcpUpdateInput {
  ignore: boolean;
  start: number;
  limit: number;
  leasetime: string;
  force: boolean;
  dynamicdhcp: boolean;
  dhcpv6: Dhcpv6Mode;
  ra: Dhcpv6Mode;
  raSlaac: boolean;
  dhcpOptions: string[];
  localDomain?: string;
}

export interface GatewayStaticLease {
  id: string;
  name: string;
  mac: string;
  macs: string[];
  ip: string;
  leasetime: string;
  dns: boolean;
  tag: string;
}

export interface GatewayStaticLeaseInput {
  id?: string;
  name: string;
  mac: string;
  ip: string;
  leasetime?: string;
  dns: boolean;
}

export interface GatewayDynamicLease {
  hostname: string;
  mac: string;
  ip: string;
  expiresInSec: number | null;
}

export interface GatewayPortForward {
  id: string;
  name: string;
  enabled: boolean;
  src: string;
  dest: string;
  proto: RedirectProto;
  srcDport: string;
  destIp: string;
  destPort: string;
  target: string;
  reflection: boolean;
  family: AddressFamily;
  hasAdvancedFields: boolean;
}

export interface GatewayPortForwardInput {
  id?: string;
  name: string;
  enabled: boolean;
  src: string;
  dest: string;
  proto: RedirectProto;
  srcDport: string;
  destIp: string;
  destPort?: string;
  reflection: boolean;
  family: AddressFamily;
}

export interface GatewayFirewallRule {
  id: string;
  name: string;
  enabled: boolean;
  src: string;
  dest: string;
  proto: FirewallRuleProto;
  family: AddressFamily;
  srcIp: string;
  srcPort: string;
  destIp: string;
  destPort: string;
  target: FirewallTarget;
  hasAdvancedFields: boolean;
  rawTarget: string;
}

export interface GatewayFirewallRuleInput {
  id?: string;
  name: string;
  enabled: boolean;
  src: string;
  dest: string;
  proto: FirewallRuleProto;
  family: AddressFamily;
  srcIp?: string;
  srcPort?: string;
  destIp?: string;
  destPort?: string;
  target: FirewallTarget;
}

export interface GatewayFirewallZone {
  id: string;
  name: string;
  networks: string[];
  input: string;
  output: string;
  forward: string;
  masq: boolean;
}

export interface GatewaySystemSummary {
  hostname: string;
  model: string;
  release: string;
  uptimeSeconds: number | null;
  loadAverage: number[];
  memoryTotalBytes: number | null;
  memoryAvailableBytes: number | null;
}

export interface GatewayDiffEntry {
  domain: SnapshotDomain;
  target: string;
  field: string;
  before: string;
  after: string;
}

export interface GatewaySnapshotData {
  wan: Omit<GatewayWanConfig, 'runtime'>;
  lan: Omit<GatewayLanConfig, 'runtime'>;
  dhcp: Omit<GatewayDhcpConfig, 'poolRange'>;
  leases: GatewayStaticLease[];
  forwards: GatewayPortForward[];
  firewall: GatewayFirewallRule[];
}

export interface GatewaySnapshotRecord {
  id: string;
  createdAt: number;
  kind: 'manual' | 'pre-change';
  actor: string;
  label: string;
  reason: string;
  domains: SnapshotDomain[];
  summary: {
    wanProto: string;
    lanIp: string;
    dhcpEnabled: boolean;
    leaseCount: number;
    forwardCount: number;
    firewallRuleCount: number;
  };
  data: GatewaySnapshotData;
}

export type GatewaySnapshotSummary = Omit<GatewaySnapshotRecord, 'data'>;

export interface GatewayPendingTransaction {
  txId: string;
  domain: SnapshotDomain | 'restore';
  summary: string;
  actor: string;
  reason: string;
  appliedAt: number;
  timeoutSec: number;
  expiresAt: number;
  snapshotId: string;
  operationId: string | null;
  highRisk: boolean;
  warnings: string[];
  diff: GatewayDiffEntry[];
}

export interface GatewayPendingChangesInfo {
  network: number;
  dhcp: number;
  firewall: number;
  hasExternalPending: boolean;
}

export interface GatewayProbeResult {
  reachable: boolean;
  checkedAt: number;
  latencyMs: number | null;
  error: string | null;
  pendingTransaction: GatewayPendingTransaction | null;
  remainingSec: number;
  autoRolledBack: boolean;
}

export interface GatewayOverviewResponse {
  routerSource: string;
  supported: boolean;
  sampledAt: number;
  system: GatewaySystemSummary | null;
  wanInterfaces: string[];
  wan: GatewayWanConfig | null;
  lan: GatewayLanConfig | null;
  dhcp: GatewayDhcpConfig | null;
  leases: GatewayStaticLease[];
  dynamicLeases: GatewayDynamicLease[];
  zones: GatewayFirewallZone[];
  forwards: GatewayPortForward[];
  firewallRules: GatewayFirewallRule[];
  pendingChanges: GatewayPendingChangesInfo;
  pendingTransaction: GatewayPendingTransaction | null;
  snapshots: GatewaySnapshotSummary[];
  recentOperations: Array<{
    id: string;
    operation: string;
    actor: string;
    status: string;
    createdAt: number;
    completedAt: number | null;
    reason: string;
    outcome: string | null;
    error: string | null;
  }>;
  warnings: string[];
}

export interface GatewayMutationResult {
  action: string;
  message: string;
  applied: boolean;
  requiresConfirm: boolean;
  transaction: GatewayPendingTransaction | null;
  snapshot: GatewaySnapshotSummary | null;
  diff: GatewayDiffEntry[];
  warnings: string[];
  overview?: GatewayOverviewResponse;
}
