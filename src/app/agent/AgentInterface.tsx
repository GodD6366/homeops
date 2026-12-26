'use client';

import { useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clipboard,
  ExternalLink,
  FileJson2,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';

import type { ApiTokenSummaryDto } from '@/app/server/mcp-token.server';
import {
  HOMEOPS_MCP_TOKEN_NAME,
  MCP_DEFAULT_FULL_SCOPES,
  MCP_READONLY_SCOPES,
  OPENCLAW_MCP_SCOPES,
  TOKEN_SCOPE_GROUPS,
  type TokenScope,
} from '@/app/types/token-scopes.type';

import styles from './agent-interface.module.css';

type ClientTab = 'codex' | 'claude' | 'openclaw' | 'generic';
type ScopePreset = 'full' | 'recommended' | 'readonly' | 'custom';

const CLIENT_TABS: readonly { key: ClientTab; label: string }[] = [
  { key: 'codex', label: 'Codex' },
  { key: 'claude', label: 'Claude Code' },
  { key: 'openclaw', label: 'OpenClaw' },
  { key: 'generic', label: '通用 HTTP' },
];

const PRESET_OPTIONS: readonly { key: ScopePreset; label: string; description: string }[] = [
  { key: 'full', label: '完全访问', description: '全部读写与管理权限（*），自动覆盖后续新增能力' },
  { key: 'recommended', label: '推荐', description: '首页服务目录可写，其余业务只读，无凭据与路由写入' },
  { key: 'readonly', label: '只读', description: `全部只读查询（${MCP_READONLY_SCOPES.length} 项），零写操作` },
  { key: 'custom', label: '自定义', description: '按业务域精细选择需要的读写权限' },
];

async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    const copied = document.execCommand('copy');
    if (!copied) throw new Error('clipboard unavailable');
  } finally {
    textarea.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

function CopyButton({ value, label = '复制', subject }: { value: string; label?: string; subject: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = useRef<number | null>(null);

  async function handleCopy() {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    try {
      await copyText(value);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
      timerRef.current = null;
    }, 2000);
  }

  return (
    <span className={styles.copyWrap}>
      <button
        type="button"
        className={`u5-btn u5-btn-secondary ${status === 'copied' ? styles.copyCopied : status === 'failed' ? styles.copyFailed : ''}`}
        aria-label={`${label}${subject}`}
        onClick={() => void handleCopy()}
      >
        {status === 'copied' ? <Check size={12} aria-hidden="true" /> : <Clipboard size={12} aria-hidden="true" />}
        <span>{status === 'copied' ? '已复制' : status === 'failed' ? '复制失败' : label}</span>
      </button>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {status === 'copied' ? `已复制${subject}` : status === 'failed' ? `复制${subject}失败` : ''}
      </span>
    </span>
  );
}

function CodeCard({
  title,
  code,
  note,
  language = 'shell',
}: {
  title: string;
  code: string;
  note?: string;
  language?: string;
}) {
  return (
    <div className={styles.codeCard}>
      <div className={styles.codeHead}>
        <span className={styles.codeTitle}>{title}</span>
        <span className={styles.codeMeta}>{language}</span>
        <CopyButton value={code} subject={title} />
      </div>
      <pre tabIndex={0}><code>{code}</code></pre>
      {note ? <p className={styles.codeNote}>{note}</p> : null}
    </div>
  );
}

function formatDateTime(timestamp: number | null): string {
  if (!timestamp) return '尚未使用';
  const date = new Date(timestamp + 8 * 60 * 60 * 1000);
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

interface IssuedTokenBanner {
  id: number;
  name: string;
  token: string;
  prefix: string;
  scopes: string[];
  isFullAccess: boolean;
}

interface AgentInterfaceProps {
  origin: string;
  mcpProtocolVersion: string;
  toolCount: number;
  canManageToken: boolean;
  canIssueFullAccess: boolean;
  callerScopes: string[];
  initialTokens: ApiTokenSummaryDto[];
}

export default function AgentInterface({
  origin,
  mcpProtocolVersion,
  toolCount,
  canManageToken,
  canIssueFullAccess,
  callerScopes,
  initialTokens,
}: AgentInterfaceProps) {
  const formTitleId = useId();
  const tokenNameId = useId();
  const scopeHelpId = useId();
  const tabBaseId = useId();

  const endpointUrl = `${origin}/api/v1/mcp`;
  const callerAllowedSet = useMemo(() => new Set(callerScopes), [callerScopes]);

  const initialPreset: ScopePreset = canIssueFullAccess ? 'full' : 'custom';
  const initialCustomScopes = useMemo<TokenScope[]>(() => {
    if (canIssueFullAccess) return [...OPENCLAW_MCP_SCOPES];
    return TOKEN_SCOPE_GROUPS
      .flatMap((group) => group.items.map((item) => item.scope))
      .filter((scope) => callerAllowedSet.has(scope));
  }, [callerAllowedSet, canIssueFullAccess]);

  const [clientTab, setClientTab] = useState<ClientTab>('codex');
  const [tokenName, setTokenName] = useState<string>(HOMEOPS_MCP_TOKEN_NAME);
  const [preset, setPreset] = useState<ScopePreset>(initialPreset);
  const [selectedScopes, setSelectedScopes] = useState<TokenScope[]>(initialCustomScopes);
  const [tokens, setTokens] = useState<ApiTokenSummaryDto[]>(initialTokens);
  const [issued, setIssued] = useState<IssuedTokenBanner | null>(null);
  const [busyAction, setBusyAction] = useState<'create' | number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const effectiveScopes = useMemo<TokenScope[]>(() => {
    if (preset === 'full') return [...MCP_DEFAULT_FULL_SCOPES];
    if (preset === 'recommended') return [...OPENCLAW_MCP_SCOPES];
    if (preset === 'readonly') return [...MCP_READONLY_SCOPES];
    return selectedScopes;
  }, [preset, selectedScopes]);

  const isFullSelected = effectiveScopes.includes('*');

  function canSelectScope(scope: TokenScope): boolean {
    return canIssueFullAccess || callerAllowedSet.has(scope);
  }

  function isPresetDisabled(key: ScopePreset): boolean {
    if (key === 'full') return !canIssueFullAccess;
    if (key === 'recommended') return OPENCLAW_MCP_SCOPES.some((scope) => !canSelectScope(scope));
    if (key === 'readonly') return MCP_READONLY_SCOPES.some((scope) => !canSelectScope(scope));
    return false;
  }

  function applyPreset(nextPreset: ScopePreset) {
    setErrorMessage(null);
    setPreset(nextPreset);
    if (nextPreset === 'recommended') {
      setSelectedScopes([...OPENCLAW_MCP_SCOPES].filter(canSelectScope));
    } else if (nextPreset === 'readonly') {
      setSelectedScopes([...MCP_READONLY_SCOPES].filter(canSelectScope));
    }
  }

  function toggleScope(scope: TokenScope) {
    if (!canSelectScope(scope)) return;
    setErrorMessage(null);
    const base = preset === 'full'
      ? TOKEN_SCOPE_GROUPS.flatMap((group) => group.items.map((item) => item.scope)).filter(canSelectScope)
      : [...effectiveScopes];
    const next = base.includes(scope)
      ? base.filter((item) => item !== scope)
      : [...base, scope];
    setPreset('custom');
    setSelectedScopes(next);
  }

  async function refreshTokens() {
    const response = await fetch('/api/v1/agent/token', { cache: 'no-store' });
    const payload = await response.json().catch(() => null);
    if (response.ok && Array.isArray(payload?.data?.tokens)) {
      setTokens(payload.data.tokens as ApiTokenSummaryDto[]);
    }
  }

  async function handleIssueToken(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedName = tokenName.trim() || HOMEOPS_MCP_TOKEN_NAME;
    if (effectiveScopes.length === 0) {
      setErrorMessage('至少保留一个权限 scope，或切回全权限 (*)。');
      return;
    }

    setBusyAction('create');
    try {
      const response = await fetch('/api/v1/agent/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          scopes: effectiveScopes,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? `签发失败（HTTP ${response.status}）`);
      }
      const data = payload.data as IssuedTokenBanner;
      setIssued(data);
      setStatusMessage(`已签发 MCP Token「${data.name}」${data.isFullAccess ? '（全权限 *）' : `（${data.scopes.length} 项 scope）`}。`);
      await refreshTokens();
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : '签发失败');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRevokeToken(id: number, name: string) {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction(id);
    try {
      const response = await fetch(`/api/v1/agent/token?id=${encodeURIComponent(String(id))}`, {
        method: 'DELETE',
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? `吊销失败（HTTP ${response.status}）`);
      }
      if (issued?.id === id) setIssued(null);
      setStatusMessage(`已吊销 Token「${name}」，其对应 MCP/CLI 访问立即失效。`);
      await refreshTokens();
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : '吊销失败');
    } finally {
      setBusyAction(null);
    }
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const index = CLIENT_TABS.findIndex((item) => item.key === clientTab);
    if (index === -1) return;
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % CLIENT_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + CLIENT_TABS.length) % CLIENT_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = CLIENT_TABS.length - 1;
    else return;

    event.preventDefault();
    const nextTab = CLIENT_TABS[nextIndex];
    setClientTab(nextTab.key);
    const nextButton = document.getElementById(`${tabBaseId}-tab-${nextTab.key}`);
    nextButton?.focus();
  }

  const clientSnippet = useMemo(() => {
    if (clientTab === 'codex') {
      return {
        language: 'shell',
        code: `export HOMEOPS_API_TOKEN="<刚才签发的 Token>"\ncodex mcp add homeops --url ${endpointUrl} \\\n  --bearer-token-env-var HOMEOPS_API_TOKEN`,
        note: 'Codex 从 HOMEOPS_API_TOKEN 环境变量读取 Bearer Token；新开会话后即可自动发现全部授权工具。',
      };
    }
    if (clientTab === 'claude') {
      return {
        language: 'shell',
        code: `claude mcp add --transport http homeops ${endpointUrl} \\\n  --header "Authorization: Bearer <刚才签发的 Token>"`,
        note: '支持 Streamable HTTP；如需多项目复用，可写入 .mcp.json 或 ~/.claude.json。',
      };
    }
    if (clientTab === 'openclaw') {
      return {
        language: 'json',
        code: JSON.stringify({
          mcp: {
            servers: {
              homeops: {
                url: endpointUrl,
                transport: 'streamable-http',
                headers: { Authorization: 'Bearer ${HOMEOPS_MCP_API_TOKEN}' },
              },
            },
          },
        }, null, 2),
        note: '合并到 ~/.openclaw/openclaw.json，并在 ~/.openclaw/.env 中设置 HOMEOPS_MCP_API_TOKEN（权限 0600）。',
      };
    }
    return {
      language: 'json',
      code: JSON.stringify({
        mcpServers: {
          homeops: {
            type: 'http',
            url: endpointUrl,
            headers: { Authorization: 'Bearer <TOKEN>' },
          },
        },
      }, null, 2),
      note: '任意支持 MCP Streamable HTTP（2026-07-28 或 2025/2024 旧版握手）的客户端均可直接接入；匿名请求会被 401 拒绝。',
    };
  }, [clientTab, endpointUrl]);

  const discoverCurl = useMemo(
    () => `curl -fsS -X POST ${endpointUrl} \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer <TOKEN>' \\
  -H 'MCP-Protocol-Version: ${mcpProtocolVersion}' \\
  -H 'Mcp-Method: server/discover' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"${mcpProtocolVersion}","io.modelcontextprotocol/clientCapabilities":{}}}}'`,
    [endpointUrl, mcpProtocolVersion],
  );

  const schemaCurl = useMemo(
    () => `curl -fsS ${origin}/api/v1/capabilities \\
  -H 'Authorization: Bearer <TOKEN>'`,
    [origin],
  );

  const activePresetMeta = PRESET_OPTIONS.find((item) => item.key === preset);

  return (
    <div className={styles.page}>
      <section className={`u5-panel ${styles.overview}`} aria-label="协议概览">
        <div className={styles.overviewTop}>
          <span className="u5-sec-title">统一 Streamable HTTP 接入端点</span>
          <div className={styles.badgeRow}>
            <span className={`u5-badge u5-mono ${styles.badgeBlue}`}>MCP {mcpProtocolVersion}</span>
            <span className={`u5-badge ${styles.badgeMuted}`}>兼容 2025 / 2024 旧版与 homeops CLI</span>
          </div>
        </div>

        <p className={styles.lede}>
          已支持最新 <code>{mcpProtocolVersion}</code> 无状态发现（<code>server/discover</code>），同时兼容旧版 <code>initialize</code> 握手与 CLI 能力调用；所有工具发现、参数 schema 与执行权限均由 Token scope 实时门控。
        </p>

        <div className={`u5-tile-soft ${styles.endpointBar}`}>
          <span className={styles.endpointLabel}>MCP ENDPOINT</span>
          <code>{endpointUrl}</code>
          <CopyButton value={endpointUrl} label="复制端点" subject=" MCP 端点地址" />
        </div>

        <div className={styles.factsGrid}>
          <div className={`u5-tile-soft ${styles.factTile}`}>
            <span>协议版本</span>
            <strong className="u5-mono">{mcpProtocolVersion}</strong>
          </div>
          <div className={`u5-tile-soft ${styles.factTile}`}>
            <span>注册能力</span>
            <strong className="u5-mono">{toolCount}</strong>
          </div>
          <div className={`u5-tile-soft ${styles.factTile}`}>
            <span>活跃 Token</span>
            <strong className="u5-mono">{tokens.length}</strong>
          </div>
        </div>
      </section>

      <div className={styles.layout}>
        <section className={styles.main} aria-label="MCP 接入步骤">
          {/* Step 01: 签发 MCP Token */}
          <article className={`u5-panel ${styles.stepPanel}`}>
            <div className={styles.stepHead}>
              <h2 id={formTitleId} className="u5-sec-title">签发 MCP Token</h2>
            </div>
            <p className={styles.stepDesc}>
              MCP 端点拒绝匿名访问。默认授予全权限（<code>*</code>）以便即插即用；也可以在签发前选择受限预设或自定义 scope。已有旧 Token 保持原权限，绝不自动提权。
            </p>

            {!canManageToken ? (
              <div className="u5-alert u5-alert-warn" role="note">
                <div className={styles.bannerInner}>
                  <ShieldAlert size={15} aria-hidden="true" />
                  <span>当前账号缺少 <code>admin:tokens</code> 权限，无法签发或吊销 Token；请联系 OWNER 操作。</span>
                </div>
              </div>
            ) : (
              <form className={styles.tokenForm} aria-labelledby={formTitleId} onSubmit={(e) => void handleIssueToken(e)}>
                <div className={styles.fieldRow}>
                  <label htmlFor={tokenNameId} className={styles.fieldLabel}>
                    Token 名称
                  </label>
                  <input
                    id={tokenNameId}
                    name="tokenName"
                    type="text"
                    maxLength={60}
                    autoComplete="off"
                    spellCheck={false}
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                    className="u5-input u5-mono"
                    placeholder={HOMEOPS_MCP_TOKEN_NAME}
                  />
                </div>

                <fieldset className={styles.fieldset} aria-describedby={scopeHelpId}>
                  <legend className={styles.legend}>权限预设</legend>
                  <div className={styles.presetBar}>
                    <div className={`u5-capsule-seg ${styles.presetSeg}`} role="radiogroup" aria-label="权限预设">
                      {PRESET_OPTIONS.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          role="radio"
                          aria-checked={preset === item.key}
                          disabled={isPresetDisabled(item.key)}
                          className={preset === item.key ? 'on' : undefined}
                          onClick={() => applyPreset(item.key)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    {activePresetMeta && (
                      <span className={styles.presetSummary}>{activePresetMeta.description}</span>
                    )}
                  </div>
                  <p id={scopeHelpId} className={styles.fieldHint}>
                    危险写操作即使拥有全权限，仍必须经服务端校验 <code>confirm=&quot;CONFIRM&quot;</code>。
                  </p>

                  {isFullSelected ? (
                    <div className="u5-alert u5-alert-warn" role="note">
                      <div className={styles.bannerInner}>
                        <AlertTriangle size={15} aria-hidden="true" />
                        <div>
                          <strong>当前将签发全权限 Token（scope: <code>*</code>）</strong>
                          <p>拥有全部业务与系统管理接口权限，请仅保存在受信任的本机环境中，或切换上方预设缩小权限。</p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="u5-alert u5-alert-ok" role="note">
                      <div className={styles.bannerInner}>
                        <ShieldCheck size={15} aria-hidden="true" />
                        <div>
                          <strong>已缩小权限：共 {effectiveScopes.length} 项 scope</strong>
                          <p>仅暴露并放行所选 scope 对应的 MCP 工具与能力接口，超出范围的工具不可见且无法调用。</p>
                        </div>
                      </div>
                    </div>
                  )}

                  {preset !== 'full' ? (
                    <div className={styles.scopeGroups}>
                      {TOKEN_SCOPE_GROUPS.map((group) => (
                        <div key={group.id} className={`u5-tile-soft ${styles.scopeGroup}`}>
                          <div className={styles.scopeGroupHead}>
                            <strong>{group.label}</strong>
                            <span>{group.description}</span>
                          </div>
                          <div className={styles.scopeList}>
                            {group.items.map((item) => {
                              const allowed = canSelectScope(item.scope);
                              const checked = effectiveScopes.includes(item.scope);
                              const checkId = `${tabBaseId}-scope-${item.scope.replace(/:/g, '-')}`;
                              return (
                                <label
                                  key={item.scope}
                                  htmlFor={checkId}
                                  className={styles.scopeCheck}
                                  data-disabled={allowed ? undefined : 'true'}
                                >
                                  <input
                                    id={checkId}
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!allowed}
                                    onChange={() => toggleScope(item.scope)}
                                  />
                                  <span className={styles.scopeText}>
                                    <code>{item.scope}</code>
                                    <small>{item.label}{item.write ? '（写）' : '（读）'}</small>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </fieldset>

                <div className={styles.submitRow}>
                  <button type="submit" className="u5-btn u5-btn-primary" disabled={busyAction !== null}>
                    {busyAction === 'create'
                      ? '签发中…'
                      : isFullSelected
                        ? '签发全权限 MCP Token'
                        : `签发受限 MCP Token（${effectiveScopes.length} 项）`}
                  </button>
                  <span className={styles.submitHint}>不会修改或提权已有旧 Token；明文仅展示一次</span>
                </div>

                {errorMessage ? <div className="u5-alert u5-alert-bad" role="alert">{errorMessage}</div> : null}
                {statusMessage ? <div className="u5-alert u5-alert-ok" role="status">{statusMessage}</div> : null}

                {issued ? (
                  <div className={styles.issuedBox} role="status" aria-live="polite">
                    <div className={styles.issuedHead}>
                      <strong>新签发 Token：{issued.name}</strong>
                      <span className={`u5-badge u5-mono ${issued.isFullAccess ? styles.badgeWarn : styles.badgeBlue}`}>
                        {issued.isFullAccess ? '全权限 (*)' : `${issued.scopes.length} 项 scope`}
                      </span>
                    </div>
                    <div className={styles.secretRow}>
                      <code>{issued.token}</code>
                      <CopyButton value={issued.token} label="复制 Token" subject="新签发的 MCP Token" />
                    </div>
                    <p className={styles.tokenNote}>
                      明文仅此一次可见，数据库只保存 SHA-256 哈希。关闭或刷新页面后无法找回，只能吊销后重新签发。
                    </p>
                  </div>
                ) : null}

                <div className={styles.tokenListSection}>
                  <div className={styles.tokenListHead}>
                    <h3 className="u5-sec-title">活跃 Token（{tokens.length}）</h3>
                    <span>旧 Token 保留原 scope，绝不自动提权</span>
                  </div>
                  {tokens.length === 0 ? (
                    <p className={styles.emptyTokens}>暂无活跃 API Token，点击上方按钮签发第一个 MCP Token。</p>
                  ) : (
                    <div className={styles.tableWrap}>
                      <table className="u5-table">
                        <thead>
                          <tr>
                            <th>名称与前缀</th>
                            <th>权限等级</th>
                            <th>授权范围</th>
                            <th>时间</th>
                            <th className={styles.actionsCol}>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tokens.map((item) => (
                            <tr key={item.id}>
                              <td>
                                <div className={styles.tokenCellName}>
                                  <strong>{item.name}</strong>
                                  <code className={styles.tokenPrefix}>{item.prefix}…</code>
                                </div>
                              </td>
                              <td>
                                <span className={`u5-badge u5-mono ${item.isFullAccess ? styles.badgeWarn : styles.badgeBlue}`}>
                                  {item.isFullAccess ? '全权限 (*)' : `限定 ${item.scopes.length} 项`}
                                </span>
                              </td>
                              <td className={styles.tokenScopesCell}>
                                {item.isFullAccess ? '全部能力读写与管理权限 (*)' : item.scopes.join(', ')}
                              </td>
                              <td className={`u5-mono ${styles.tokenTimeCell}`}>
                                <div>创建 {formatDateTime(item.createdAt)}</div>
                                <div>使用 {formatDateTime(item.lastUsedAt)}</div>
                              </td>
                              <td className={styles.actionsCol}>
                                <button
                                  type="button"
                                  className="u5-btn u5-btn-danger"
                                  disabled={busyAction !== null}
                                  aria-label={`吊销 Token ${item.name}`}
                                  onClick={() => void handleRevokeToken(item.id, item.name)}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                  <span>{busyAction === item.id ? '吊销中…' : '吊销'}</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </form>
            )}
          </article>

          {/* Step 02: 写入 MCP 客户端配置 */}
          <article className={`u5-panel ${styles.stepPanel}`}>
            <div className={styles.stepHead}>
              <h2 className="u5-sec-title">写入 MCP 客户端配置</h2>
            </div>
            <p className={styles.stepDesc}>
              无需安装本地包或 clone 仓库，将统一 Streamable HTTP 端点与 Bearer Token 填入客户端配置并重开会话即可生效。
            </p>

            <div className={styles.tabBar}>
              <div
                className="u5-capsule-seg"
                role="tablist"
                aria-label="MCP 客户端配置示例"
                onKeyDown={handleTabKeyDown}
              >
                {CLIENT_TABS.map((item) => {
                  const selected = clientTab === item.key;
                  return (
                    <button
                      key={item.key}
                      id={`${tabBaseId}-tab-${item.key}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      className={selected ? 'on' : undefined}
                      onClick={() => setClientTab(item.key)}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              role="tabpanel"
              aria-labelledby={`${tabBaseId}-tab-${clientTab}`}
              className={styles.tabPanel}
            >
              <CodeCard
                title={`${CLIENT_TABS.find((t) => t.key === clientTab)?.label ?? 'MCP'} 配置`}
                language={clientSnippet.language}
                code={clientSnippet.code}
                note={clientSnippet.note}
              />
            </div>
          </article>

          {/* Step 03: 验证新版协议握手与工具发现 */}
          <article className={`u5-panel ${styles.stepPanel}`}>
            <div className={styles.stepHead}>
              <h2 className="u5-sec-title">验证 {mcpProtocolVersion} 发现握手与按权限 Schema</h2>
            </div>
            <p className={styles.stepDesc}>
              新版 MCP <code>{mcpProtocolVersion}</code> 使用 <code>server/discover</code> 无状态发现取代旧连接握手；同时继续兼容旧版客户端的 <code>initialize</code> 与 <code>homeops</code> CLI 调用。
            </p>
            <CodeCard
              title={`验证 MCP ${mcpProtocolVersion} server/discover`}
              language="shell"
              code={discoverCurl}
              note={`期望返回 supportedVersions: ["${mcpProtocolVersion}"]、capabilities 与 instructions；未带 Token 时返回 HTTP 401。`}
            />
            <CodeCard
              title="按 Token 权限拉取机器工具 Schema"
              language="shell"
              code={schemaCurl}
              note="也可以在 MCP 会话内调用 homeops_describe 或读取资源 homeops://capabilities，返回与当前 Token scope 一致的完整参数 schema。"
            />
          </article>
        </section>

        <aside className={styles.side}>
          <section className={`u5-panel ${styles.sideCard}`}>
            <h3 className="u5-sec-title">机器契约与工具 Schema</h3>
            <p>
              机器与 Agent 统一使用实时按权限过滤的工具 schema 与公开 OpenAPI JSON：
            </p>
            <ul className={styles.schemaLinks}>
              <li>
                <code>GET /api/v1/capabilities</code>
                <span>按 Token scope 过滤的完整工具 JSON Schema（需认证）</span>
              </li>
              <li>
                <code>homeops://capabilities</code>
                <span>MCP Resource 形式的能力清单（与当前 Token 权限同步）</span>
              </li>
              <li>
                <a href="/api/v1/public/openapi.json" target="_blank" rel="noreferrer">
                  <FileJson2 size={12} aria-hidden="true" />
                  <span>/api/v1/public/openapi.json</span>
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
                <span>公开接口 OpenAPI 3.1 机器 JSON（匿名可读）</span>
              </li>
            </ul>
          </section>

          <section className={`u5-panel ${styles.sideCard}`}>
            <h3 className="u5-sec-title">安全边界</h3>
            <p>
              匿名请求直接 401 拒绝；显式携带 Bearer Token 时严格按该 Token scope 鉴权（不受浏览器 OWNER 会话影响），未带 Bearer 时仅接受 OWNER 会话；破坏性操作在服务端强制校验 <code>confirm=&quot;CONFIRM&quot;</code>。
            </p>
            <div className={styles.sideMeta}>
              <KeyRound size={13} aria-hidden="true" />
              <span>Bearer Token + Scope Gate</span>
              <span className={`u5-badge u5-mono ${styles.badgeOk} ${styles.sideMetaBadge}`}>ENFORCED</span>
            </div>
            <a className={styles.sideLink} href="/admin/security/tokens">
              管理全部 API Token <ExternalLink size={11} aria-hidden="true" />
            </a>
          </section>

          <section className={`u5-panel ${styles.sideCard}`}>
            <div className={styles.sideNoteTitle}>
              <Check size={14} aria-hidden="true" />
              <h3 className="u5-sec-title">兼容旧版 MCP 与 CLI</h3>
            </div>
            <p>
              已有使用 MCP 2025/2024 旧协议的客户端与 <code>homeops</code> CLI / Skill 仍可正常调用，旧 Token 维持原 scope 不受影响。
            </p>
            <a className={styles.sideLink} href="/install/homeops.md" target="_blank" rel="noreferrer">
              查看 CLI / Skill 兼容安装文档 <ExternalLink size={11} aria-hidden="true" />
            </a>
          </section>
        </aside>
      </div>

      <footer className={`u5-tile-soft ${styles.footer}`}>
        <span className={`u5-badge u5-mono ${styles.badgeWarn}`}>PROTOCOL</span>
        <p>
          端点 <code>/api/v1/mcp</code> 运行官方 TypeScript SDK v2（<code>@modelcontextprotocol/server</code>），原生提供 <code>{mcpProtocolVersion}</code> 并内置旧版无状态回退；<code>/api/v1/mcp/home</code> 同步升级。
        </p>
        <Terminal size={14} aria-hidden="true" />
      </footer>
    </div>
  );
}
