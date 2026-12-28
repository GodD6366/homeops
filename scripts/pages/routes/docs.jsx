import { useState } from 'react';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { demo } from '../demo';

const endpoints = [
  ['/api/netdash', '网络概览', 'netdash:read'],
  ['/api/smart-home', '家庭设备与历史', 'smartHome:read'],
  ['/api/netdash/device-owners', '成员与设备归属', 'netdash:read'],
  ['/api/v1/capabilities', '能力发现', '按授权范围返回'],
  ['/api/v1/public/openapi.json', '公开接口定义', '公开'],
  ['/api/v1/admin/openapi.json', '管理接口定义', '管理员'],
];

export default function DocsRoute() {
  const [query, setQuery] = useState('');
  const tools = demo.fixture.capabilities.filter(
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
