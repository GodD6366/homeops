import { useState } from 'react';
import {
  Activity,
  Box,
  ChevronRight,
  CircuitBoard,
  Cloud,
  Cpu,
  Database,
  Gauge,
  House,
  Laptop,
  Network,
  Server,
  Shield,
  Zap,
} from 'lucide-react';

import { Infrastructure, NetworkTools } from './network';
import { SystemTools } from './system';

const state = {
  refresh: Date.now(),
  site: '演示家庭',
  interval: 3,
  hosts: ['边缘网关', '媒体服务器'],
  host: '媒体服务器',
  containers: [
    { name: 'proxy', image: 'edge:1.2', running: true, port: 8080 },
    { name: 'gallery', image: 'photos:2.0', running: true, port: 8081 },
    { name: 'monitor', image: 'metrics:1.0', running: false, port: 9090 },
  ],
  shares: ['影音资料', '家庭相册'],
  speed: [],
  rules: ['ads.example.org'],
  limits: {},
  policies: {},
  tokens: [],
  models: ['通用助手', '代码助手'],
  model: '通用助手',
  mode: 'rule',
  node: '节点 A',
  links: ['/overview', '/scene', '/smart', '/clients', '/servers', '/docker', '/drive', '/speed', '/usage'],
};
window.parent.demo.settings = state;
const icons = {
  '/scene': Box,
  '/smart': House,
  '/overview': Activity,
  '/clients': Laptop,
  '/servers': Server,
  '/docker': CircuitBoard,
  '/drive': Database,
  '/speed': Gauge,
  '/usage': Cpu,
  '/proxy': Cloud,
  '/policy': Shield,
};

export function Tabs({ items, selected, set }) {
  return (
    <div className="tabs">
      {items.map((name) => (
        <button key={name} aria-pressed={name === selected} onClick={() => set(name)}>
          {name}
        </button>
      ))}
    </div>
  );
}
export function Stats({ rows }) {
  return (
    <div className="stats">
      {rows.map(([label, value]) => (
        <div key={label}>
          <small>{label}</small>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}
export function Card({ title, children }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
export function Row({ title, desc, children }) {
  return (
    <div className="line">
      <div>
        <strong>{title}</strong>
        {desc && <small>{desc}</small>}
      </div>
      <div className="actions">{children}</div>
    </div>
  );
}
export function Input({ label, initial = '', submit, action = '添加', children }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem('entry');
        if (!field.value.trim()) return;
        submit(field.value.trim());
        if (!initial) field.value = '';
      }}
    >
      <input name="entry" maxLength={72} required placeholder={label} aria-label={label} defaultValue={initial} />
      {children}
      <button className="primary">{action}</button>
    </form>
  );
}
export function Switch({ active, toggle, label }) {
  return (
    <button role="switch" aria-label={label} aria-checked={active} onClick={() => toggle(!active)}>
      {active ? '已启用' : '已停用'}
    </button>
  );
}
export function Jump({ to, children }) {
  return (
    <button onClick={() => window.parent.openDemo(to)}>
      {children} <ChevronRight size={14} />
    </button>
  );
}
export function Chart({ values, unit }) {
  const max = Math.max(...values, 1);
  return (
    <div className="chart">
      {values.map((value, i) => (
        <div key={i} title={value + ' ' + unit} style={{ height: Math.max(3, (value / max) * 100) + '%' }} />
      ))}
    </div>
  );
}

function Home({ demo, entries, devices }) {
  const [query, search] = useState('');
  const available = entries.filter((item) => item.path !== '/home' && !demo.disabled.has(item.feature));
  const shown = query
    ? available.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
    : state.links.map((path) => available.find((item) => item.path === path)).filter(Boolean);
  const online = state.containers.filter((item) => item.running).length;
  const temperature = demo.fixture.house.snapshot.entities.find((e) => e.unit === '°C');
  return (
    <>
      <div className="welcome">
        <div>
          <small>HOMEOPS　/　交互演示</small>
          <h1>{state.site}</h1>
          <p>探索模拟展厅，调整灯光，查看设备接入与服务状态。</p>
          <Jump to={demo.disabled.has('smartHome') ? '/layout' : '/scene'}>
            {demo.disabled.has('smartHome') ? '配置首页' : '进入 3D 户型'}
          </Jump>
        </div>
        <div className="diagram">
          <House size={94} />
          <Zap size={28} />
          <Network size={36} />
        </div>
      </div>
      <Stats
        rows={[
          ['网络终端', devices.length + ' 台在线'],
          ['服务主机', state.hosts.length + ' 台'],
          ['容器运行中', online + ' / ' + state.containers.length],
          ['体验区温度', temperature.state + ' °C'],
        ]}
      />
      <div className="heading">
        <h2>服务启动台</h2>
        <input
          type="search"
          aria-label="搜索所有功能"
          placeholder="搜索所有功能"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Jump to="/layout">编辑布局</Jump>
      </div>
      <div className="tiles">
        {shown.map(({ path, label }) => {
          const Icon = icons[path] ?? Network;
          return (
            <button key={path} onClick={() => window.parent.openDemo(path)}>
              <Icon size={23} />
              {label}
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
      {!shown.length && <p>没有匹配的入口</p>}
      <Card title="最近操作">
        {demo.audit.slice(0, 4).map((event) => (
          <Row key={event.id} title={event.title} desc={new Date(event.lastSeenAt).toLocaleTimeString()} />
        ))}
      </Card>
    </>
  );
}

export function ConsolePage({ path, params, demo }) {
  const [feedback, setFeedback] = useState('');
  const [, redraw] = useState(0);
  const entries = demo.groups.flatMap((group) => group.items);
  const devices = demo.fixture.mesh.nodes.flatMap((node) => node.devices);
  function change(message, apply) {
    apply();
    demo.log(message);
    setFeedback(message);
    redraw((n) => n + 1);
  }
  const props = { path, params, demo, entries, devices, state, change };
  const title = entries.find((entry) => entry.path === path)?.label;
  const network = entries.filter((item) => item.feature === 'netdash' && item.path !== '/operations');
  const infra = ['/servers', '/docker', '/drive', '/speed'].includes(path);
  return (
    <main className="desk">
      {path !== '/home' && (
        <div className="heading">
          <h1>{title}</h1>
          <span>演示环境</span>
        </div>
      )}
      {feedback && (
        <div role="status" className="feedback">
          {feedback}
          <button aria-label="关闭提示" onClick={() => setFeedback('')}>
            ×
          </button>
        </div>
      )}
      {path === '/home' ? (
        <Home {...props} />
      ) : infra ? (
        <Infrastructure {...props} />
      ) : network.some((item) => item.path === path) ? (
        <NetworkTools {...props} />
      ) : (
        <SystemTools {...props} />
      )}
    </main>
  );
}
