import assert from 'node:assert/strict';
import test from 'node:test';

import { buildNikkiDevices, parseNikkiAccessControlState } from '@/app/server/netdash-nikki.server';
import type { NetDashDeviceRow } from '@/app/server/repositories/netdash.repository';

function sampleUciValues(overrides?: {
  whitelistEnabled?: string;
  fallbackDns?: string;
  fallbackProxy?: string;
}) {
  return {
    cfg1ba831: {
      '.name': 'cfg1ba831',
      '.type': 'lan_access_control',
      '.index': 26,
      enabled: '1',
      ip: ['10.23.42.4', '10.23.42.9', '10.23.42.11'],
      dns: '0',
      proxy: '0',
    },
    cfg1ca831: {
      '.name': 'cfg1ca831',
      '.type': 'lan_access_control',
      '.index': 27,
      enabled: overrides?.whitelistEnabled ?? '1',
      mac: ['02:00:00:00:00:0a', '02:00:00:00:00:0b'],
      dns: '1',
      proxy: '1',
    },
    cfg1da831: {
      '.name': 'cfg1da831',
      '.type': 'lan_access_control',
      '.index': 28,
      enabled: '1',
      ip: ['10.23.42.0/24'],
      dns: overrides?.fallbackDns ?? '0',
      proxy: overrides?.fallbackProxy ?? '0',
    },
  };
}

test('解析 Nikki 访问控制：正确识别白名单、全部接管与全部不接管三种模式', () => {
  const whitelist = parseNikkiAccessControlState(sampleUciValues());
  assert.equal(whitelist.mode, 'whitelist');
  assert.deepEqual(whitelist.bypassIps, ['10.23.42.4', '10.23.42.9', '10.23.42.11']);
  assert.deepEqual(whitelist.whitelistMacs, ['02:00:00:00:00:0a', '02:00:00:00:00:0b']);
  assert.equal(whitelist.whitelistSection?.name, 'cfg1ca831');
  assert.equal(whitelist.fallbackSection?.name, 'cfg1da831');

  const allMode = parseNikkiAccessControlState(sampleUciValues({ fallbackDns: '1', fallbackProxy: '1' }));
  assert.equal(allMode.mode, 'all');

  const noneMode = parseNikkiAccessControlState(sampleUciValues({ whitelistEnabled: '0' }));
  assert.equal(noneMode.mode, 'none');
  assert.equal(noneMode.whitelistMacs.length, 2);
});

test('构建 Nikki 设备列表：准确标注新设备、绕过 IP 与全局模式实际接管态', () => {
  const now = 1_700_000_000_000;
  const oldTime = BigInt(now - 10 * 24 * 3600 * 1000);
  const recentTime = BigInt(now - 2 * 3600 * 1000);
  const access = parseNikkiAccessControlState(sampleUciValues());

  const dbRows: NetDashDeviceRow[] = [
    {
      deviceKey: 'mac:02:00:00:00:00:0A',
      mac: '02:00:00:00:00:0A',
      name: 'Demo-Desktop',
      ipAddress: '10.23.42.11',
      vendor: 'Apple',
      seenIkuai: false,
      seenSurge: true,
      managed: true,
      actuallyManaged: false,
      firstSeenAt: oldTime,
      lastSeenAt: BigInt(now),
    },
    {
      deviceKey: 'mac:11:22:33:44:55:66',
      mac: '11:22:33:44:55:66',
      name: 'Guest-Phone',
      ipAddress: '10.23.42.15',
      vendor: '',
      seenIkuai: false,
      seenSurge: false,
      managed: false,
      actuallyManaged: false,
      firstSeenAt: recentTime,
      lastSeenAt: BigInt(now),
    },
    {
      deviceKey: 'mac:AA:BB:CC:DD:EE:FF',
      mac: 'AA:BB:CC:DD:EE:FF',
      name: 'Old-Speaker',
      ipAddress: '10.23.42.14',
      vendor: 'Xiaomi',
      seenIkuai: false,
      seenSurge: false,
      managed: false,
      actuallyManaged: false,
      firstSeenAt: oldTime,
      lastSeenAt: BigInt(now),
    },
  ];

  const devices = buildNikkiDevices({
    now,
    access,
    leases: [
      { mac: '02:00:00:00:00:0A', ip: '10.23.42.11', hostname: 'Demo-Desktop', expires: 3600 },
      { mac: '11:22:33:44:55:66', ip: '10.23.42.15', hostname: 'Guest-Phone', expires: 3500 },
      { mac: 'AA:BB:CC:DD:EE:FF', ip: '10.23.42.14', hostname: 'Old-Speaker', expires: 3400 },
    ],
    traffic: [
      { mac: '02:00:00:00:00:0B', name: 'MacBook', inSpeed: 1024, outSpeed: 512, online: true },
    ],
    dbRows,
    aliases: new Map([['mac:02:00:00:00:00:0B', '示例笔记本']]),
  });

  // 未接管的近期新设备排在首位
  assert.equal(devices[0]?.mac, '11:22:33:44:55:66');
  assert.equal(devices[0]?.isNew, true);
  assert.equal(devices[0]?.effectiveManaged, false);

  const macMini = devices.find((d) => d.mac === '02:00:00:00:00:0A');
  assert.equal(macMini?.bypassed, true);
  assert.equal(macMini?.effectiveManaged, false);

  const macBook = devices.find((d) => d.mac === '02:00:00:00:00:0B');
  assert.equal(macBook?.name, '示例笔记本');
  assert.equal(macBook?.managed, true);
  assert.equal(macBook?.effectiveManaged, true);
  assert.equal(macBook?.isNew, false);

  const speaker = devices.find((d) => d.mac === 'AA:BB:CC:DD:EE:FF');
  assert.equal(speaker?.isNew, false);
});
