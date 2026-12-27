import fixture from './fixture.js';

// Keep relative ages intact even when the published snapshot is several days old.
const delta = Date.now() - fixture.generatedAt;
function shiftTimes(data) {
  if (!data || typeof data !== 'object') return;
  for (const [key, value] of Object.entries(data)) {
    if (
      typeof value === 'number' &&
      /(?:At|^t|time|timestamp|updated|rangeEnd|rangeStart)$/.test(key) &&
      value > 1e12 &&
      value < 3e12
    )
      data[key] += delta;
    else shiftTimes(value);
  }
}
shiftTimes(fixture.api);
const offset = Date.now() - fixture.router.updatedAt;
for (const readings of Object.values(fixture.house.snapshot.history))
  for (const row of readings) row.time += offset;
for (const entity of fixture.house.snapshot.entities) entity.updated += offset;

const { api } = fixture;
const audit = [];
const disabled = new Set();
function log(reason) {
  audit.unshift({
    id: audit.length + 1,
    createdAt: Date.now(),
    operation: 'configuration-change',
    source: 'manual',
    actor: '演示用户',
    reason,
    status: 'succeeded',
  });
}
export const demo = {
  fixture,
  audit,
  disabled,
  log,
  settings: { tokens: api['/api/v1/admin/security/tokens'].data.tokens },
};
window.demo = demo;
log('加载演示家庭');
const ok = (data) => Response.json({ success: true, code: 0, data });
const net = api['/api/netdash?mesh=1'].data;
const infra = '/api/netdash/infra/';
const speeds = api['/api/netdash/speedtest'].data;
const services = api['/api/v1/admin/home/services'].data;
const features = api['/api/v1/admin/features'].data.features;
const settings = api['/api/settings'].data;
const backups = api['/api/v1/admin/backups'].data.backups;
const template = structuredClone(api[infra + 'servers'].data.hosts[1]);

function sampleSpeed(mode, createdAt) {
  const record = {
    id: 'demo-' + createdAt,
    mode,
    createdAt,
    trigger: 'manual',
    source: 'demo',
    server: '模拟节点',
    ok: true,
    downMbps: 651,
    upMbps: 94,
    latencyMs: 12,
    jitterMs: 2,
  };
  speeds.history.unshift(record);
  speeds.latestByMode[mode] = record;
  speeds.latestWan = speeds.latestByMode.wan;
  return record;
}
for (let i = 6; i > 0; i--) sampleSpeed('wan', Date.now() - i * 3600000);

function updateFeature(key, enabled, anonymousRead) {
  const feature = features.find((item) => item.key === key);
  if (!feature) return;
  feature.enabled = enabled;
  if (anonymousRead !== undefined) feature.anonymousRead = anonymousRead;
  const setting = settings.features.find((item) => item.key === key);
  if (setting) setting.value = enabled;
  if (enabled) disabled.delete(key);
  else disabled.add(key);
  api['/api/home/navigation'].data.modules = features.filter((f) => f.enabled && f.available).map((f) => f.key);
  log('调整模块 · ' + feature.label);
  window.dispatchEvent(new Event('homeops:modules-changed'));
}

// Only copy public display fields. Never keep keys, passwords or connection tokens.
function editHost(url, method, body) {
  const now = Date.now();
  const fingerprint = 'DEMO · 模拟指纹';
  if (body.mode === 'prepare-enrollment')
    return ok({ id: 'demo', command: '# 静态演示，无需执行命令', fingerprint, expiresAt: now + 600000 });
  if (body.mode === 'scan-key')
    return ok({
      host: body.host,
      port: body.port,
      primaryFingerprint: fingerprint,
      keys: [{ keyType: 'demo', fingerprint }],
      combinedKnownHosts: 'demo',
      scannedAt: now,
    });
  if (body.mode === 'test-connection')
    return ok({ ok: true, latencyMs: 4, message: '模拟连接成功', testedAt: now });
  const draft = body.draft ?? body;
  const id = draft.id ?? url.searchParams.get('id') ?? crypto.randomUUID();
  const config = api[infra + 'hosts'].data;
  const previous = config.hosts.find((host) => host.id === id);
  const host = { ...previous, id, updatedAt: now, createdAt: previous?.createdAt ?? now };
  for (const key of [
    'name',
    'description',
    'role',
    'transport',
    'enabled',
    'capabilities',
    'serviceHostTag',
    'sshHost',
    'sshPort',
    'sshUser',
    'sshAuthType',
  ])
    if (key in draft) host[key] = draft[key];
  config.hosts = config.hosts.filter((item) => item.id !== id);
  if (method !== 'DELETE') config.hosts.push(host);
  for (const type of ['servers', 'docker', 'drive']) {
    const data = api[infra + type].data;
    const row = data.hosts.find((item) => item.hostId === id);
    data.hosts = data.hosts.filter((item) => item.hostId !== id);
    if (method !== 'DELETE' && host.enabled !== false && (row || type === 'servers')) {
      data.hosts.push({
        ...(row ?? template),
        hostId: id,
        hostName: host.name,
        role: host.role,
        transport: host.transport,
        serviceHostTag: host.serviceHostTag,
        sampledAt: now,
      });
    }
    data.configuredCount = config.hosts.length;
    data.enabledCount = data.onlineCount = data.hosts.length;
  }
  log('更新模拟主机');
  return ok({ host, deletedId: id, message: '演示主机清单已更新' });
}

function containerRequest(params, body) {
  const hostId = body.hostId ?? params.get('hostId');
  const id = body.containerId ?? params.get('containerId');
  const item = fixture.containers[hostId + '/' + id];
  if (!item) return;
  if (params.has('detail')) return ok(params.get('detail') === 'logs' ? item.logs : item.detail);
  const host = api[infra + 'docker'].data.hosts.find((h) => h.hostId === hostId);
  const container = host?.containers.find((c) => c.id === id);
  if (!container || !['start', 'stop', 'restart'].includes(body.action)) return;
  const stop = body.action === 'stop';
  Object.assign(container, {
    state: stop ? 'exited' : 'running',
    status: stop ? 'Exited' : 'Up',
    health: stop ? 'none' : 'healthy',
  });
  Object.assign(item.detail, container);
  if (host.engine) {
    host.engine.running = host.containers.filter((c) => c.state === 'running').length;
    host.engine.stopped = host.containers.length - host.engine.running;
  }
  log('操作模拟容器');
  return ok({
    hostId,
    containerId: id,
    action: body.action,
    ok: true,
    message: '演示容器已更新',
    completedAt: Date.now(),
  });
}

export function request(url, method, body) {
  const path = url.pathname;
  const params = url.searchParams;
  const now = Date.now();
  if (path === '/api/home/status')
    return ok({
      updatedAt: now,
      statuses: fixture.services.map(({ id }, i) => ({ id, ok: true, checkedAt: now, latencyMs: 4 + i })),
    });
  if (path === infra + 'docker' && (params.has('detail') || method === 'POST')) {
    const response = containerRequest(params, body);
    if (response) return response;
  }
  if (method === 'GET') {
    const key = path + url.search;
    if (path === '/api/netdash') net.xiaomi.data.updatedAt = now;
    if (path.startsWith(infra) && api[path]?.data.sampledAt) api[path].data.sampledAt = now;
    if (path === '/api/netdash/dns/adguard' && params.get('view') === 'querylog') {
      const page = api[path + '?view=querylog'].data;
      const query = params.get('search')?.toLowerCase();
      return ok({
        ...page,
        items: query ? page.items.filter((row) => JSON.stringify(row).toLowerCase().includes(query)) : page.items,
      });
    }
    const payload = api[key] ?? api[path] ?? api[Object.keys(api).find((key) => key.startsWith(path + '?'))];
    if (payload) return Response.json(payload);
  } else if (path === infra + 'hosts' || path === infra + 'hosts/probe') {
    return editHost(url, method, body);
  } else if (path.startsWith('/api/v1/admin/features/')) {
    updateFeature(path.split('/').pop(), body.enabled, body.anonymousRead);
    return ok({ taskAction: 'noop' });
  } else if (path === '/api/settings') {
    if (body.feature) {
      const feature = settings.features.find((f) => f.key === body.feature.key);
      if (feature) updateFeature(feature.key, body.feature.reset ? feature.defaultValue : body.feature.value);
    } else {
      const setting = settings.settings.find((s) => s.key === body.key);
      if (setting) {
        setting.value = body.reset
          ? (setting.defaultValue ?? '')
          : setting.type === 'password'
            ? '********'
            : body.value;
        setting.overridden = !body.reset;
      }
    }
    return ok(settings);
  } else if (path === '/api/v1/admin/home/services') {
    fixture.services = services.cards = body.cards;
    return ok(services);
  } else if (path === '/api/v1/admin/home/groups') {
    fixture.groups = services.groups = api[path].data.groups = body.groups;
    return ok(api[path].data);
  } else if (path === '/api/home/layout') {
    api[path].data.layout.sections = body.sections;
    return ok(api[path].data);
  } else if (path === '/api/v1/admin/backups') {
    if (method === 'DELETE') {
      const ids = params.get('backupId').split(',');
      backups.splice(0, backups.length, ...backups.filter((item) => !ids.includes(item.id)));
    } else backups.unshift({ id: 'demo-' + now, sizeBytes: 245760, createdAt: now });
    log('更新模拟备份列表');
    return ok({ message: '演示记录已更新，未生成真实备份' });
  } else if (path === '/api/v1/admin/backups/retention') {
    api[path].data.retainCount = body.retainCount;
    return ok({ ...body, message: '演示保留策略已更新' });
  } else if (path === '/api/netdash/device-owners') {
    const owners = api[path].data;
    if (body.people)
      owners.people = body.people.map((p, order) => ({ ...p, id: p.id || crypto.randomUUID(), order }));
    if (body.assignments) owners.assignments = body.assignments;
    if (body.mac) {
      if (body.personId) owners.assignments[body.mac] = body.personId;
      else delete owners.assignments[body.mac];
    }
    owners.updatedAt = now;
    net.deviceOwners = owners;
    return ok(owners);
  } else if (path === '/api/netdash/device-limits') {
    api[path].policies[body.mac] = body;
    return Response.json(api[path]);
  } else if (path === '/api/netdash/actions' && body.action === 'rename-device') {
    for (const item of [...net.xiaomi.data.devices, ...net.nikki.data.devices, ...net.recentDevices]) {
      if (item.deviceKey === body.deviceKey || 'mac:' + item.mac === body.deviceKey) item.name = body.name;
    }
    return ok({ message: '模拟设备已重命名' });
  } else if (path === '/api/netdash/route-trace' && body.stage === 'inspect') {
    return Response.json(
      JSON.parse(
        JSON.stringify(fixture.trace).replaceAll(fixture.trace.domain, () =>
          String(body.domain).replace(/[^a-z0-9.-]/gi, ''),
        ),
      ),
    );
  } else if (path === '/api/netdash/speedtest/stream') {
    const record = sampleSpeed(body.mode ?? 'wan', now);
    const events = [
      { phase: 'ping_done', latencyMs: record.latencyMs },
      { phase: 'down', ms: 1000, mbps: record.downMbps },
      { phase: 'up', ms: 1000, mbps: record.upMbps },
      { phase: 'done', record },
    ];
    return new Response(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  } else if (path === '/api/netdash/clash' && body.action === 'set-mode') {
    api[path].data.runtime.mode = body.mode;
    return ok({ message: '演示模式已更新' });
  } else if (path === '/api/netdash/dns/adguard' && body.action === 'set-protection') {
    api[path + '?view=settings'].data.status.protectionEnabled = body.enabled;
    return ok({ message: '演示防护状态已更新' });
  }
  const message = '静态演示不会连接真实服务，请在自托管实例中执行此操作';
  return Response.json({ success: false, data: { message }, error: { message }, message }, { status: 405 });
}
