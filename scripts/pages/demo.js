import fixture from './fixture.js';

const frame = document.querySelector('iframe');
const notice = document.querySelector('output');
const loading = document.querySelector('#loading');
const panel = document.querySelector('#console');
const nav = document.querySelector('nav');
const button = document.querySelector('#menu');
const prefix = '/admin/netdash/v2';
const { router, mesh, owners } = fixture;
const offset = Date.now() - router.updatedAt;
for (const readings of Object.values(fixture.house.snapshot.history))
  for (const row of readings) row.time += offset;
for (const entity of fixture.house.snapshot.entities) entity.updated += offset;
let floorplan = fixture.floorplan;
let paused = false;
let timer;
const routes = new Map([
  ['/admin/smart-home', '/smart'],
  ['/admin/smart-home/floorplan', '/scene'],
  ['/admin/smart-home/floorplan?share=1', '/share'],
  ['/servers?groups=1', '/layout'],
  ['/admin/settings', '/system'],
  ['/admin/features', '/features'],
  ['/agent', '/agent'],
  ['/admin/security/tokens', '/tokens'],
  ['/admin/backups', '/backups'],
  ['/admin/operations', '/operations'],
]);
const groups = [{ label: '', items: [{ label: '首页启动台', path: '/home' }] }];
for (const group of fixture.groups) {
  const items = group.items.flatMap((item) => {
    const entries = item.tabs ?? [item];
    return entries.map((entry) => {
      const path = routes.get(entry.href) ?? (entry.href.replace(prefix, '') || '/overview');
      const label = path === '/overview' ? '网络概览' : entry.id === 'overview' ? '代理与分流 · 全球流向' : entry.label;
      return { ...item, label, path };
    });
  });
  groups.push({ label: group.label, items });
}
groups.splice(4, 0, {
  label: '服务与接口',
  items: [
    { label: 'AI 用量监控', path: '/usage', feature: 'aiUsage' },
    { label: 'AI 服务配置', path: '/ai', feature: 'aiConfig' },
    { label: 'API 文档', path: '/docs', feature: 'apiDocs' },
  ],
});
const entries = groups.flatMap((group) => group.items);
const native = ['/topology', '/overview', '/clients', '/hardware', '/timeline', '/proxy'];
const audit = [];
window.demo = { fixture, groups, audit, disabled: new Set(), log };
function log(title) {
  audit.unshift({ id: audit.length + 1, lastSeenAt: Date.now(), severity: 'info', title });
}
log('加载演示家庭');
function menu(open) {
  document.querySelector('.workspace').classList.toggle('open', open);
  button.setAttribute('aria-expanded', String(open));
}
button.onclick = () => menu(button.getAttribute('aria-expanded') !== 'true');
document.querySelector('#shade').onclick = () => menu(false);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') menu(false);
});
nav.onclick = () => menu(false);

function drawMenu() {
  nav.replaceChildren();
  for (const group of groups) {
    const items = group.items.filter((item) => !window.demo.disabled.has(item.feature));
    if (!items.length) continue;
    if (group.label) {
      const label = document.createElement('small');
      label.textContent = group.label;
      nav.append(label);
    }
    for (const item of items) {
      const link = document.createElement('a');
      link.href = '#' + item.path;
      if (item.icon) link.innerHTML = item.icon;
      link.append(item.label);
      nav.append(link);
    }
  }
}
window.demo.drawMenu = drawMenu;
window.demo.restore = (copy) => {
  Object.assign(owners, copy.owners);
  router.devices.forEach((device, i) => {
    device.name = copy.router.devices[i].name;
    attached[i].name = device.name;
  });
  Object.assign(fixture.house.snapshot, copy.house.snapshot);
  sendSnapshot();
};
drawMenu();

function explain() {
  notice.textContent = '此操作需要连接自托管服务，演示不会访问真实设备。';
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    notice.hidden = true;
  }, 3500);
}

function syncRoute() {
  const raw = location.hash.slice(1) || '/smart';
  const section = raw.split('?')[0];
  const entry = entries.find((item) => item.path === raw) ?? entries.find((item) => item.path === section);
  const available = entry && !window.demo.disabled.has(entry.feature);
  const path = available ? raw : '/home';
  const url = new URL(prefix + path, location.origin);
  window.demoLocation = {
    pathname: url.pathname,
    search: url.search,
    hash: '',
    origin: location.origin,
    assign: navigate,
    replace: (href) => navigate(href, true),
  };
  document.querySelector('#section').textContent = available ? entry.label : '首页启动台';
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash.slice(1) === (available ? entry.path : '/home')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  notice.hidden = true;
  if (!available && raw) explain();
  const embedded = available && native.includes(section);
  frame.hidden = !embedded;
  panel.hidden = !!embedded;
  window.demo.path = path;
  if (embedded) {
    if (!frame.hasAttribute('src')) frame.src = './dashboard.html';
    frame.contentWindow.postMessage('netdash:route', location.origin);
    sendSnapshot();
  }
  panel.contentWindow.postMessage('demo:route', location.origin);
}
window.openDemo = (path, replace = false, state = null) => {
  history[replace ? 'replaceState' : 'pushState'](state, '', '#' + path);
  syncRoute();
};
function navigate(href, replace, state = null) {
  const url = new URL(href, location.origin);
  const path = url.pathname.slice(prefix.length) || '/overview';
  if (!url.pathname.startsWith(prefix) || !entries.some((item) => item.path === path)) return explain();
  window.openDemo(path + url.search, replace, state);
}
window.demoHistory = {
  get state() {
    return history.state;
  },
  pushState: (state, _, href) => navigate(href, false, state),
  replaceState: (state, _, href) => navigate(href, true, state),
  back: () => history.back(),
};
window.addEventListener('popstate', syncRoute);
document.querySelector('#reset').onclick = () => {
  history.replaceState(null, '', location.pathname);
  location.reload();
};

const started = Date.now();
const { metrics } = router;
const historySamples = router.history.map(({ timestamp, upload, download }) => ({
  at: started + timestamp - router.updatedAt,
  up: upload,
  down: download,
}));
const attached = mesh.nodes.flatMap((node) => node.devices);
let lastTick = -1;

function sendSnapshot() {
  const now = Date.now();
  const tick = Math.floor((now - started) / 3000);
  const clients = router.devices.map((device, i) => {
    const owner = owners.people.find((person) => person.id === owners.assignments[device.mac]);
    const rate = 1 + 0.38 * Math.sin((paused ? lastTick : tick) * 0.7 + i);
    const node = attached.find((item) => item.mac === device.mac);
    const upload = window.demo.settings?.policies?.[node.mac]?.upload;
    node.up = Math.min(upload ? upload * 125000 : Infinity, Math.round(device.uploadBytesPerSecond * rate));
    const limit = window.demo.settings?.limits?.[node.ip];
    node.down = Math.min(limit ? limit * 125000 : Infinity, Math.round(device.downloadBytesPerSecond * rate));
    return {
      id: device.id,
      name: device.name,
      ip: node.ip,
      mac: device.mac,
      online: true,
      up: node.up,
      down: node.down,
      ownerId: owner?.id,
      ownerName: owner?.name,
      ownerColor: owner?.color,
    };
  });
  const up = clients.reduce((sum, device) => sum + device.up, 0);
  const down = clients.reduce((sum, device) => sum + device.down, 0);
  if (!paused && tick !== lastTick) {
    lastTick = tick;
    historySamples.push({ at: now, up, down });
    if (historySamples.length > 90) historySamples.shift();
  }
  const payload = {
    sampledAt: now,
    paused,
    stale: false,
    disabled: false,
    canEdit: true,
    deviceOwners: owners,
    mesh: { ...mesh, sampledAt: now },
    clients,
    source: '模拟网关',
    model: router.hardware,
    firmware: router.firmware,
    online: clients.length,
    up,
    down,
    history: historySamples,
    cpu: metrics.cpuLoad * 100,
    memory: metrics.memoryUsage * 100,
    temperature: metrics.temperature,
    uptime: metrics.uptimeSeconds + tick * 3,
    connections: 126,
    volumeBytes: metrics.uploadedBytes + metrics.downloadedBytes,
    dns: 'AdGuard + ChinaDNS',
    rules: 48,
    cacheHit: 83,
    timeline: audit,
    events: audit.map((e) => ({ ...e, message: e.title, time: new Date(e.lastSeenAt).toLocaleTimeString() })),
    proxy: { enabled: true, version: 'Mihomo Demo' },
    mihomo: {
      sampledAt: now,
      mode: window.demo.settings?.mode ?? 'rule',
      memory: 86200000,
      catalog: [
        {
          name: '自动选择',
          selected: window.demo.settings?.node ?? '节点 A',
          type: 'Selector',
          all: ['节点 A', '节点 B'],
          alive: true,
          delay: 28,
        },
      ],
      rules: [{ name: '演示规则集', ruleCount: 48, behavior: 'domain' }],
      rows: clients.map((client, i) => ({
        id: String(i),
        client: client.ip,
        domain: 'media' + i + '.example.org',
        address: '203.0.113.' + (i + 1),
        path: i % 2 ? ['DIRECT'] : [window.demo.settings?.node ?? '节点 A', '自动选择'],
        rule: 'DomainSuffix',
        network: 'tcp',
        port: 443,
        country: i % 2 ? 'CN' : 'JP',
        bytes: client.down * 30,
        download: client.down * 26,
        upload: client.up * 4,
        up: client.up,
        down: client.down,
        start: started - 180000,
      })),
    },
    pings: mesh.nodes.map(({ model, ip }, i) => ({ id: model, label: model, host: ip, latencyMs: i + 1 })),
  };
  frame.contentWindow.postMessage({ type: 'netdash:snapshot', payload }, location.origin);
}

// 编辑仅修改该标签页内存中的副本。未接入的操作一律不转发。
window.demoRequest = (path, method, body) => {
  const settings = window.demo.settings;
  if (path === '/api/netdash/gateway' && method === 'GET') {
    const online = settings?.['组网服务'] !== false;
    return {
      online,
      state: online ? 'running' : 'logout',
      version: 'Demo',
      addresses: ['192.0.2.1'],
      peersOnline: online ? 2 : 0,
      directPeers: online ? 2 : 0,
      relayPeers: 0,
      subnet: null,
      luciUrl: '',
    };
  }
  if (path === '/api/netdash/device-limits' && settings) {
    if (method === 'POST') {
      const node = attached.find((n) => n.mac === body.mac);
      if (!node) return;
      settings.policies[node.mac] = body;
      settings.limits[node.ip] = body.download;
      log('调整设备带宽');
    }
    const policies = Object.fromEntries(
      attached.map((node) => [
        node.mac,
        {
          upload: 0,
          connections: 0,
          newPerSecond: 0,
          ...settings.policies[node.mac],
          download: settings.limits[node.ip] ?? 0,
        },
      ]),
    );
    return { policies };
  }
  if (path === '/api/netdash/floorplan') {
    if (method === 'DELETE') floorplan = null;
    if (method === 'PUT') floorplan = { layout: body.layout, pins: body.pins };
    if (method !== 'GET') log('更新模拟户型');
    window.demo.pins = floorplan?.pins;
    return floorplan;
  }
  if (path === '/api/netdash/device-owners') {
    if (method === 'PUT') {
      owners.people = body.people.map((person, order) => ({
        ...person,
        id: person.id || crypto.randomUUID(),
        order,
      }));
      owners.assignments = Object.fromEntries(
        Object.entries(body.assignments ?? owners.assignments).filter(([, id]) =>
          owners.people.some((person) => person.id === id),
        ),
      );
    }
    if (method === 'PATCH') {
      if (body.personId) owners.assignments[body.mac] = body.personId;
      else delete owners.assignments[body.mac];
    }
    if (method !== 'GET') {
      log('更新终端归属');
      owners.updatedAt = Date.now();
      sendSnapshot();
    }
    return owners;
  }
  if (path === '/api/netdash/actions' && method === 'POST' && body.action === 'rename-device') {
    const device = router.devices.find((item) => 'mac:' + item.mac === body.deviceKey);
    if (device && body.name.trim()) {
      log('修改终端名称');
      device.name = body.name.trim();
      attached.find((item) => item.mac === device.mac).name = device.name;
      sendSnapshot();
      return {};
    }
  }
  if (method !== 'GET') explain();
};

window.addEventListener('message', ({ source, origin, data }) => {
  if (source !== frame.contentWindow || origin !== location.origin) return;
  if (data === 'netdash:mounted') loading.hidden = true;
  if (data === 'netdash:toggle') paused = !paused;
  if (data === 'netdash:toggle' || data === 'netdash:devices-updated') sendSnapshot();
  if (data?.type === 'netdash:navigate') navigate(data.href, data.replace);
});
panel.addEventListener('load', () => {
  loading.hidden = true;
});
frame.addEventListener('load', sendSnapshot);
if (location.search === '?visit') {
  document.querySelector('header').hidden = true;
  nav.hidden = true;
  panel.hidden = false;
  panel.src = './console.html?visit' + location.hash;
} else {
  syncRoute();
  panel.src = './console.html';
  function refresh() {
    if (!frame.hidden && !paused && !document.hidden) sendSnapshot();
    setTimeout(refresh, (window.demo.settings?.interval ?? 3) * 1000);
  }
  setTimeout(refresh, 3000);
}
