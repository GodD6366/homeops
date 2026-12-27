import axios from 'axios';
import { createRoot } from 'react-dom/client';
import '@/app/console-controls.css';
import '@/app/homelab.css';
import { useEffect, useState } from 'react';
import SmartHome from '@/app/admin/smart-home/view';
import Floorplan from '@/app/admin/smart-home/floorplan/view';
import { parseLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import SharedFloorplan from '@/app/share/floorplan/view';
import { ThemeProvider } from '@/app/components/ThemeProvider';
import { applyDemoControl } from '@/app/utils/demo-control';
import { controlId } from '@/app/utils/scene-controls';
import AdminConsoleShell, { ConsoleLayout } from '@/app/components/AdminConsoleShell';
import HomeOpsShell from '@/app/components/HomeOpsShell';
import Dashboard from '@/app/netdash/v2/dashboard';
import HomeDashboard from '@/app/admin/home-dashboard';
import ServersView from '@/app/servers/servers-view';
import SettingsPageView from '@/app/settings/module-view';
import FeaturesManager from '@/app/admin/features-manager';
import BackupsManager from '@/app/admin/backups-manager';
import TokensManager from '@/app/admin/tokens-manager';
import OperationsView from '@/app/admin/operations/view';
import AgentInterface from '@/app/agent/AgentInterface';
import AiUsageManagement from '@/app/ai-usage/ai-usage-management';
import AiUsagePage from '@/app/ai-usage/ai-usage-view';
import { usePathname, useSearchParams } from './shell';
import { demo, request } from './demo';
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
const root = createRoot(document.querySelector('#root'));
const visitor = location.search === '?visit';
window.EventSource = undefined;
function network() {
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
  const url = new URL(input.url ?? input, location.href);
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
  if (visitor || url.origin !== location.origin) return denied();
  const method = init.method ?? input.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : input.body ? await input.json() : {};
  if (url.pathname === '/api/v1/agent/token' || url.pathname.startsWith('/api/v1/admin/security/tokens')) {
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
  if (url.searchParams.get('view') === 'network') return ok(network());
  if (method === 'POST') {
    const item = plan.items.find((item) => item.id === body.id);
    const entity = item && snapshot.entities.find((e) => e.id === controlId(item, body.channel));
    if (!entity) return denied();
    applyDemoControl(entity, body.command);
    log('调整' + item.name);
    return ok({ message: '演示操作成功' });
  }
  return ok({ ...snapshot, time: Date.now() });
};

axios.defaults.adapter = 'fetch';

const endpoints = [
  ['/api/netdash', '网络概览', 'netdash:read'],
  ['/api/smart-home', '家庭设备与历史', 'smartHome:read'],
  ['/api/netdash/device-owners', '成员与设备归属', 'netdash:read'],
  ['/api/v1/capabilities', '能力发现', '按授权范围返回'],
  ['/api/v1/public/openapi.json', '公开接口定义', '公开'],
  ['/api/v1/admin/openapi.json', '管理接口定义', '管理员'],
];

function Docs() {
  const [query, setQuery] = useState('');
  const tools = fixture.capabilities.filter(
    (t) =>
      !demo.disabled.has(t.feature) &&
      [t.title, t.tool, t.scope, t.description].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <AdminConsoleShell title="API 文档" eyebrow="API">
      <section className="u5-panel p-4">
        <input
          className="u5-input mb-3"
          type="search"
          aria-label="搜索"
          placeholder="搜索工具与参数"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <h2 className="u5-sec-title">接口速查 · GET</h2>
        {endpoints
          .filter((item) => item.join(' ').includes(query))
          .map(([url, label, scope]) => (
            <details key={url} className="py-2">
              <summary>
                {label} · {url}
              </summary>
              权限　{scope}
            </details>
          ))}
        <h2 className="u5-sec-title mt-4">MCP 工具与参数 · {tools.length}</h2>
        {tools.map((t) => (
          <details key={t.tool} className="py-2">
            <summary>
              {t.title} · {t.tool}
            </summary>
            <p>{t.description}</p>
            <small>权限　{t.scope}</small>
            <pre className="overflow-auto">{JSON.stringify(t.inputSchema, null, 2)}</pre>
          </details>
        ))}
      </section>
    </AdminConsoleShell>
  );
}

function Page() {
  const path = usePathname();
  const params = useSearchParams();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  if (path.startsWith('/admin/netdash/v2'))
    return <Dashboard isOwner canOpenFloorplan={!demo.disabled.has('smartHome')} />;
  switch (path) {
    case '/admin/smart-home':
      return <SmartHome />;
    case '/admin/smart-home/floorplan':
      return (
        <Floorplan
          edit={params.get('edit') === '1'}
          key={params.get('edit')}
          plan={plan}
          initialLayers={parseLayers(params.get('layers') ?? undefined)}
          initialZone={params.get('zone') ?? ''}
          hasNetwork={!demo.disabled.has('netdash')}
        />
      );
    case '/servers':
      return (
        <HomeOpsShell
          eyebrow="HOME / LAYOUT"
          title="首页与布局"
          description="按主机查看全部服务，管理首页分组与入口"
        >
          <ServersView
            initialServices={fixture.services}
            builtInIds={fixture.builtInIds}
            initialGroups={fixture.groups}
            initialOpenGroups={params.get('groups') === '1'}
            widgets={fixture.widgets}
            canEdit
          />
        </HomeOpsShell>
      );
    case '/admin/settings':
      return <SettingsPageView />;
    case '/admin/features':
      return <FeaturesManager />;
    case '/admin/backups':
      return <BackupsManager />;
    case '/admin/security/tokens':
      return <TokensManager />;
    case '/admin/operations':
      return <OperationsView rows={demo.audit} />;
    case '/agent':
      return (
        <AdminConsoleShell
          eyebrow="CONNECT / MCP ACCESS"
          title="MCP 接入"
          description="统一 Streamable HTTP 端点，支持 MCP 2026-07-28 与旧版客户端及 homeops CLI"
        >
          <AgentInterface
            origin="https://homeops.example.invalid"
            mcpProtocolVersion={fixture.protocol}
            toolCount={fixture.capabilities.length}
            canManageToken
            canIssueFullAccess
            callerScopes={['*']}
            initialTokens={demo.settings.tokens}
          />
        </AdminConsoleShell>
      );
    case '/ai-usage': {
      const account = params.get('account') ?? undefined;
      return params.get('view') === 'settings' ? (
        <AiUsageManagement account={account} />
      ) : (
        <AiUsagePage initialAccountParam={account} />
      );
    }
    case '/admin/docs':
      return <Docs />;
    default:
      return (
        <HomeOpsShell immersive>
          <HomeDashboard
            initialServices={fixture.services}
            serviceGroups={fixture.groups}
            widgetOptions={fixture.widgetOptions}
            username="演示用户"
            isOwner
          />
        </HomeOpsShell>
      );
  }
}

root.render(
  <ThemeProvider>
    {visitor ? (
      <SharedFloorplan />
    ) : (
      <ConsoleLayout>
        <Page />
      </ConsoleLayout>
    )}
  </ThemeProvider>,
);
