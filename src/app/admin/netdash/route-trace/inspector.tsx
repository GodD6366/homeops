'use client';

import { ArrowUpRight, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';

import s from '@/app/admin/netdash/route-trace/trace.module.css';

import type { RouteTraceResult } from '@/app/server/netdash-route-trace.server';

export type Panel = 'adguard' | 'chinadns' | 'nikki' | 'xiaomi';
export interface Selection {
  panel: Panel;
  hop?: string;
}

interface InspectorProps {
  result: RouteTraceResult;
  selection: Selection;
  path: string[];
  onClose: () => void;
  onPanel?: (id: Panel) => void;
  onDevice?: (ip: string) => void;
  onGroup: () => void;
}

const PANEL_NAMES: Record<Panel, string> = {
  adguard: 'AdGuard Home',
  chinadns: 'ChinaDNS-NG',
  nikki: 'Mihomo / Nikki 网关',
  xiaomi: '宽带直连 / OpenWrt',
};

const PANEL_ACTION_LABELS: Record<Panel, string> = {
  adguard: 'AdGuard Home',
  chinadns: 'ChinaDNS-NG',
  nikki: '代理与分流',
  xiaomi: '硬件与射频',
};

function isPointerOutside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right
    || event.clientY < rect.top || event.clientY > rect.bottom;
}

export default function Inspector({
  result,
  selection,
  path,
  onClose,
  onPanel,
  onDevice,
  onGroup,
}: InspectorProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { panel, hop } = selection;
  const { adguard, chinaDns } = result.dnsTopology ?? {};
  const health = result.evidence?.nodes.find(node => node.name === hop);
  const matches = result.evidence?.matches.filter(row => JSON.stringify(row.path) === JSON.stringify(path)) ?? [];
  const clients = [...new Set(matches.map(row => row.client).filter(Boolean))];
  const rules = [...new Set(matches.map(row => row.rule).filter(Boolean))];
  const ngAnswer = chinaDns?.answer;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();

    // 不支持原生 closedby="any" 的浏览器（如 Safari）回退到指针坐标外点关闭，且避免选字拖出误关。
    const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isPointerOutside(event, dialog);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isPointerOutside(event, dialog)) onClose();
      pressedOutside = false;
    };

    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
    }

    return () => {
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      }
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  const dialogAttrs = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      className={s.dialog}
      ref={ref}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      {...dialogAttrs}
    >
      <div className={s.dialogInner}>
        <header className={s.dialogHeader}>
          <span className={s.dialogEyebrow}>{result.domain}</span>
          <button
            type="button"
            className={s.dialogClose}
            onClick={onClose}
            aria-label="关闭节点详情"
            autoFocus
          >
            <X size={16} />
          </button>
        </header>

        <h1 id={titleId} className={s.dialogTitle}>{hop || PANEL_NAMES[panel]}</h1>

        <dl className={s.dialogGrid}>
          {panel === 'adguard' && (
            <>
              <dt>监听地址</dt>
              <dd className={s.monoText}>{adguard?.address ?? '未确认'}</dd>
              <dt>过滤检查</dt>
              <dd>{result.adguard || '未知'}</dd>
              <dt>查询日志</dt>
              <dd>
                {adguard?.cached
                  ? '命中 AdGuard Home 缓存'
                  : adguard?.forwardedToNg
                    ? '已实测转发至 ChinaDNS-NG'
                    : adguard?.observed
                      ? '已收到入口查询'
                      : '暂无匹配日志'}
              </dd>
              <dt>默认上游</dt>
              <dd>{adguard ? (adguard.defaultToNg ? '配置指向 ChinaDNS-NG' : '未指向当前 ChinaDNS-NG') : '未确认'}</dd>
              <dt>入口解析</dt>
              <dd className={s.monoText}>{result.addresses.join(' · ') || '未返回地址'}</dd>
              {result.cnames.length > 0 && (
                <>
                  <dt>入口 CNAME</dt>
                  <dd className={s.monoText}>{result.cnames.join(' → ')}</dd>
                </>
              )}
            </>
          )}

          {panel === 'chinadns' && (
            <>
              <dt>服务状态</dt>
              <dd className={s.monoText}>
                {chinaDns ? `${chinaDns.listen} · ${chinaDns.running ? '运行中' : '未运行'}` : '未确认'}
              </dd>
              <dt>规则推断</dt>
              <dd>{result.dnsRule || '未知'}</dd>
              {result.directRule === 'chn' && (
                <>
                  <dt>分流结论</dt>
                  <dd>国内直连（未检测到 Fake-IP 或 Mihomo 命中，已跳过主动出口探测）</dd>
                </>
              )}
              <dt>chn 上游</dt>
              <dd className={s.monoText}>{chinaDns?.china.join(' · ') || '未读取'}</dd>
              <dt>trust 上游</dt>
              <dd className={s.monoText}>{chinaDns?.trust.join(' · ') || '未读取'}</dd>
              {chinaDns?.mihomoDns && (
                <>
                  <dt>Mihomo DNS</dt>
                  <dd className={s.monoText}>{chinaDns.mihomoDns}</dd>
                </>
              )}
              {ngAnswer && ngAnswer.cnames.length > 0 && (
                <>
                  <dt>CNAME</dt>
                  <dd className={s.monoText}>{ngAnswer.cnames.join(' → ')}</dd>
                </>
              )}
              <dt>直查 IPv4</dt>
              <dd className={s.monoText}>{ngAnswer?.addresses.join(' · ') || '未取得应答'}</dd>
              {ngAnswer?.ipv6Addresses && ngAnswer.ipv6Addresses.length > 0 && (
                <>
                  <dt>直查 IPv6</dt>
                  <dd className={s.monoText}>{ngAnswer.ipv6Addresses.join(' · ')}</dd>
                </>
              )}
              <dt>核验说明</dt>
              <dd>绕过 AdGuard Home 直接查询运行中的 ChinaDNS-NG，可能命中 NG 自身缓存，未确认实际上游。</dd>
            </>
          )}

          {panel === 'xiaomi' && (
            <>
              <dt>宽带接口</dt>
              <dd className={s.monoText}>
                {result.direct?.wan || (result.directRule === 'chn' ? '宽带直连（国内规则，跳过探测）' : '未确认直连')}
              </dd>
              {result.direct?.wanAddress && (
                <>
                  <dt>WAN 地址</dt>
                  <dd className={s.monoText}>{result.direct.wanAddress}（接口分配地址）</dd>
                </>
              )}
              {result.direct && (
                <>
                  <dt>TLS 握手</dt>
                  <dd className={s.monoText}>{result.direct.tlsMs} ms</dd>
                </>
              )}
              {result.probe && (
                <>
                  <dt>主动探测</dt>
                  <dd>尝试 {result.probe.attempts} 个地址 · {result.probe.reason || '已匹配同一 TCP 连接与默认路由'}</dd>
                </>
              )}
              {result.direct?.viaTun && (
                <>
                  <dt>本机 TUN</dt>
                  <dd>核对新增连接与关闭时间，再匹配外层连接的源地址、端口和目标。</dd>
                </>
              )}
              <dt>连接目标</dt>
              <dd className={s.monoText}>
                {result.direct
                  ? `${result.direct.address}:443 · TLS 握手成功`
                  : result.directRule === 'chn'
                    ? '未命中 gfwlist → 默认 chn，按规则直连'
                    : '无匹配证据'}
              </dd>
              <dt>防火墙推断</dt>
              <dd className={s.monoText}>{result.routes.join('\n') || '未知'}</dd>
            </>
          )}

          {panel === 'nikki' && (
            <>
              {result.proxyProbe && (
                <>
                  <dt>取证来源</dt>
                  <dd>通过路由器混合端口主动验证 Fake-IP，已匹配探测连接的域名、源地址与端口。</dd>
                </>
              )}
              <dt>实际路径</dt>
              <dd className={s.monoText}>{path.join(' → ') || '未观测到活跃连接'}</dd>
              <dt>命中规则</dt>
              <dd className={s.monoText}>{rules.join(' · ') || '未获取到同链连接规则'}</dd>
              <dt>托管规则</dt>
              <dd className={s.monoText}>{result.managed || '无'}</dd>
              {hop && (
                <>
                  <dt>节点状态</dt>
                  <dd>
                    {health?.alive == null
                      ? '未知'
                      : health.alive
                        ? '控制器报告可用'
                        : '控制器报告不可用'}
                  </dd>
                  <dt>最近测速</dt>
                  <dd className={s.monoText}>
                    {health?.delay
                      ? `${health.delay} ms · ${health.checkedAt ? new Date(health.checkedAt).toLocaleString('zh-CN') : '时间未知'}`
                      : '暂无有效测速记录'}
                  </dd>
                </>
              )}
              {clients.length > 0 && (
                <>
                  <dt>来源设备</dt>
                  <dd>
                    <div className={s.dialogClients}>
                      {clients.map(ip => (
                        onDevice ? (
                          <button
                            key={ip}
                            type="button"
                            className={s.dialogClientBtn}
                            onClick={() => {
                              onClose();
                              onDevice(ip);
                            }}
                          >
                            {ip}
                            <ArrowUpRight size={13} />
                          </button>
                        ) : (
                          <span key={ip} className={s.monoText}>{ip}</span>
                        )
                      ))}
                    </div>
                  </dd>
                </>
              )}
            </>
          )}
        </dl>

        <footer className={s.dialogFooter}>
          {panel === 'nikki' && (
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              onClick={() => {
                onClose();
                onGroup();
              }}
            >
              定位到策略组
            </button>
          )}
          {onPanel && (
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              onClick={() => {
                onClose();
                onPanel(panel);
              }}
            >
              打开 {PANEL_ACTION_LABELS[panel]}
              <ArrowUpRight size={13} />
            </button>
          )}
          <button type="button" className="u5-btn u5-btn-primary" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </dialog>
  );
}
