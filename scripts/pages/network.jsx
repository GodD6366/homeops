import { useState } from 'react';
import { Card, Chart, Input, Jump, Row, Stats, Switch, Tabs } from './tools';

function Speed({ state, change }) {
  const [mode, select] = useState('公网测速');
  const [running, set] = useState(false);
  const history = state.speed.filter((row) => row.mode === mode);
  function start() {
    set(true);
    setTimeout(() => {
      const lan = mode === '内网测速';
      const down = Math.round((lan ? 938 : 526) + 15 * Math.sin(history.length));
      const up = Math.round(down * (lan ? 0.98 : 0.12));
      change('模拟测速完成', () => state.speed.unshift({ mode, down, up, at: Date.now() }));
      set(false);
    }, 900);
  }
  return (
    <>
      <Tabs items={['公网测速', '内网测速']} selected={mode} set={select} />
      <Stats
        rows={[
          ['下载', (history[0]?.down ?? '—') + ' Mbps'],
          ['上传', (history[0]?.up ?? '—') + ' Mbps'],
          ['延迟', mode === '内网测速' ? '1 ms' : '16 ms'],
        ]}
      />
      <Card title="测速节点">
        <Row title={mode === '内网测速' ? state.host : '模拟宽带节点'} desc="使用模拟数据，不消耗测试流量">
          <button className="primary" disabled={running} onClick={start}>
            {running ? '正在模拟…' : '开始测速'}
          </button>
        </Row>
        <Row title="测速历史">
          <button
            disabled={!history.length}
            onClick={() =>
              change('已清空本组记录', () => {
                state.speed = state.speed.filter((row) => row.mode !== mode);
              })
            }
          >
            清空记录
          </button>
        </Row>
        {history.map((row) => (
          <Row
            key={row.at}
            title={new Date(row.at).toLocaleTimeString()}
            desc={'↓ ' + row.down + ' Mbps　↑ ' + row.up + ' Mbps'}
          />
        ))}
      </Card>
    </>
  );
}

export function Infrastructure(props) {
  const { state, path, change } = props;
  const [detail, open] = useState('');
  const [query, search] = useState('');
  const [tab, set] = useState('磁盘与分区');
  if (path === '/speed') return <Speed {...props} />;
  const hosts = { '/servers': '多主机管理', '/docker': '容器服务', '/drive': '存储节点' };
  const up = state.containers.filter((c) => c.running).length;
  const containers = state.containers.filter((c) =>
    !c.host ? state.host === '媒体服务器' : c.host === state.host,
  );
  return (
    <>
      <Card title={hosts[path]}>
        <Row title="当前主机" desc="只操作模拟主机，无需输入 SSH 凭据">
          <select
            aria-label="切换主机"
            value={state.host}
            onChange={(e) =>
              change('已切换主机', () => {
                state.host = e.target.value;
                open('');
              })
            }
          >
            {state.hosts.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          {['/servers', '/docker', '/drive']
            .filter((p) => p !== path)
            .map((p) => (
              <Jump key={p} to={p}>
                {hosts[p]}
              </Jump>
            ))}
        </Row>
      </Card>
      {path === '/servers' && (
        <>
          <Stats
            rows={[
              ['已接入', state.hosts.length + ' 台'],
              ['运行中容器', up + ' 个'],
              ['节点可用率', '100%'],
            ]}
          />
          <Card title="主机列表">
            {state.hosts.map((name, i) => (
              <div key={name}>
                <Row title={name} desc={'192.0.2.' + (101 + i) + '　·　Linux　·　在线'}>
                  <button onClick={() => open(detail === name ? '' : name)}>资源详情</button>
                  <button
                    onClick={() =>
                      change('已刷新主机指标', () => {
                        state.refresh = Date.now();
                      })
                    }
                  >
                    刷新
                  </button>
                  {i > 1 && (
                    <button
                      onClick={() =>
                        change('已删除主机', () => {
                          state.hosts.splice(i, 1);
                          state.host = state.hosts[0];
                          state.containers = state.containers.filter((c) => c.host !== name);
                        })
                      }
                    >
                      删除
                    </button>
                  )}
                </Row>
                {detail === name && (
                  <>
                    <Stats
                      rows={[
                        ['CPU', 17 + i * 3 + '%'],
                        ['内存', '3.2 / 8 GB'],
                        ['采集时间', new Date(state.refresh).toLocaleTimeString()],
                      ]}
                    />
                    <Chart
                      values={Array.from({ length: 30 }, (_, j) => Math.round(26 + 10 * Math.sin(j + i)))}
                      unit="%"
                    />
                  </>
                )}
              </div>
            ))}
            <Input
              label="模拟主机名称"
              action="接入主机"
              submit={(name) => {
                if (!state.hosts.includes(name)) change('已接入模拟主机', () => state.hosts.push(name));
              }}
            />
          </Card>
        </>
      )}
      {path === '/docker' && (
        <Card title={'容器列表 · ' + containers.length}>
          <input
            type="search"
            placeholder="搜索容器"
            aria-label="搜索容器"
            onChange={(e) => search(e.target.value)}
          />
          {containers
            .filter((c) => c.name.includes(query))
            .map((c) => (
              <div key={c.name}>
                <Row title={c.name + ' · ' + (c.running ? '运行中' : '已停止')} desc={c.image + '　:' + c.port}>
                  <button onClick={() => open(detail === c.name ? '' : c.name)}>日志</button>
                  <button
                    onClick={() =>
                      change(c.running ? '已停止容器' : '已启动容器', () => {
                        c.running = !c.running;
                        c.event = c.running ? 'Started' : 'Stopped';
                      })
                    }
                  >
                    {c.running ? '停止' : '启动'}
                  </button>
                  <button
                    disabled={!c.running}
                    onClick={() =>
                      change('容器已重启', () => {
                        c.event = 'Restarted';
                        c.restarts = (c.restarts ?? 0) + 1;
                      })
                    }
                  >
                    重启
                  </button>
                </Row>
                {detail === c.name && (
                  <pre>
                    {c.name} / {c.event ?? (c.running ? 'Running' : 'Exited')} · 重启 {c.restarts ?? 0} 次
                  </pre>
                )}
              </div>
            ))}
          <Input
            label="新容器名称"
            action="创建容器"
            submit={(name) => {
              if (!containers.some((c) => c.name === name))
                change('模拟容器已创建', () =>
                  state.containers.push({
                    name,
                    host: state.host,
                    image: 'demo:1',
                    port: 9080 + state.containers.length,
                    running: true,
                  }),
                );
            }}
          />
        </Card>
      )}
      {path === '/drive' && (
        <>
          <Tabs items={['磁盘与分区', '健康状态', '共享目录']} selected={tab} set={set} />
          {tab === '共享目录' ? (
            <Card title="SMB 共享">
              {state.shares.map((s, i) => (
                <Row key={s} title={s} desc={'/data/share-' + (i + 1)}>
                  <button onClick={() => change('已移除共享', () => state.shares.splice(i, 1))}>移除</button>
                </Row>
              ))}
              <Input
                label="共享名称"
                submit={(name) => {
                  if (!state.shares.includes(name)) change('已创建共享', () => state.shares.push(name));
                }}
              />
            </Card>
          ) : (
            <Card title={tab}>
              {['NVMe · 系统盘', 'SATA · 数据盘'].map((disk, i) => (
                <div key={disk}>
                  <Row
                    title={disk}
                    desc={
                      tab === '健康状态'
                        ? 'SMART 正常 · ' + (36 + i) + ' °C · ' + (94 - i) + '% 剩余寿命'
                        : i
                          ? '/data · 1.2 / 4 TB'
                          : '/ · 84 / 256 GB'
                    }
                  >
                    <button onClick={() => open(detail === disk ? '' : disk)}>详情</button>
                  </Row>
                  <progress value={i ? 30 : 33} max="100" />
                  {detail === disk && (
                    <p>
                      ext4 · 读取 {120 + i * 30} MB/s · 写入 {26 + i * 4} MB/s · 通电 1280 小时
                    </p>
                  )}
                </div>
              ))}
            </Card>
          )}
        </>
      )}
    </>
  );
}

const sections = {
  '/settings': ['网关状态', '接口与 DHCP', '无线网络', 'Tailscale', '自动恢复'],
  '/adguard': ['查询日志', '过滤规则', 'DNS 重写', '上游 DNS', '客户端'],
  '/chinadns': ['解析状态', '国内 DNS', '可信 DNS', '域名分组'],
  '/clash': ['策略组与节点', '订阅与配置', '分流规则', '运行配置与测速'],
  '/policy': ['防火墙', '设备限速', '端口转发'],
};

export function NetworkTools({ state, path, params, devices, change }) {
  const tabs = sections[path];
  const [tab, set] = useState(
    tabs?.[Math.max(0, ['groups', 'subscriptions', 'rules', 'runtime'].indexOf(params.get('tab')))],
  );
  const [target, choose] = useState(params.get('domain') || 'media0.example.org');
  const [device, select] = useState(params.get('ip') || devices[0].ip);
  const [query, search] = useState('');
  const [filter, filterBy] = useState('全部');
  function save(key, value) {
    change('已更新 ' + key, () => {
      state[key] = value;
    });
  }
  function toggle(key, initial = true) {
    return (
      <Row title={key}>
        <Switch label={key} active={state[key] ?? initial} toggle={(v) => save(key, v)} />
      </Row>
    );
  }
  function setting(key, value) {
    return (
      <Row title={key} desc={state[key] ?? value}>
        <Input key={key} label={key} initial={state[key] ?? value} action="保存" submit={(v) => save(key, v)} />
      </Row>
    );
  }
  const rules = (key, defaults) => {
    const list = state[key] ?? defaults;
    return (
      <Card title={key === 'rules' ? '过滤规则' : key}>
        {list.map((item, i) => (
          <Row key={item} title={item}>
            <button
              onClick={() =>
                save(
                  key,
                  list.filter((_, j) => i !== j),
                )
              }
            >
              删除
            </button>
          </Row>
        ))}
        <Input
          label="新增规则或条目"
          submit={(v) => {
            if (!list.includes(v)) save(key, [...list, v]);
          }}
        />
      </Card>
    );
  };
  const rows = devices.flatMap((d, i) =>
    ['media' + i + '.example.org', 'ads.example.org', 'cdn.example.net'].map((domain, j) => ({
      ip: d.ip,
      name: d.name,
      domain,
      ms: 4 + i + j,
      blocked: state['DNS 保护'] !== false && state.rules.includes(domain),
    })),
  );
  if (path === '/trace')
    return (
      <>
        <Card title="域名链路分析">
          <Input label="域名" action="模拟分析" initial={target} submit={choose} />
        </Card>
        <Card title={target}>
          {[
            '终端 · ' + device,
            '本地网关 · 192.0.2.1',
            'AdGuard Home',
            'ChinaDNS-NG',
            state.mode === 'direct' ? '直连' : state.node,
            '目标 · 203.0.113.1',
          ].map((name, i) => (
            <Row key={name} title={i + 1 + '　' + name} desc={i * 4 + 1 + ' ms　·　模拟路径'} />
          ))}
        </Card>
      </>
    );
  if (path === '/devices' || tab === '查询日志' || tab === '客户端') {
    const visible = rows.filter(
      (row) =>
        (path !== '/devices' || row.ip === device) &&
        (row.domain + row.name).includes(query) &&
        (filter === '全部' || row.blocked === (filter === '已拦截')),
    );
    return (
      <>
        {tabs && <Tabs items={tabs} selected={tab} set={set} />}
        <Card title={path === '/devices' ? '访问明细' : 'DNS 查询日志'}>
          {path === '/devices' ? (
            <select value={device} aria-label="选择设备" onChange={(e) => select(e.target.value)}>
              {devices.map((d) => (
                <option key={d.ip} value={d.ip}>
                  {d.name}
                </option>
              ))}
            </select>
          ) : (
            toggle('DNS 保护')
          )}
          <input
            placeholder="搜索域名或终端"
            aria-label="搜索域名或终端"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <Tabs items={['全部', '已拦截', '已放行']} selected={filter} set={filterBy} />
          {visible.map((row) => (
            <Row
              key={row.ip + row.domain}
              title={row.domain}
              desc={row.name + ' · ' + row.ip + ' · ' + row.ms + ' ms · ' + (row.blocked ? '拦截' : '放行')}
            >
              <button
                onClick={() =>
                  save(
                    'rules',
                    state.rules.includes(row.domain)
                      ? state.rules.filter((d) => d !== row.domain)
                      : [...state.rules, row.domain],
                  )
                }
              >
                {state.rules.includes(row.domain) ? '解除拦截' : '拦截'}
              </button>
              <Jump to={'/trace?domain=' + row.domain + '&ip=' + row.ip}>链路</Jump>
            </Row>
          ))}
          {!visible.length && <p>无匹配记录</p>}
        </Card>
      </>
    );
  }
  return (
    <>
      <Tabs items={tabs} selected={tab} set={set} />
      {tab === '网关状态' && (
        <>
          <Stats
            rows={[
              ['主路由', 'Demo Gateway'],
              ['在线终端', '6 台'],
              ['温度', '39 °C'],
            ]}
          />
          <Card title="OpenWrt">
            <Row title="WAN · 192.0.2.1" desc={'已重拨 ' + (state.redials ?? 0) + ' 次'}>
              <button
                onClick={() =>
                  change('模拟重拨完成', () => {
                    state.redials = (state.redials ?? 0) + 1;
                  })
                }
              >
                重新拨号
              </button>
            </Row>
            <Row title="网关运行时间" desc={state.reboot ? '刚刚重启' : '1 天'}>
              <button
                onClick={() =>
                  change('演示网关已重启', () => {
                    state.reboot = true;
                  })
                }
              >
                重启网关
              </button>
            </Row>
          </Card>
        </>
      )}
      {tab === '接口与 DHCP' && (
        <Card title="LAN">
          {toggle('DHCP 服务')}
          {setting('地址池', '192.0.2.10 – 192.0.2.99')}
          {devices.map((d) => (
            <Row key={d.ip} title={d.name} desc={d.ip + ' · ' + d.mac} />
          ))}
        </Card>
      )}
      {tab === '无线网络' && (
        <Card title={tab}>
          {toggle('2.4 GHz')}
          {toggle('5 GHz')}
          {setting('SSID', 'Demo Wi-Fi')}
          {setting('信道', '自动')}
        </Card>
      )}
      {tab === 'Tailscale' && (
        <Card title={tab}>
          {toggle('组网服务')}
          {toggle('发布子网路由', false)}
          {setting('节点名称', 'demo-gateway')}
        </Card>
      )}
      {tab === '自动恢复' && (
        <Card title={tab}>
          {toggle('断网自动恢复', false)}
          {setting('维护窗口', '00:00 – 07:00')}
          {setting('重试间隔', '60 秒')}
        </Card>
      )}
      {tab === '过滤规则' && rules('rules', [])}
      {tab === 'DNS 重写' && rules(tab, ['gallery.example.org → 192.0.2.102'])}
      {tab === '上游 DNS' && (
        <Card title={tab}>
          {setting('上游服务器', '192.0.2.2')}
          {toggle('DNS 缓存')}
          {toggle('安全搜索', false)}
        </Card>
      )}
      {tab === '解析状态' && (
        <Card title="ChinaDNS-NG">
          {toggle('解析服务')}
          {toggle('IPv6 解析')}
          <Stats
            rows={[
              ['域名数', '48'],
              ['命中率', '83%'],
              ['平均耗时', '6 ms'],
            ]}
          />
        </Card>
      )}
      {['国内 DNS', '可信 DNS', '域名分组'].includes(tab) &&
        rules(tab, [
          tab === '国内 DNS' ? '192.0.2.2' : tab === '可信 DNS' ? '192.0.2.3' : 'example.org → 可信 DNS',
        ])}
      {tab === '策略组与节点' && (
        <Card title="自动选择">
          {['节点 A', '节点 B'].map((name, i) => (
            <Row key={name} title={name} desc={(state.delay ?? 28) + i * 8 + ' ms'}>
              <button aria-pressed={state.node === name} onClick={() => save('node', name)}>
                {state.node === name ? '已选择' : '切换'}
              </button>
            </Row>
          ))}
          <Jump to="/proxy">全球流向</Jump>
        </Card>
      )}
      {tab === '运行配置与测速' && (
        <Card title={tab}>
          <select aria-label="运行模式" value={state.mode} onChange={(e) => save('mode', e.target.value)}>
            <option value="rule">规则分流</option>
            <option value="global">全局代理</option>
            <option value="direct">全部直连</option>
          </select>
          <button onClick={() => save('delay', 20 + Math.round(Math.random() * 14))}>测试延迟</button>
          <p>
            {state.node} · {state.delay ?? 28} ms
          </p>
        </Card>
      )}
      {tab === '订阅与配置' && rules(tab, ['模拟订阅 · example.org'])}
      {tab === '分流规则' && rules(tab, ['DOMAIN-SUFFIX,example.org,DIRECT', 'MATCH,自动选择'])}
      {tab === '防火墙' && (
        <Card title={tab}>
          {toggle('入站防护')}
          {toggle('拒绝 WAN 访问管理端')}
          {toggle('访客网络隔离')}
        </Card>
      )}
      {tab === '端口转发' && rules(tab, ['TCP 8080 → 192.0.2.102:80'])}
      {tab === '设备限速' && (
        <Card title={tab}>
          {devices.map((d) => (
            <Row key={d.ip} title={d.name} desc={d.ip}>
              <select
                aria-label={d.name + '限速'}
                value={state.limits[d.ip] ?? 0}
                onChange={(e) =>
                  change('已调整设备带宽', () => {
                    state.limits[d.ip] = Number(e.target.value);
                  })
                }
              >
                {[...new Set([0, 1, 5, 10, 50, state.limits[d.ip] ?? 0])].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + ' Mbps' : '不限速'}
                  </option>
                ))}
              </select>
            </Row>
          ))}
        </Card>
      )}
    </>
  );
}
