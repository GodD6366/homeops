import { Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '@/app/console-controls.css';
import '@/app/homelab.css';
import { ThemeProvider } from '@/app/components/ThemeProvider';
import { ConsoleLayout } from '@/app/components/AdminConsoleShell';
import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import { applyDemoControl } from '@/app/utils/demo-control';
import { controlId } from '@/app/utils/scene-controls';
import { current, usePathname, useSearchParams } from './shell';
import { demo, request } from './demo';
import { loadShard } from './shards';
import {
  dataShardsForRoute,
  ensureRouteStyles,
  renderRoute,
  routeIdForLocation,
} from './route-loader';

const { fixture, log } = demo;
let nextId = 1;
demo.issueToken = (name, scopes) => {
  const prefix = 'demo-' + crypto.randomUUID().slice(0, 8);
  const row = {
    name,
    scopes,
    prefix,
    id: nextId++,
    isFullAccess: scopes.includes('*'),
    createdAt: Date.now(),
    lastUsedAt: null,
  };
  demo.settings.tokens.unshift(row);
  return { ...row, token: prefix + '-invalid' };
};

const root = createRoot(document.querySelector('#root'));
const visitor = location.search === '?visit';
window.EventSource = undefined;

// Kick off initial route CSS + data shard fetch immediately before React mounts.
const initialUrl = current();
const initialRouteId = routeIdForLocation(initialUrl.pathname, initialUrl.search, visitor);
void ensureRouteStyles(initialRouteId);
for (const shard of dataShardsForRoute(initialRouteId, initialUrl.pathname)) {
  void loadShard(shard);
}

function network() {
  const { mesh, floorplan, house } = fixture;
  return mesh.nodes.map((node) => {
    const name = node.model;
    const pin = floorplan.layout.defaultApPins[name];
    return {
      ...node,
      name,
      x: pin.x,
      z: pin.y,
      controller: node.uplink === 'root',
      sampledAt: Date.now(),
      devices: node.devices.map((d) => ({
        id: d.mac,
        name: d.name,
        band: d.band,
        online: true,
        source: 'mesh',
        itemId: house.bindings.find((binding) => binding.mac === d.mac)?.itemId,
      })),
    };
  });
}

// 同一浏览器中的访客标签只订阅虚构模型的视觉效果。刷新所有者页面即失效。
let share;
const channel = new BroadcastChannel('homeops-pages-visitor');
if (!visitor)
  channel.onmessage = async ({ data }) => {
    if (!share || data.token !== share.token || share.expiresAt <= Date.now()) return;
    await Promise.all([loadShard('smart'), loadShard('floorplan')]);
    const { plan, snapshot } = fixture.house;
    const readings = plan.items.flatMap((item, index) =>
      item.readings.flatMap((key, slot) => {
        const value = snapshot.entities.find((e) => e.id === key && e.deviceId === item.deviceId);
        if (!value) return [];
        return [
          {
            id: fixture.visitor.items[index].readings[slot],
            state: value.state,
            unit: value.unit,
            updated: value.updated,
            details: value.details,
          },
        ];
      }),
    );
    const hasNetwork = !demo.disabled.has('netdash');
    if (data.view === 'network') {
      const nodes = network().map(({ name, x, z, controller, devices, sampledAt, clients, uplink }) => ({
        name,
        x,
        z,
        controller,
        model: name,
        sampledAt,
        clients: share.live ? clients : null,
        uplink,
        devices: share.live
          ? devices.map((device, i) => ({
              ...device,
              id: name + '-' + i,
              itemId: fixture.visitor.items[plan.items.findIndex((item) => item.id === device.itemId)]?.id,
            }))
          : [],
      }));
      channel.postMessage({ request: data.request, nodes: hasNetwork ? nodes : [] });
      return;
    }
    channel.postMessage({
      request: data.request,
      hasNetwork,
      live: share.live,
      expiresAt: share.expiresAt,
      readings: share.live ? readings : null,
    });
  };

const ok = (data) => Response.json({ success: true, data });
const denied = () => Response.json({ success: false }, { status: 404 });
window.fetch = async (input, init = {}) => {
  const url = new URL(input.url ?? input, location.href);
  if (visitor && url.pathname === '/api/public/floorplan') {
    await loadShard('floorplan');
    return new Promise((resolve) => {
      const reqId = crypto.randomUUID();
      const complete = (response) => {
        clearTimeout(timer);
        channel.removeEventListener('message', receive);
        resolve(response);
      };
      const timer = setTimeout(() => complete(denied()), 1800);
      const receive = ({ data }) => {
        if (data.request === reqId) complete(ok(data.nodes ?? { ...data, plan: fixture.visitor }));
      };
      channel.addEventListener('message', receive);
      channel.postMessage({ request: reqId, token: location.hash.slice(1), view: url.searchParams.get('view') });
    });
  }
  if (visitor || url.origin !== location.origin) return denied();
  const method = init.method ?? input.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : input.body ? await input.json() : {};
  if (url.pathname === '/api/v1/agent/token' || url.pathname.startsWith('/api/v1/admin/security/tokens')) {
    await loadShard('admin');
    if (method === 'POST') {
      log('创建模拟 MCP 凭据');
      return ok(demo.issueToken(body.name, body.scopes));
    }
    if (method === 'DELETE') {
      const index = demo.settings.tokens.findIndex(
        (t) => t.id === Number(url.searchParams.get('id') ?? url.pathname.split('/').pop()),
      );
      if (index >= 0) demo.settings.tokens.splice(index, 1);
      log('吊销模拟 MCP 凭据');
    }
    return ok(fixture.api['/api/v1/admin/security/tokens'].data);
  }
  if (url.pathname === '/api/smart-home/share') {
    if (share?.expiresAt <= Date.now()) share = null;
    if (method === 'POST')
      share = { token: crypto.randomUUID(), live: body.live, expiresAt: Date.now() + body.days * 86400000 };
    if (method === 'PUT' && share?.token === body.token) share.live = body.live;
    if (method === 'DELETE') share = null;
    if (method !== 'GET') log(share ? '更新只读预览' : '停止只读预览');
    return ok(share ?? null);
  }
  if (url.pathname !== '/api/smart-home') return request(url, method, body);
  if (url.searchParams.get('view') === 'network') {
    await loadShard('floorplan');
    return ok(network());
  }
  if (method === 'POST') {
    await Promise.all([loadShard('smart'), loadShard('floorplan')]);
    const { plan, snapshot } = fixture.house;
    const item = plan.items.find((entry) => entry.id === body.id);
    const entity = item && snapshot.entities.find((e) => e.id === controlId(item, body.channel));
    if (!entity) return denied();
    applyDemoControl(entity, body.command);
    log('调整' + item.name);
    return ok({ message: '演示操作成功' });
  }
  await loadShard('smart');
  return ok({ ...fixture.house.snapshot, time: Date.now() });
};

function RouteFallback() {
  return (
    <main style={{ flex: 1, minWidth: 0, width: '100%' }}>
      <div className="u5-page homeopsTheme">
        <ConsoleLoading label="正在加载模块…" />
      </div>
    </main>
  );
}

function Page() {
  const path = usePathname();
  const params = useSearchParams();
  const routeId = routeIdForLocation(path, params.toString(), false);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  return <Suspense fallback={<RouteFallback />}>{renderRoute(routeId, { params })}</Suspense>;
}

root.render(
  <ThemeProvider>
    {visitor ? (
      <Suspense fallback={<RouteFallback />}>{renderRoute('visit')}</Suspense>
    ) : (
      <ConsoleLayout>
        <Page />
      </ConsoleLayout>
    )}
  </ThemeProvider>,
);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((reg) => reg.unregister())))
      .catch(() => {});
    if (typeof caches !== 'undefined') {
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('homeops-demo-')).map((k) => caches.delete(k))))
        .catch(() => {});
    }
  });
}
