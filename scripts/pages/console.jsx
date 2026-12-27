import { createRoot } from 'react-dom/client';
import '@/app/console-controls.css';
import '@/app/homelab.css';
import './console.css';
import SmartHome from '@/app/admin/smart-home/view';
import Floorplan from '@/app/admin/smart-home/floorplan/view';
import { parseLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import SharedFloorplan from '@/app/share/floorplan/view';
import { ThemeProvider } from '@/app/components/ThemeProvider';
import { applyDemoControl } from '@/app/utils/demo-control';
import { controlId } from '@/app/utils/scene-controls';
import { ConsolePage } from './tools';

if (window === window.parent) location.replace('./');
const demo = window.parent.demo;
const { fixture, log } = demo;
const { house, mesh, floorplan } = fixture;
const { plan, snapshot } = house;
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
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (link?.getAttribute('href') === '?edit=1' || link?.pathname === '/admin/smart-home/floorplan') {
    event.preventDefault();
    if (!visitor) window.parent.openDemo('/scene' + link.search);
    return;
  }
  if (!link?.getAttribute('href')?.startsWith('/')) return;
  event.preventDefault();
  if (!visitor) window.parent.openDemo(link.pathname === '/admin/security/tokens' ? '/tokens' : '/docs');
});
const root = createRoot(document.querySelector('#root'));
const visitor = location.search === '?visit';
window.EventSource = undefined;
const updateUrl = history.replaceState.bind(history);
history.replaceState = (...args) => {
  updateUrl(...args);
  window.dispatchEvent(new Event('demo-query'));
};

function network() {
  return mesh.nodes.map((node) => {
    const name = node.model;
    const pin = demo.pins?.[name] ?? floorplan.layout.defaultApPins[name];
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
  channel.onmessage = ({ data }) => {
    if (!share || data.token !== share.token || share.expiresAt <= Date.now()) return;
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
  const url = new URL(input, location.href);
  if (visitor && url.pathname === '/api/public/floorplan') {
    return new Promise((resolve) => {
      const request = crypto.randomUUID();
      const complete = (response) => {
        clearTimeout(timer);
        channel.removeEventListener('message', receive);
        resolve(response);
      };
      const timer = setTimeout(() => complete(denied()), 1800);
      const receive = ({ data }) => {
        if (data.request === request) complete(ok(data.nodes ?? { ...data, plan: fixture.visitor }));
      };
      channel.addEventListener('message', receive);
      channel.postMessage({ request, token: location.hash.slice(1), view: url.searchParams.get('view') });
    });
  }
  if (visitor) return denied();
  const body = init.body ? JSON.parse(init.body) : {};
  if (url.pathname === '/api/v1/agent/token') {
    if (init.method === 'POST') {
      log('创建模拟 MCP 凭据');
      return ok(demo.issueToken(body.name, body.scopes));
    }
    if (init.method === 'DELETE') {
      const index = demo.settings.tokens.findIndex((t) => t.id === Number(url.searchParams.get('id')));
      if (index >= 0) demo.settings.tokens.splice(index, 1);
      log('吊销模拟 MCP 凭据');
    }
    return ok({ tokens: demo.settings.tokens });
  }
  if (url.pathname === '/api/smart-home/share') {
    if (share?.expiresAt <= Date.now()) share = null;
    if (init.method === 'POST')
      share = { token: crypto.randomUUID(), live: body.live, expiresAt: Date.now() + body.days * 86400000 };
    if (init.method === 'PUT' && share?.token === body.token) share.live = body.live;
    if (init.method === 'DELETE') share = null;
    if (init.method !== 'GET') log(share ? '更新只读预览' : '停止只读预览');
    return ok(share ?? null);
  }
  if (url.pathname !== '/api/smart-home') return denied();
  if (url.searchParams.get('view') === 'network') return ok(network());
  if (init.method === 'POST') {
    const item = plan.items.find((item) => item.id === body.id);
    const entity = item && snapshot.entities.find((e) => e.id === controlId(item, body.channel));
    if (!entity) return denied();
    applyDemoControl(entity, body.command);
    log('调整' + item.name);
    return ok({ message: '演示操作成功' });
  }
  return ok({ ...snapshot, time: Date.now() });
};

function render() {
  if (visitor) return root.render(<ThemeProvider><SharedFloorplan /></ThemeProvider>);
  const [path, query] = demo.path.split('?');
  if (window.frameElement.hidden) return root.render(null);
  const params = new URLSearchParams(query);
  if (path === '/share') params.set('share', '1');
  updateUrl(null, '', './console.html?' + params);
  document.documentElement.scrollTop = 0;
  if (path === '/smart') root.render(<SmartHome />);
  else if (path === '/scene' || path === '/share')
    root.render(
      <ThemeProvider>
        <Floorplan
          key={demo.path}
          edit={params.get('edit') === '1'}
          plan={plan}
          initialLayers={parseLayers(params.get('layers') ?? 'ceiling')}
          initialZone={params.get('zone') ?? ''}
          hasNetwork={!demo.disabled.has('netdash')}
        />
      </ThemeProvider>,
    );
  else root.render(<ConsolePage key={demo.path} path={path} params={params} demo={demo} />);
}

window.addEventListener('message', (e) => {
  if (e.origin === location.origin && e.source === window.parent && e.data === 'demo:route') render();
});
render();
