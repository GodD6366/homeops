import { encryptSecret } from '@/app/server/security/config-encryption.server';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NETDASH_MODULES, NETWORK_TOOLS } from '@/app/netdash/v2/modules';
import { computeAiUsageSourceId } from '@/app/server/ai-usage-config.server';
import { DEFAULT_HOME_SERVICE_GROUPS } from '@/app/server/home-services.server';
import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoInfra } from '@/scripts/demo-infra';
import { createDemoData, demoHomeConfig } from '@/scripts/demo-data';

const minute = 60000;
const now = Math.floor(Date.now() / minute) * minute;
const metrics = {
  'router.cpu': 28, 'router.memory': 54, 'router.wan.up': 450000, 'router.wan.down': 3600000,
  'router.online': 32, 'router.connections': 1280, 'adguard.dns.queries': 8010,
  'adguard.dns.blocked': 870, 'adguard.dns.blockRate': 11, 'adguard.dns.successRate': 97,
};
const routes = [
  ['/admin/smart-home/floorplan', '全屋漫游'], ['/admin/smart-home', '智能家居'],
  ['/admin/ai-usage', 'AI 用量'], ['/admin/netdash/v2', '网络中心'],
  ...Object.entries({ ...NETDASH_MODULES, ...NETWORK_TOOLS }).map(([id, name]) => ['/admin/netdash/v2/' + id, name]),
  ['/admin/smart-home/floorplan?layers=network', '户型网络'], ['/agent', 'MCP 接入'],
  ['/admin/settings', '系统配置'], ['/admin/security/tokens', '安全设置'], ['/admin/features', '功能管理'],
  ['/admin/backups', '备份管理'], ['/admin/operations', '操作日志'], ['/admin', '管理中心'],
];
type Shape = ReturnType<typeof syntheticShape>;
function syntheticShape() {
  const counts = (length: number, n: number) => Array.from({ length }, () => ({ n }));
  return {
    infra: { n: 9 }, devices: { n: 116, aliases: 91 }, events: { n: 33 },
    cards: routes.map((_, i) => ({ g: 1 + Math.floor(i * 4 / routes.length), main: i < 6, visible: true })),
    series: Object.keys(metrics).map((_, i) => ({ idx: i + 1, n: 10080 })),
    probes: counts(5, 1008), accounts: counts(8, 90), models: counts(33, 90),
    keys: Array.from({ length: 24 }, () => ({ days: 90, hours: 720 })), platform: { n: 170 },
  };
}

function seedNetwork(db: DatabaseSync, shape: Shape, data: ReturnType<typeof createDemoData>) {
  const { router, mesh, owners } = data;
  const device = db.prepare('INSERT INTO netdash_devices(device_key,mac,name,ip_address,vendor,seen_ikuai,seen_surge,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const alias = db.prepare('INSERT INTO netdash_device_aliases(device_key,name,updated_at) VALUES (?,?,?)');
  const names = ['电视', '传感器', '手机', '摄像机', '音箱', '网关', '手表', '平板', '阅读灯', '笔记本'];
  const online = Math.min(32, shape.devices.n);
  for (let i = 0; i < shape.devices.n; i++) {
    const name = '演示' + names[i % names.length] + '-' + (i + 1);
    const item = router.devices[i] ?? {
      id: 'demo-' + i, name, mac: '02:00:00:' + (256 + i).toString(16).padStart(6, '0').match(/../g)!.join(':').toUpperCase(),
      uploadBytesPerSecond: 700 * i, downloadBytesPerSecond: 4400 * i, onlineSeconds: 300 * i,
    };
    const key = 'mac:' + item.mac;
    const ip = i < 6 ? '192.0.2.' + (10 * (1 + Math.floor(i / 3)) + i % 3) : '192.0.2.' + (30 + i);
    device.run(key, item.mac, item.name, ip, 'Demo', 1, i % 2, now - (90000 + i) * minute, i < online ? now : now - i * minute);
    if (i < shape.devices.aliases) alias.run(key, item.name + ' · ' + (i + 1), now);
    owners.assignments[item.mac] = owners.people[i % owners.people.length].id;
    if (i >= 6 && i < online) {
      router.devices.push(item);
      const ap = mesh.nodes[1 + i % 2];
      ap.devices!.push({ mac: item.mac, name, ip, band: i % 3 ? '5g' : '2.4g', up: item.uploadBytesPerSecond!, down: item.downloadBytesPerSecond! });
      ap.clients = ap.devices!.length;
    }
  }
  router.metrics.onlineDevices = online;
  router.history.forEach(p => { p.onlineDevices = online; });
  db.prepare('INSERT INTO netdash_configs(key,value,updated_at) VALUES (?,?,?)').run('device-owners', JSON.stringify(owners), now);
  const clients = mesh.nodes.flatMap(node => node.devices ?? []);
  const nikki = {
    enabled: true, appVersion: 'Demo', coreVersion: 'Demo', mode: 'all', bypassIps: [],
    whitelistCount: 0, effectiveCount: online, totalDevices: online, newDevicesCount: 0, updatedAt: now,
    devices: clients.map(d => ({
      key: 'mac:' + d.mac, mac: d.mac, ip: d.ip, name: d.name, vendor: 'Demo', online: true,
      inSpeed: d.down, outSpeed: d.up, managed: true, effectiveManaged: true, bypassed: false,
      isNew: false, firstSeenAt: now - 90000 * minute, lastSeenAt: now, leaseExpiresIn: 3600,
    })),
  };
  const queries = Array.from({ length: 24 }, (_, i) => 320 + Math.round(110 * Math.sin(i / 3)));
  const adguard = {
    status: { version: 'Demo', running: true, protectionEnabled: true, dnsPort: 53, dnsAddresses: ['192.0.2.1'] },
    queryQuality: null, dnsConfig: null, filtering: null,
    stats: {
      numDnsQueries: 8010, numBlockedFiltering: 881, blockRate: 11, avgProcessingMs: 6,
      topQueriedDomains: [{ name: 'media.example.org', count: 284 }],
      topBlockedDomains: [{ name: 'ads.example.org', count: 121 }],
      topClients: clients.slice(0,5).map((d,i) => ({ name: d.ip, count: 201 - i * 20 })), topUpstreams: [],
      history: { timeUnit: 'hours', queries, blocked: queries.map(n => Math.round(n * .11)), blockRate: queries.map(() => 11) },
    },
  };
  const chinadns = { running: true, pid: 100, version: 'Demo', listen: '192.0.2.1', defaultTag: 'chn',
    chinaDns: ['192.0.2.2'], trustDns: ['192.0.2.3'], gfwlistFile: '', gfwlistCount: 120, timeoutSec: 3, cache: 4096, cacheStale: 0 };
  return { router, mesh, adguard, chinadns, nikki };
}

function seedHistory(db: DatabaseSync, shape: Shape) {
  const sample = db.prepare('INSERT INTO netdash_metric_samples(series,sample_at,value) VALUES (?,?,?)');
  shape.series.forEach(({ n, idx }, i) => {
    const [name, average] = Object.entries(metrics)[idx - 1] ?? ['demo.metric.' + i, 100];
    for (let j = 0; j < n; j++) {
      const factor = name.endsWith('successRate') ? .02 : .36;
      sample.run(name, now - j * minute, Math.round(average * (1 + factor * Math.sin(j / 50 + i) * Math.cos(j / 7))));
    }
  });
  const probe = db.prepare('INSERT INTO netdash_service_probes(service_id,timestamp,ok,status,dns_ms,https_ms,total_ms) VALUES (?,?,?,?,?,?,?)');
  shape.probes.forEach(({ n }, i) => {
    for (let j = 0; j < n; j++) {
      const ok = (j + i + 1) % 47 !== 0;
      const latency = 24 + (j * 41 + i) % 80;
      probe.run(['google', 'openai', 'youtube', 'bilibili', 'taobao'][i] ?? 'demo-' + i, now - j * minute * 10, Number(ok), ok ? 200 : 503, 8, latency, latency + 8);
    }
  });
  const event = db.prepare('INSERT INTO netdash_anomaly_events(rule_id,service,severity,title,evidence,started_at,last_seen_at,ended_at) VALUES (?,?,?,?,?,?,?,?)');
  for (let i = 0; i < shape.events.n; i++) {
    const t = now - (10 + i * 90) * minute;
    event.run('router-load', 'router', 'warning', '演示网关负载较高', 'CPU 使用率超过 85%', t, t + minute, i ? t + minute : null);
  }
}

function seedUsage(db: DatabaseSync, shape: Shape) {
  const baseUrl = 'https://demo.invalid/api/v1';
  const source = computeAiUsageSourceId(baseUrl);
  const daily = db.prepare('INSERT INTO ai_usage_daily_stats(source_id,key_id,day,requests,tokens,cost,updated_at) VALUES (?,?,?,?,?,?,?)');
  const hourly = db.prepare('INSERT INTO ai_usage_hourly_stats(source_id,key_id,bucket,requests,tokens,cost,updated_at) VALUES (?,?,?,?,?,?,?)');
  const account = db.prepare('INSERT INTO ai_usage_account_daily_stats(source_id,account_id,day,requests,tokens,cost,updated_at,actual_cost,user_cost) VALUES (?,?,?,?,?,?,?,?,?)');
  const model = db.prepare('INSERT INTO ai_usage_model_daily_stats(source_id,model,day,requests,total_tokens,cost,updated_at,actual_cost,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const platform = db.prepare('INSERT INTO ai_usage_platform_daily_stats(source_id,day,requests,tokens,cost,updated_at) VALUES (?,?,?,?,?,?)');
  function rows(count: number, index: number, hour = false) {
    return Array.from({ length: count }, (_, j) => {
      const date = new Date(now + (8 - (j + 1) * (hour ? 1 : 24)) * 3600000).toISOString();
      const period = hour ? date.slice(0, 13).replace('T', ' ') + ':00' : date.slice(0, 10);
      const calls = Math.round((hour ? 10 : 180) * (1 + .6 * Math.sin(j * 3.1 + index * 2)));
      return [period, calls, calls * 1500, calls * .012, now] as const;
    });
  }
  shape.keys.forEach(({ days, hours }, i) => {
    for (const row of rows(days, i)) daily.run(source, i + 1, ...row);
    for (const row of rows(hours, i, true)) hourly.run(source, i + 1, ...row);
  });
  const accounts = shape.accounts.map(({ n }, i) => {
    for (const row of rows(n, i)) account.run(source, i + 1, ...row, row[3], row[3]);
    return { id: i + 1, groupName: '演示分组 ' + (i + 1) };
  });
  shape.models.forEach(({ n }, i) => {
    for (const row of rows(n, i)) model.run(source, 'demo-model-' + i, ...row, row[3], row[1] * 1000, row[1] * 500, 0, 0);
  });
  for (const row of rows(shape.platform.n, 1)) platform.run(source, ...row);
  return { baseUrl, accounts };
}

async function seed() {
  if (!isDemoHome()) throw new Error('拒绝写入非演示库');
  const db = new DatabaseSync(resolve('.data/demo/demo.db'));
  try {
    const shape = syntheticShape();
    db.exec('BEGIN IMMEDIATE');
    if (db.prepare('SELECT 1 FROM app_configs LIMIT 1').get()) throw new Error('演示库已初始化');
    const groups = DEFAULT_HOME_SERVICE_GROUPS;
    const data = createDemoData(now);
    const { plan, snapshot } = data.house;
    const widgets = new Map([
      ['全屋漫游', ['probe', '区域', String(plan.zones.length), '门', String(plan.doors.filter(d => d.swing).length)]],
      ['智能家居', ['probe', '实体', String(snapshot.entities.length), '维护', String(snapshot.tasks.length)]],
      ['AI 用量', ['newapi', '账号', String(shape.accounts.length), 'Key', String(shape.keys.length)]],
      ['网络终端', ['surge', '终端', String(shape.devices.n), '别名', String(shape.devices.aliases)]],
      ['网络测速', ['myspeed', '下载', '651 Mbps', '上传', '94 Mbps']],
      ['服务器', ['proxmox', '主机', String(shape.infra.n || 2), '在线率', '100%']],
      ['存储管理', ['openlist', '容量', '500 GiB', '已用', '42%']],
      ['AdGuard Home', ['adguard', '查询', '8,010', '拦截', '11%']],
    ]);
    const infra = demoInfra(shape.infra.n || 2, now);
    const cards = shape.cards.map(({ g, main, visible }, i) => {
      const [href, name] = routes[i % routes.length];
      return {
        id: 'demo-' + i, name, href, description: '本地演示 · ' + name, group: groups[g - 1]?.id ?? 'core',
        host: infra.nodes[i % infra.nodes.length].name, enabled: visible, accent: ['cyan', 'green', 'amber', 'pink', 'violet'][i % 5],
        tier: main ? 'primary' : 'secondary', iconUrl: '', iconTreatment: 'normal', widgetId: widgets.get(name)?.[0] ?? null,
      };
    });
    const config = {
      ...demoHomeConfig(data),
      'netdash-private-floorplan': encryptSecret(JSON.stringify(data.floorplan)),
      'demo-network': seedNetwork(db, shape, data),
      'demo-infra': infra,
      'demo-widgets': cards.flatMap(card => {
        const widget = widgets.get(card.name);
        if (!widget) return [];
        const [id, a, x, b, y] = widget;
        return [{ id, cardId: card.id, ok: true, error: null, stats: [{ label: a, value: x }, { label: b, value: y }] }];
      }),
      'home-services': { version: 4, cards, groups },
      'feature-flags': { netdash: true, smartHome: true, aiConfig: true, aiUsage: true, apiDocs: true, backup: true },
      'ai-usage-config': seedUsage(db, shape),
    };
    seedHistory(db, shape);
    const insert = db.prepare('INSERT INTO app_configs(key,value,updated_at) VALUES (?,?,?)');
    for (const [key, value] of Object.entries(config)) insert.run(key, JSON.stringify(value), now);
    db.exec('COMMIT');
    console.info('演示库已生成', { devices: shape.devices, cards: cards.length, metrics: shape.series.reduce((s, x) => s + x.n, 0) });
  } finally {
    db.close();
  }
}
seed().catch(error => {
  console.error('初始化未完成', error.code, error.meta?.code, error.name);
  process.exitCode = 1;
});
