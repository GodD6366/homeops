import { isIP } from 'node:net';

import { z } from 'zod';

import {
  ADDRESS_FAMILIES,
  DHCPV6_MODES,
  FIREWALL_RULE_PROTOS,
  FIREWALL_TARGETS,
  REDIRECT_PROTOS,
  SNAPSHOT_DOMAINS,
  WAN_PROTOS,
} from '@/app/types/netdash-gateway.type';

import type {
  AddressFamily,
  Dhcpv6Mode,
  FirewallRuleProto,
  FirewallTarget,
  GatewayDhcpConfig,
  GatewayDhcpUpdateInput,
  GatewayDiffEntry,
  GatewayFirewallRule,
  GatewayFirewallRuleInput,
  GatewayLanConfig,
  GatewayLanUpdateInput,
  GatewayPortForward,
  GatewayPortForwardInput,
  GatewayStaticLease,
  GatewayStaticLeaseInput,
  GatewayWanConfig,
  GatewayWanUpdateInput,
  RedirectProto,
  SnapshotDomain,
  WanProto,
} from '@/app/types/netdash-gateway.type';

/**
 * OpenWrt 统一网关配置白名单校验器与安全护栏。
 *
 * 所有用户输入必须先经过本模块校验，禁止控制字符、命令注入字符、
 * 非白名单 UCI section / option 与高危自锁配置。
 */

const UCI_IDENTIFIER_PATTERN = /^[a-zA-Z0-9_]{1,64}$/;
const DEVICE_NAME_PATTERN = /^[a-zA-Z0-9._@-]{1,32}$/;
const HOSTNAME_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const LOCAL_DOMAIN_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/;
const SAFE_DISPLAY_NAME_PATTERN = /^[\p{L}\p{N}\s._:/()+@#&-]{1,64}$/u;
const SAFE_REASON_PATTERN = /^[^\x00-\x1f\x7f]{1,300}$/;
const MAC_PATTERN = /^(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const LEASETIME_PATTERN = /^(?:(\d{1,7})([smhd])|infinite)$/i;
const KEEPALIVE_PATTERN = /^\d{1,3}\s+\d{1,3}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

export const DEFAULT_ROLLBACK_TIMEOUT_SEC = 60;
export const MIN_ROLLBACK_TIMEOUT_SEC = 30;
export const MAX_ROLLBACK_TIMEOUT_SEC = 180;

export function hasControlChars(value: string): boolean {
  return CONTROL_CHAR_PATTERN.test(value);
}

export function isValidUciIdentifier(value: string): boolean {
  return UCI_IDENTIFIER_PATTERN.test(value);
}

export function isValidIpv4(value: string): boolean {
  const trimmed = value.trim();
  if (isIP(trimmed) !== 4) return false;
  const parts = trimmed.split('.');
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

export function ipv4ToInt(ip: string): number | null {
  if (!isValidIpv4(ip)) return null;
  const [a, b, c, d] = ip.trim().split('.').map(Number);
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

export function intToIpv4(value: number): string {
  const n = value >>> 0;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function isUnicastIpv4(value: string): boolean {
  const num = ipv4ToInt(value);
  if (num === null) return false;
  const first = (num >>> 24) & 255;
  if (first === 0 || first === 127 || first >= 224) return false;
  return true;
}

export function isPrivateIpv4(value: string): boolean {
  if (!isUnicastIpv4(value)) return false;
  const parts = value.trim().split('.').map(Number);
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** 校验合法 IPv4 子网掩码并返回前缀长度（8–30），非法返回 null。 */
export function netmaskToPrefix(mask: string): number | null {
  const num = ipv4ToInt(mask);
  if (num === null || num === 0) return null;
  const inv = (~num) >>> 0;
  // 合法掩码的按位取反加一必为 2 的幂
  if (((inv + 1) & inv) !== 0) return null;
  let prefix = 0;
  let temp = num;
  while ((temp & 0x80000000) !== 0) {
    prefix += 1;
    temp = (temp << 1) >>> 0;
  }
  return prefix >= 8 && prefix <= 30 ? prefix : null;
}

export function isHostInSubnet(ip: string, subnetIp: string, netmask: string): boolean {
  const ipNum = ipv4ToInt(ip);
  const subNum = ipv4ToInt(subnetIp);
  const maskNum = ipv4ToInt(netmask);
  if (ipNum === null || subNum === null || maskNum === null) return false;
  if (netmaskToPrefix(netmask) === null) return false;
  const network = (subNum & maskNum) >>> 0;
  const broadcast = (network | (~maskNum >>> 0)) >>> 0;
  return ((ipNum & maskNum) >>> 0) === network && ipNum > network && ipNum < broadcast;
}

export function computeDhcpPoolRange(
  lanIp: string,
  netmask: string,
  start: number,
  limit: number,
): { startIp: string; endIp: string; maxHosts: number } | null {
  const lanNum = ipv4ToInt(lanIp);
  const maskNum = ipv4ToInt(netmask);
  const prefix = netmaskToPrefix(netmask);
  if (lanNum === null || maskNum === null || prefix === null) return null;
  const network = (lanNum & maskNum) >>> 0;
  const broadcast = (network | (~maskNum >>> 0)) >>> 0;
  const maxHosts = Math.max(0, broadcast - network - 1);
  if (start < 1 || limit < 1) return null;
  const startNum = network + start;
  const endNum = startNum + limit - 1;
  if (startNum >= broadcast || endNum >= broadcast) return null;
  return {
    startIp: intToIpv4(startNum),
    endIp: intToIpv4(endNum),
    maxHosts,
  };
}

export function isValidIpv4OrCidr(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex === -1) return isValidIpv4(trimmed);
  const ip = trimmed.slice(0, slashIndex);
  const prefixText = trimmed.slice(slashIndex + 1);
  if (!isValidIpv4(ip) || !/^(?:0|[1-9]\d?)$/.test(prefixText)) return false;
  const prefix = Number(prefixText);
  return prefix >= 0 && prefix <= 32;
}

export function isValidIpAddress(value: string): boolean {
  const trimmed = value.trim();
  if (isIP(trimmed) === 4) return isValidIpv4(trimmed);
  if (isIP(trimmed) === 6) return !hasControlChars(trimmed) && trimmed.length <= 45;
  return false;
}

export function normalizeUnicastMac(value: string): string | null {
  const normalized = value.trim().replaceAll('-', ':').toUpperCase();
  if (!MAC_PATTERN.test(normalized)) return null;
  if (normalized === '00:00:00:00:00:00' || normalized === 'FF:FF:FF:FF:FF:FF') return null;
  const firstOctet = Number.parseInt(normalized.slice(0, 2), 16);
  // 拒绝组播 MAC（首字节最低位为 1）
  if ((firstOctet & 1) === 1) return null;
  return normalized;
}

export function normalizePortSpec(value: string): string | null {
  const trimmed = value.trim().replace(/\s+/g, '');
  if (!trimmed) return null;
  if (/^\d{1,5}$/.test(trimmed)) {
    const port = Number(trimmed);
    return port >= 1 && port <= 65535 ? String(port) : null;
  }
  const rangeMatch = /^(\d{1,5})[-:](\d{1,5})$/.exec(trimmed);
  if (!rangeMatch) return null;
  const start = Number(rangeMatch[1]);
  const end = Number(rangeMatch[2]);
  if (start < 1 || end > 65535 || start > end) return null;
  return start === end ? String(start) : `${start}-${end}`;
}

export function isValidLeaseTime(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  const match = LEASETIME_PATTERN.exec(trimmed);
  if (!match) return false;
  if (trimmed === 'infinite') return true;
  const amount = Number(match[1]);
  const unit = match[2];
  const seconds = unit === 's' ? amount
    : unit === 'm' ? amount * 60
      : unit === 'h' ? amount * 3600
        : amount * 86400;
  // OpenWrt dnsmasq 最低租期 120 秒，最长限制在 365 天内
  return seconds >= 120 && seconds <= 365 * 86400;
}

export function isValidDhcpOption(value: string): boolean {
  const trimmed = value.trim();
  const parts = trimmed.split(',').map((item) => item.trim());
  if (parts.length < 2 || parts.length > 5) return false;
  const code = parts[0];
  // 白名单仅放行 3（默认网关）与 6（DNS 服务器），防止注入任意 dnsmasq 选项
  if (code !== '3' && code !== '6') return false;
  const ips = parts.slice(1);
  if (code === '3' && ips.length !== 1) return false;
  return ips.every((ip) => isUnicastIpv4(ip));
}

export const rollbackTimeoutSchema = z.number()
  .int()
  .min(MIN_ROLLBACK_TIMEOUT_SEC, `回滚保护超时不能少于 ${MIN_ROLLBACK_TIMEOUT_SEC} 秒`)
  .max(MAX_ROLLBACK_TIMEOUT_SEC, `回滚保护超时不能超过 ${MAX_ROLLBACK_TIMEOUT_SEC} 秒`)
  .default(DEFAULT_ROLLBACK_TIMEOUT_SEC);

export const reasonSchema = z.string()
  .trim()
  .min(1, '请填写变更说明')
  .max(300, '变更说明不能超过 300 字')
  .refine((value) => SAFE_REASON_PATTERN.test(value), '变更说明包含非法控制字符');

export const wanUpdateSchema = z.strictObject({
  section: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, 'WAN 接口标识无效').optional(),
  proto: z.enum(WAN_PROTOS),
  device: z.string().trim().max(32).refine((v) => v === '' || DEVICE_NAME_PATTERN.test(v), '物理设备名格式无效').optional(),
  peerdns: z.boolean(),
  dns: z.array(z.string().trim().refine(isValidIpAddress, 'DNS 必须为合法 IPv4 或 IPv6 地址')).max(4, '最多配置 4 个 DNS 地址'),
  mtu: z.number().int().min(576, 'MTU 不能小于 576').max(9000, 'MTU 不能大于 9000').nullable(),
  metric: z.number().int().min(0).max(9999).nullable(),
  ipv6: z.enum(['auto', '1', '0', '']),
  disabled: z.boolean(),
  ipaddr: z.string().trim().max(32).optional(),
  netmask: z.string().trim().max(32).optional(),
  gateway: z.string().trim().max(32).optional(),
  username: z.string().trim().max(128).optional(),
  password: z.string().max(128).optional(),
  keepalive: z.string().trim().max(32).optional(),
  hostname: z.string().trim().max(63).optional(),
}).superRefine((value, ctx) => {
  if (value.proto === 'static') {
    if (!value.ipaddr || !isUnicastIpv4(value.ipaddr)) {
      ctx.addIssue({ code: 'custom', path: ['ipaddr'], message: '静态 IP 模式必须填写合法单播 IPv4 地址' });
    }
    if (!value.netmask || netmaskToPrefix(value.netmask) === null) {
      ctx.addIssue({ code: 'custom', path: ['netmask'], message: '静态 IP 模式必须填写合法子网掩码' });
    }
    if (!value.gateway || !isUnicastIpv4(value.gateway)) {
      ctx.addIssue({ code: 'custom', path: ['gateway'], message: '静态 IP 模式必须填写合法网关 IPv4' });
    } else if (value.ipaddr && value.netmask && !isHostInSubnet(value.gateway, value.ipaddr, value.netmask)) {
      ctx.addIssue({ code: 'custom', path: ['gateway'], message: '网关必须位于所配置的静态 IP 网段内' });
    }
  }
  if (value.proto === 'pppoe') {
    if (!value.username || value.username.length < 1 || hasControlChars(value.username)) {
      ctx.addIssue({ code: 'custom', path: ['username'], message: 'PPPoE 模式必须填写有效的宽带账号' });
    }
    if (value.password !== undefined && value.password !== '' && hasControlChars(value.password)) {
      ctx.addIssue({ code: 'custom', path: ['password'], message: 'PPPoE 密码不能包含控制字符' });
    }
    if (value.keepalive && !KEEPALIVE_PATTERN.test(value.keepalive)) {
      ctx.addIssue({ code: 'custom', path: ['keepalive'], message: 'Keepalive 格式需为「失败次数 间隔秒数」，例如 3 5' });
    }
  }
  if (value.proto === 'dhcp' && value.hostname && !HOSTNAME_PATTERN.test(value.hostname)) {
    ctx.addIssue({ code: 'custom', path: ['hostname'], message: 'DHCP 主机名仅支持字母、数字与连字符' });
  }
  if (!value.peerdns && value.dns.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['dns'], message: '关闭上游 DNS 后请至少填写 1 个自定义 DNS 地址' });
  }
});

export const lanUpdateSchema = z.strictObject({
  ipaddr: z.string().trim().refine(isPrivateIpv4, 'LAN IP 必须是合法私网 IPv4（10.x / 172.16-31.x / 192.168.x）'),
  netmask: z.string().trim().refine((v) => netmaskToPrefix(v) !== null, '请填写合法的子网掩码（如 255.255.255.0）'),
  gateway: z.string().trim().max(32).optional(),
  dns: z.array(z.string().trim().refine(isValidIpAddress, 'DNS 必须为合法 IPv4 或 IPv6 地址')).max(4, '最多配置 4 个 DNS 地址'),
  mtu: z.number().int().min(576).max(9000).nullable(),
  ip6assign: z.number().int().refine((v) => v === 0 || (v >= 48 && v <= 64), 'IPv6 前缀分配长度须为 0 或 48–64').nullable(),
  delegate: z.boolean(),
}).superRefine((value, ctx) => {
  if (!isHostInSubnet(value.ipaddr, value.ipaddr, value.netmask)) {
    ctx.addIssue({ code: 'custom', path: ['ipaddr'], message: 'LAN IP 不能是网段网络地址或广播地址' });
  }
  if (value.gateway && value.gateway !== '') {
    if (!isUnicastIpv4(value.gateway)) {
      ctx.addIssue({ code: 'custom', path: ['gateway'], message: 'LAN 网关必须为合法单播 IPv4 地址' });
    } else if (!isHostInSubnet(value.gateway, value.ipaddr, value.netmask)) {
      ctx.addIssue({ code: 'custom', path: ['gateway'], message: 'LAN 网关必须位于 LAN 网段内' });
    } else if (value.gateway === value.ipaddr) {
      ctx.addIssue({ code: 'custom', path: ['gateway'], message: 'LAN 网关不能与本机 LAN IP 相同' });
    }
  }
});

export const dhcpUpdateSchema = z.strictObject({
  ignore: z.boolean(),
  start: z.number().int().min(1, '起始偏移最小为 1').max(65000, '起始偏移超出范围'),
  limit: z.number().int().min(1, '分配数量最小为 1').max(65000, '分配数量超出范围'),
  leasetime: z.string().trim().refine(isValidLeaseTime, '租期格式无效（如 12h、24h、1d，最短 2m）'),
  force: z.boolean(),
  dynamicdhcp: z.boolean(),
  dhcpv6: z.enum(DHCPV6_MODES),
  ra: z.enum(DHCPV6_MODES),
  raSlaac: z.boolean(),
  dhcpOptions: z.array(z.string().trim().refine(isValidDhcpOption, '仅支持白名单 DHCP 选项 3,<网关IP> 或 6,<DNS IP>')).max(6),
  localDomain: z.string().trim().max(63).refine((v) => v === '' || LOCAL_DOMAIN_PATTERN.test(v), '本地域名后缀仅支持字母、数字、点与连字符').optional(),
});

export const staticLeaseInputSchema = z.strictObject({
  id: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, '静态租约 ID 格式无效').optional(),
  name: z.string().trim().regex(HOSTNAME_PATTERN, '主机名仅支持字母、数字与连字符（1–63 字符）'),
  mac: z.string().trim().transform((value, ctx) => {
    const normalized = normalizeUnicastMac(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'MAC 地址无效或非单播地址（需形如 AA:BB:CC:DD:EE:FF）' });
      return z.NEVER;
    }
    return normalized;
  }),
  ip: z.string().trim().refine(isPrivateIpv4, '静态租约 IP 必须为合法私网单播 IPv4'),
  leasetime: z.string().trim().max(16).refine((v) => v === '' || isValidLeaseTime(v), '租期格式无效（如 12h、24h 或留空）').optional(),
  dns: z.boolean(),
});

export const portForwardInputSchema = z.strictObject({
  id: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, '端口转发 ID 格式无效').optional(),
  name: z.string().trim().regex(SAFE_DISPLAY_NAME_PATTERN, '规则名称需为 1–64 个常规字符'),
  enabled: z.boolean(),
  src: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, '源安全域无效'),
  dest: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, '目标安全域无效'),
  proto: z.enum(REDIRECT_PROTOS),
  srcDport: z.string().trim().transform((value, ctx) => {
    const normalized = normalizePortSpec(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: '外部端口需为 1–65535 或范围如 8000-8010' });
      return z.NEVER;
    }
    return normalized;
  }),
  destIp: z.string().trim().refine(isPrivateIpv4, '目标内网 IP 必须为合法私网单播 IPv4'),
  destPort: z.string().trim().max(16).transform((value, ctx) => {
    if (!value) return '';
    const normalized = normalizePortSpec(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: '内部端口需为 1–65535、端口范围或留空' });
      return z.NEVER;
    }
    return normalized;
  }).optional(),
  reflection: z.boolean(),
  family: z.enum(ADDRESS_FAMILIES),
});

export const firewallRuleInputSchema = z.strictObject({
  id: z.string().trim().regex(UCI_IDENTIFIER_PATTERN, '防火墙规则 ID 格式无效').optional(),
  name: z.string().trim().regex(SAFE_DISPLAY_NAME_PATTERN, '规则名称需为 1–64 个常规字符'),
  enabled: z.boolean(),
  src: z.string().trim().refine((v) => v === '' || v === '*' || UCI_IDENTIFIER_PATTERN.test(v), '源安全域无效'),
  dest: z.string().trim().refine((v) => v === '' || v === '*' || UCI_IDENTIFIER_PATTERN.test(v), '目标安全域无效'),
  proto: z.enum(FIREWALL_RULE_PROTOS),
  family: z.enum(ADDRESS_FAMILIES),
  srcIp: z.string().trim().max(48).refine((v) => v === '' || isValidIpv4OrCidr(v), '源地址需为合法 IPv4 或 CIDR').optional(),
  srcPort: z.string().trim().max(16).transform((value, ctx) => {
    if (!value) return '';
    const normalized = normalizePortSpec(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: '源端口需为 1–65535、端口范围或留空' });
      return z.NEVER;
    }
    return normalized;
  }).optional(),
  destIp: z.string().trim().max(48).refine((v) => v === '' || isValidIpv4OrCidr(v), '目标地址需为合法 IPv4 或 CIDR').optional(),
  destPort: z.string().trim().max(16).transform((value, ctx) => {
    if (!value) return '';
    const normalized = normalizePortSpec(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: '目标端口需为 1–65535、端口范围或留空' });
      return z.NEVER;
    }
    return normalized;
  }).optional(),
  target: z.enum(FIREWALL_TARGETS),
});

export const snapshotDomainsSchema = z.array(z.enum(SNAPSHOT_DOMAINS)).min(1).max(SNAPSHOT_DOMAINS.length);

export function normalizeWanProto(raw: string): WanProto {
  const lower = raw.trim().toLowerCase();
  if (lower === 'pppoe' || lower === 'static' || lower === 'dhcp') return lower;
  return 'dhcp';
}

export function normalizeDhcpv6Mode(raw: string): Dhcpv6Mode {
  const lower = raw.trim().toLowerCase();
  if (lower === 'server' || lower === 'relay' || lower === 'hybrid' || lower === 'disabled') return lower;
  return 'disabled';
}

export function normalizeRedirectProto(raw: string): RedirectProto {
  const tokens = [...new Set(raw.trim().toLowerCase().split(/[\s,]+/).filter(Boolean))];
  if (tokens.length === 0 || tokens.includes('all')) return 'all';
  if (tokens.includes('tcp') && tokens.includes('udp')) return 'tcp udp';
  if (tokens.includes('udp')) return 'udp';
  return 'tcp';
}

export function normalizeFirewallProto(raw: string): FirewallRuleProto {
  const tokens = [...new Set(raw.trim().toLowerCase().split(/[\s,]+/).filter(Boolean))];
  if (tokens.length === 0 || tokens.includes('all')) return 'all';
  if (tokens.includes('icmp') || tokens.includes('icmpv6')) return 'icmp';
  if (tokens.includes('tcp') && tokens.includes('udp')) return 'tcp udp';
  if (tokens.includes('udp')) return 'udp';
  if (tokens.includes('tcp')) return 'tcp';
  return 'all';
}

export function normalizeAddressFamily(raw: string): AddressFamily {
  const lower = raw.trim().toLowerCase();
  if (lower === 'ipv4' || lower === 'ipv6') return lower;
  return 'any';
}

export function normalizeFirewallTarget(raw: string): FirewallTarget {
  const upper = raw.trim().toUpperCase();
  if (upper === 'ACCEPT' || upper === 'REJECT' || upper === 'DROP') return upper;
  return 'ACCEPT';
}

/** 评估高危防锁死警告，提醒用户并配合超时自动回滚。 */
export function assessWanWarnings(current: GatewayWanConfig, next: GatewayWanUpdateInput): string[] {
  const warnings: string[] = [];
  if (next.disabled) warnings.push('将停用 WAN 接口，外网连接会立即中断');
  if (current.proto !== next.proto) warnings.push(`WAN 拨号协议将从 ${current.proto} 切换为 ${next.proto}，外网会短暂中断`);
  if (next.proto === 'pppoe' && !current.hasPassword && !next.password) {
    warnings.push('路由器当前未检测到已存 PPPoE 密码，且本次未填写新密码，可能导致拨号失败');
  }
  return warnings;
}

export function assessLanWarnings(current: GatewayLanConfig, next: GatewayLanUpdateInput): string[] {
  const warnings: string[] = [];
  if (current.ipaddr !== next.ipaddr || current.netmask !== next.netmask) {
    warnings.push(`LAN 地址/掩码将由 ${current.ipaddr}/${current.netmask} 变更为 ${next.ipaddr}/${next.netmask}，可能立即断开管理连接；若超时未确认，路由器将自动回滚`);
  }
  return warnings;
}

export function assessFirewallRuleWarnings(rule: GatewayFirewallRuleInput): string[] {
  const warnings: string[] = [];
  if (rule.enabled && (rule.target === 'DROP' || rule.target === 'REJECT')) {
    const hitsLan = rule.src === 'lan' || rule.src === '*';
    const hitsRouter = rule.dest === '';
    if (hitsLan && hitsRouter) {
      const port = rule.destPort ?? '';
      if (!port || /(?:^|[-,])(?:22|80|443)(?:$|[-,])/.test(port)) {
        warnings.push('该规则拒绝/丢弃来自 LAN 到路由器本机的访问，可能导致无法连接 OpenWrt ubus；若触发失联，路由器将在超时后自动回滚');
      }
    }
  }
  return warnings;
}

function fmt(value: unknown): string {
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

export function diffWanConfig(before: GatewayWanConfig, after: GatewayWanUpdateInput): GatewayDiffEntry[] {
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) {
      entries.push({ domain: 'wan', target: before.section, field, before: fmt(a), after: fmt(b) });
    }
  };
  check('协议', before.proto, after.proto);
  if (after.device !== undefined) check('物理设备', before.device, after.device);
  check('使用上游 DNS', before.peerdns, after.peerdns);
  check('自定义 DNS', before.dns, after.dns);
  check('MTU', before.mtu, after.mtu);
  check('跃点数 (Metric)', before.metric, after.metric);
  check('IPv6', before.ipv6, after.ipv6);
  check('停用接口', before.disabled, after.disabled);
  if (after.proto === 'static') {
    check('静态 IP', before.ipaddr, after.ipaddr ?? '');
    check('子网掩码', before.netmask, after.netmask ?? '');
    check('默认网关', before.gateway, after.gateway ?? '');
  } else if (after.proto === 'pppoe') {
    check('宽带账号', before.username, after.username ?? '');
    if (after.password && after.password.length > 0) {
      entries.push({ domain: 'wan', target: before.section, field: 'PPPoE 密码', before: before.hasPassword ? '已配置' : '未配置', after: '已更新（脱敏）' });
    }
    check('Keepalive', before.keepalive, after.keepalive ?? '');
  } else {
    check('DHCP 主机名', before.hostname, after.hostname ?? '');
  }
  return entries;
}

export function diffLanConfig(before: GatewayLanConfig, after: GatewayLanUpdateInput): GatewayDiffEntry[] {
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) {
      entries.push({ domain: 'lan', target: before.section, field, before: fmt(a), after: fmt(b) });
    }
  };
  check('IPv4 地址', before.ipaddr, after.ipaddr);
  check('子网掩码', before.netmask, after.netmask);
  check('默认网关', before.gateway, after.gateway ?? '');
  check('DNS', before.dns, after.dns);
  check('MTU', before.mtu, after.mtu);
  check('IPv6 前缀分配', before.ip6assign, after.ip6assign);
  check('IPv6 委派', before.delegate, after.delegate);
  return entries;
}

export function diffDhcpConfig(before: GatewayDhcpConfig, after: GatewayDhcpUpdateInput): GatewayDiffEntry[] {
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) {
      entries.push({ domain: 'dhcp', target: before.section, field, before: fmt(a), after: fmt(b) });
    }
  };
  check('停用 DHCP', before.ignore, after.ignore);
  check('起始偏移', before.start, after.start);
  check('最大分配数', before.limit, after.limit);
  check('默认租期', before.leasetime, after.leasetime);
  check('强制开启', before.force, after.force);
  check('动态分配', before.dynamicdhcp, after.dynamicdhcp);
  check('DHCPv6 模式', before.dhcpv6, after.dhcpv6);
  check('路由通告 (RA)', before.ra, after.ra);
  check('SLAAC', before.raSlaac, after.raSlaac);
  check('DHCP 选项', before.dhcpOptions, after.dhcpOptions);
  if (after.localDomain !== undefined) check('局域网域名后缀', before.localDomain, after.localDomain);
  return entries;
}

export function diffLeaseItem(
  before: GatewayStaticLease | null,
  after: GatewayStaticLeaseInput | null,
): GatewayDiffEntry[] {
  const target = after?.name ?? before?.name ?? '静态租约';
  if (!before && after) {
    return [{ domain: 'leases', target, field: '新增静态租约', before: '—', after: `${after.name} (${after.mac} → ${after.ip})` }];
  }
  if (before && !after) {
    return [{ domain: 'leases', target, field: '删除静态租约', before: `${before.name} (${before.mac} → ${before.ip})`, after: '已删除' }];
  }
  if (!before || !after) return [];
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) entries.push({ domain: 'leases', target, field, before: fmt(a), after: fmt(b) });
  };
  check('主机名', before.name, after.name);
  check('MAC', before.mac, after.mac);
  check('固定 IP', before.ip, after.ip);
  check('租期', before.leasetime, after.leasetime ?? '');
  check('注册本地 DNS', before.dns, after.dns);
  return entries;
}

export function diffPortForwardItem(
  before: GatewayPortForward | null,
  after: GatewayPortForwardInput | null,
): GatewayDiffEntry[] {
  const target = after?.name ?? before?.name ?? '端口转发';
  if (!before && after) {
    return [{
      domain: 'forwards',
      target,
      field: '新增端口转发',
      before: '—',
      after: `${after.src}:${after.srcDport} (${after.proto}) → ${after.dest} ${after.destIp}:${after.destPort || after.srcDport}`,
    }];
  }
  if (before && !after) {
    return [{
      domain: 'forwards',
      target,
      field: '删除端口转发',
      before: `${before.src}:${before.srcDport} → ${before.destIp}:${before.destPort || before.srcDport}`,
      after: '已删除',
    }];
  }
  if (!before || !after) return [];
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) entries.push({ domain: 'forwards', target, field, before: fmt(a), after: fmt(b) });
  };
  check('名称', before.name, after.name);
  check('启用', before.enabled, after.enabled);
  check('源区域', before.src, after.src);
  check('目标区域', before.dest, after.dest);
  check('协议', before.proto, after.proto);
  check('外部端口', before.srcDport, after.srcDport);
  check('内部 IP', before.destIp, after.destIp);
  check('内部端口', before.destPort, after.destPort ?? '');
  check('NAT 回环', before.reflection, after.reflection);
  check('地址族', before.family, after.family);
  return entries;
}

export function diffFirewallRuleItem(
  before: GatewayFirewallRule | null,
  after: GatewayFirewallRuleInput | null,
): GatewayDiffEntry[] {
  const target = after?.name ?? before?.name ?? '防火墙规则';
  if (!before && after) {
    return [{
      domain: 'firewall',
      target,
      field: '新增防火墙规则',
      before: '—',
      after: `${after.src || '网关'} → ${after.dest || '网关'} ${after.proto} ${after.destPort || '*'} : ${after.target}`,
    }];
  }
  if (before && !after) {
    return [{
      domain: 'firewall',
      target,
      field: '删除防火墙规则',
      before: `${before.src || '网关'} → ${before.dest || '网关'} : ${before.target}`,
      after: '已删除',
    }];
  }
  if (!before || !after) return [];
  const entries: GatewayDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown) => {
    if (fmt(a) !== fmt(b)) entries.push({ domain: 'firewall', target, field, before: fmt(a), after: fmt(b) });
  };
  check('名称', before.name, after.name);
  check('启用', before.enabled, after.enabled);
  check('源区域', before.src || '网关', after.src || '网关');
  check('目标区域', before.dest || '网关', after.dest || '网关');
  check('协议', before.proto, after.proto);
  check('地址族', before.family, after.family);
  check('源地址', before.srcIp, after.srcIp ?? '');
  check('源端口', before.srcPort, after.srcPort ?? '');
  check('目标地址', before.destIp, after.destIp ?? '');
  check('目标端口', before.destPort, after.destPort ?? '');
  check('动作', before.target, after.target);
  return entries;
}

export function summarizeSnapshot(data: {
  wan: Pick<GatewayWanConfig, 'proto'>;
  lan: Pick<GatewayLanConfig, 'ipaddr'>;
  dhcp: Pick<GatewayDhcpConfig, 'ignore'>;
  leases: GatewayStaticLease[];
  forwards: GatewayPortForward[];
  firewall: GatewayFirewallRule[];
}) {
  return {
    wanProto: data.wan.proto,
    lanIp: data.lan.ipaddr,
    dhcpEnabled: !data.dhcp.ignore,
    leaseCount: data.leases.length,
    forwardCount: data.forwards.length,
    firewallRuleCount: data.firewall.length,
  };
}

export function validateZoneName(zone: string, validZones: Set<string>, allowGatewayAndWildcard: boolean): boolean {
  if (allowGatewayAndWildcard && (zone === '' || zone === '*')) return true;
  return validZones.has(zone);
}

export function isSnapshotDomain(value: string): value is SnapshotDomain {
  return (SNAPSHOT_DOMAINS as readonly string[]).includes(value);
}
