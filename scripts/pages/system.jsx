import { useState } from 'react';
import AgentInterface from '@/app/agent/AgentInterface';
import { Card, Chart, Input, Jump, Row, Stats, Switch, Tabs } from './tools';

const backups = [];
const modules = {
  netdash: '网络监控与基础设施',
  smartHome: '智能家居',
  aiUsage: 'AI 用量监控',
  aiConfig: 'AI 服务配置',
  apiDocs: 'API 文档',
  backup: '备份与恢复',
};
const endpoints = [
  ['/api/netdash', '网络概览', 'netdash:read'],
  ['/api/smart-home', '家庭设备与历史', 'smartHome:read'],
  ['/api/netdash/device-owners', '成员与设备归属', 'netdash:read'],
  ['/api/v1/capabilities', '能力发现', '按授权范围返回'],
  ['/api/v1/public/openapi.json', '公开接口定义', '公开'],
  ['/api/v1/admin/openapi.json', '管理接口定义', '管理员'],
];

export function SystemTools({ state, path, change, demo, entries }) {
  const [query, search] = useState('');
  const [scope, setScope] = useState('只读');

  const [period, setPeriod] = useState('7 天');
  const [model, select] = useState(state.model);
  const [detail, open] = useState('');
  const [issued, issue] = useState('');
  const options = entries.filter((item) => item.path !== '/home' && !state.links.includes(item.path));
  const [link, pick] = useState('');
  const searchBox = (
    <input
      aria-label="搜索"
      type="search"
      placeholder="搜索"
      value={query}
      onChange={(e) => search(e.target.value)}
    />
  );
  if (path === '/layout') {
    function move(index, delta) {
      change('已调整卡片顺序', () => state.links.splice(index + delta, 0, ...state.links.splice(index, 1)));
    }
    return (
      <>
        <Card title="首页卡片">
          {state.links.map((key, i) => (
            <Row key={key} title={entries.find((e) => e.path === key)?.label} desc={key}>
              <button disabled={!i} onClick={() => move(i, -1)}>
                上移
              </button>
              <button disabled={i === state.links.length - 1} onClick={() => move(i, 1)}>
                下移
              </button>
              <button onClick={() => change('已移除首页入口', () => state.links.splice(i, 1))}>移除</button>
            </Row>
          ))}
          {options.length > 0 && (
            <Row title="新增卡片">
              <select aria-label="选择服务" value={link || options[0].path} onChange={(e) => pick(e.target.value)}>
                {options.map((o) => (
                  <option key={o.path} value={o.path}>
                    {o.label}
                  </option>
                ))}
              </select>
              <button
                onClick={() =>
                  change('已添加首页入口', () => {
                    state.links.push(link || options[0].path);
                    pick('');
                  })
                }
              >
                添加
              </button>
            </Row>
          )}
          <Jump to="/home">预览首页</Jump>
        </Card>
      </>
    );
  }
  if (path === '/features')
    return (
      <Card title="核心模块 · 演示不加载插件">
        {Object.entries(modules).map(([key, label]) => (
          <Row key={key} title={label} desc={key}>
            <Switch
              label={label}
              active={!demo.disabled.has(key)}
              toggle={(on) =>
                change(label + (on ? '已启用' : '已关闭'), () => {
                  if (on) demo.disabled.delete(key);
                  else demo.disabled.add(key);
                  demo.drawMenu();
                })
              }
            />
          </Row>
        ))}
      </Card>
    );
  if (path === '/system')
    return (
      <>
        <Card title="系统参数">
          <Input
            label="站点名称"
            initial={state.site}
            action="保存"
            submit={(name) =>
              change('已更新站点名称', () => {
                state.site = name;
              })
            }
          />
          <Row title="遥测刷新间隔">
            <select
              aria-label="遥测刷新间隔"
              value={state.interval}
              onChange={(e) =>
                change('已调整采集频率', () => {
                  state.interval = Number(e.target.value);
                })
              }
            >
              {[3, 5, 10, 30].map((n) => (
                <option key={n} value={n}>
                  {n} 秒
                </option>
              ))}
            </select>
          </Row>
          <Row title="管理入口">
            <Jump to="/layout">首页卡片</Jump>
            <Jump to="/features">功能开关</Jump>
            <Jump to="/ai">AI 服务</Jump>
          </Row>
        </Card>
        <Card title="运行环境">
          <Row title="GitHub Pages" desc="内存演示 · 无后端 · 不保存个人信息" />
          <Row title="站点版本" desc="HomeOps · MITNC-1.0" />
        </Card>
      </>
    );
  if (path === '/operations')
    return (
      <Card title="本次会话">
        {searchBox}
        {demo.audit
          .filter((event) => event.title.includes(query))
          .map((event) => (
            <Row key={event.id} title={event.title} desc={new Date(event.lastSeenAt).toLocaleString()}>
              <span>模拟成功</span>
            </Row>
          ))}
      </Card>
    );
  if (path === '/backups')
    return (
      <Card title="演示快照">
        <Row title="配置与设备" desc="包含首页、模块开关、主机、成员和智能家居状态。仅在当前页面保留。">
          <button
            className="primary"
            onClick={() =>
              change('已创建快照', () =>
                backups.unshift(
                  structuredClone({
                    at: Date.now(),
                    state,
                    disabled: demo.disabled,
                    fixture: demo.fixture,
                  }),
                ),
              )
            }
          >
            立即备份
          </button>
        </Row>
        {backups.map((b, i) => (
          <Row
            key={b.at}
            title={new Date(b.at).toLocaleString()}
            desc={b.state.site + ' · ' + b.state.hosts.length + ' 台主机'}
          >
            <button
              onClick={() =>
                change('已恢复演示快照', () => {
                  const copy = structuredClone(b);
                  for (const key of Object.keys(state)) delete state[key];
                  Object.assign(state, copy.state);
                  demo.disabled.clear();
                  copy.disabled.forEach((feature) => demo.disabled.add(feature));
                  demo.drawMenu();
                  demo.restore(copy.fixture);
                })
              }
            >
              恢复
            </button>
            <button onClick={() => change('已删除演示快照', () => backups.splice(i, 1))}>删除</button>
          </Row>
        ))}
      </Card>
    );
  const tools = demo.fixture.capabilities.filter((tool) => !demo.disabled.has(tool.feature));
  if (path === '/agent')
    return (
      <>
        <div className="feedback">模拟环境 · 所有地址和凭据仅用于预览</div>
        <AgentInterface
          origin="https://homeops.example.org"
          mcpProtocolVersion={demo.fixture.protocol}
          toolCount={tools.length}
          canManageToken
          canIssueFullAccess
          callerScopes={['*']}
          initialTokens={state.tokens}
        />
      </>
    );
  if (path === '/tokens')
    return (
      <>
        <Card title="创建模拟凭据">
          <Input
            label="凭据名称"
            action="创建"
            submit={(name) =>
              change('创建了演示凭据', () => {
                const record = demo.issueToken(
                  name,
                  scope === '完全访问'
                    ? ['*']
                    : scope === '推荐'
                      ? ['netdash:read', 'home:services:write']
                      : scope === '只读'
                        ? ['netdash:read', 'smartHome:read']
                        : [scope],
                );
                issue(record.token);
              })
            }
          >
            <select aria-label="权限范围" value={scope} onChange={(e) => setScope(e.target.value)}>
              {['只读', '推荐', '完全访问', 'netdash:read', 'smartHome:read', 'aiUsage:read'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Input>
          {issued && <pre>仅演示 · {issued}</pre>}
          {state.tokens.map((t, i) => (
            <Row key={t.id} title={t.name} desc={t.scopes.join(', ') + ' · ' + t.prefix}>
              <button
                onClick={() =>
                  change('已撤销演示凭据', () => {
                    state.tokens.splice(i, 1);
                    issue('');
                  })
                }
              >
                撤销
              </button>
            </Row>
          ))}
        </Card>
      </>
    );
  if (path === '/ai')
    return (
      <>
        <Card title="模型与路由">
          {state.models.map((name) => (
            <Row key={name} title={name} desc={state.model === name ? '当前默认模型' : '备用模型'}>
              <button
                disabled={state.model === name}
                onClick={() =>
                  change('已切换默认模型', () => {
                    state.model = name;
                  })
                }
              >
                设为默认
              </button>
              <button
                disabled={state.model === name}
                onClick={() =>
                  change('已删除备用模型', () => {
                    state.models = state.models.filter((m) => m !== name);
                  })
                }
              >
                删除
              </button>
            </Row>
          ))}
          <Input
            label="模型别名"
            action="添加模型"
            submit={(name) => {
              if (!state.models.includes(name)) change('已添加模型', () => state.models.push(name));
            }}
          />
          <Row title="OpenClaw 自动切换">
            <Switch
              label="OpenClaw 自动切换"
              active={!!state.auto}
              toggle={(on) =>
                change('已更新切换策略', () => {
                  state.auto = on;
                })
              }
            />
          </Row>
          <Jump to="/usage">用量与费用</Jump>
        </Card>
      </>
    );
  if (path === '/usage') {
    const values = Array.from({ length: parseInt(period) }, (_, i) =>
      Math.round((2 + state.models.indexOf(model)) * 20000 * (1.1 + Math.cos(i * 0.6) * 0.35)),
    );
    const total = values.reduce((a, b) => a + b, 0);
    return (
      <>
        <Tabs selected={period} items={['7 天', '14 天', '30 天']} set={setPeriod} />
        <Stats
          rows={[
            ['请求量', Math.round(total / 1230)],
            ['Tokens', total.toLocaleString()],
            ['模拟费用', '$' + (total * 0.000003).toFixed(2)],
          ]}
        />
        <Card title="模型用量趋势">
          <select aria-label="模型" value={model} onChange={(e) => select(e.target.value)}>
            {state.models.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <Chart values={values} unit="Tokens" />
          <Row title={'近 ' + period} desc="每日 Tokens · 模拟统计">
            <Jump to="/ai">模型配置</Jump>
          </Row>
        </Card>
        <Card title="账号额度">
          {['演示账号 A', '演示账号 B'].map((name, i) => (
            <Row key={name} title={name} desc={i ? '已用 24%' : '已用 61%'}>
              <progress value={i ? 24 : 61} max="100" />
            </Row>
          ))}
        </Card>
      </>
    );
  }
  if (path === '/docs')
    return (
      <>
        <Card title="接口速查 · GET">
          {searchBox}
          {endpoints
            .filter((e) => e.join(' ').includes(query))
            .map(([url, label, auth]) => (
              <div key={url}>
                <Row title={label} desc={url}>
                  <button onClick={() => open(detail === url ? '' : url)}>查看权限</button>
                </Row>
                {detail === url && (
                  <pre>
                    GET {url}
                    {'\n'}权限　{auth}
                  </pre>
                )}
              </div>
            ))}
        </Card>

        <Card title={'MCP 工具与参数 · ' + tools.length}>
          {tools
            .filter((t) =>
              [t.title, t.tool, t.scope, t.description].join(' ').toLowerCase().includes(query.toLowerCase()),
            )
            .map((t) => (
              <div key={t.tool}>
                <Row title={t.title} desc={t.tool}>
                  <button onClick={() => open(detail === t.tool ? '' : t.tool)}>查看参数</button>
                </Row>
                {detail === t.tool && (
                  <>
                    <p>{t.description}</p>
                    <small>权限　{t.scope}</small>
                    <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
                  </>
                )}
              </div>
            ))}
        </Card>
      </>
    );
  throw new Error('演示页缺少路由 ' + path);
}
