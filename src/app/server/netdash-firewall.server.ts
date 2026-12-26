import { z } from 'zod';

import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';

const sections = z.record(z.string(), z.looseObject({ '.type': z.string() }));
type Section = z.infer<typeof sections>[string];

function field(value: unknown): string {
  if (Array.isArray(value)) return value.map(field).filter(Boolean).join(' ');
  return typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
}

function enabled(row: Section) {
  return !['0', 'false', 'off', 'no'].includes(String(row.enabled).toLowerCase());
}

const CONDITIONS = {
  family: '地址族', proto: '协议', src_ip: '源地址', src_mac: '源 MAC', src_port: '源端口',
  src_dip: '外部地址', src_dport: '外部端口', dest_ip: '目标地址', dest_port: '目标端口',
  icmp_type: 'ICMP', limit: '频率', ipset: '地址集', mark: '标记', weekdays: '星期',
  start_time: '开始', stop_time: '结束', device: '接口', direction: '方向',
};

/** 只提取展示所需的 UCI 字段，避免转发原始配置或自定义脚本。空区域表示网关本机。 */
export function parseFirewall(values: unknown) {
  const rows = Object.values(sections.parse(values));
  const defaults = rows.find(row => row['.type'] === 'defaults');
  const zones = rows.filter(row => row['.type'] === 'zone' && enabled(row) && field(row.name)).map(row => ({
    name: field(row.name),
    networks: field(row.network),
    input: field(row.input || defaults?.input).toUpperCase(),
    output: field(row.output || defaults?.output).toUpperCase(),
    forward: field(row.forward || defaults?.forward).toUpperCase(),
  }));
  const rules = rows.flatMap(row => {
    const type = row['.type'];
    if (type !== 'forwarding' && type !== 'rule' && type !== 'redirect') return [];
    const isForward = type === 'forwarding';
    const isRedirect = type === 'redirect';
    const conditions = Object.entries(CONDITIONS).flatMap(([key, label]) => {
      const value = field(row[key]);
      return value ? [label + ' ' + value] : [];
    });
    return [{
      type, name: field(row.name) || (isForward ? '区域转发' : isRedirect ? '端口映射' : '访问规则'),
      src: field(row.src) || (isForward || isRedirect ? '*' : ''),
      dest: field(row.dest) || (isForward ? '*' : ''),
      action: isForward ? 'ACCEPT' : field(row.target).toUpperCase() || (isRedirect ? 'DNAT' : ''),
      enabled: enabled(row), conditions,
    }];
  });
  return { zones, rules, forward: field(defaults?.forward).toUpperCase(), sampledAt: Date.now() };
}

export type Firewall = ReturnType<typeof parseFirewall>;

export async function getFirewall() {
  if ((await getNetDashConfig()).routerSource !== 'openwrt') throw new Error('需要 OpenWrt 数据源');
  const result = await executeOpenWrtUbus(call => call({
    object: 'uci', method: 'get', args: { config: 'firewall' },
  }));
  return parseFirewall(result.values);
}
