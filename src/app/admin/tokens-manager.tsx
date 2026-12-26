'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, Check, Clipboard, ExternalLink, ShieldCheck } from 'lucide-react';

import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import {
  HOMEOPS_MCP_TOKEN_NAME,
  isFullAccessScopes,
  MCP_DEFAULT_FULL_SCOPES,
  MCP_READONLY_SCOPES,
  OPENCLAW_MCP_SCOPES,
  TOKEN_SCOPE_GROUPS,
  type TokenScope,
} from '@/app/types/token-scopes.type';

interface ApiToken {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  isFullAccess?: boolean;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
}

interface CreatedSecret {
  label: string;
  token: string;
  scopes?: string[];
}

type ScopeMode = 'full' | 'recommended' | 'readonly' | 'custom';

function sameScopeSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((item) => set.has(item));
}

export default function TokensManager() {
  const tokenNameId = useId();
  const scopePrefixId = useId();

  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [callerCanIssueFullAccess, setCallerCanIssueFullAccess] = useState(true);
  const [callerScopes, setCallerScopes] = useState<string[]>(['*']);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createdSecret, setCreatedSecret] = useState<CreatedSecret | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [name, setName] = useState<string>(HOMEOPS_MCP_TOKEN_NAME);
  const [scopes, setScopes] = useState<TokenScope[]>([...MCP_DEFAULT_FULL_SCOPES]);
  const [submitting, setSubmitting] = useState(false);

  const callerScopeSet = useMemo(() => new Set(callerScopes), [callerScopes]);
  const isFullSelected = isFullAccessScopes(scopes);

  const canUseScope = useCallback(
    (scope: TokenScope) => callerCanIssueFullAccess || callerScopeSet.has(scope),
    [callerCanIssueFullAccess, callerScopeSet],
  );

  const recommendedScopes = useMemo(
    () => [...OPENCLAW_MCP_SCOPES].filter(canUseScope),
    [canUseScope],
  );
  const readonlyScopes = useMemo(
    () => [...MCP_READONLY_SCOPES].filter(canUseScope),
    [canUseScope],
  );

  const scopeMode: ScopeMode = useMemo(() => {
    if (isFullSelected) return 'full';
    if (recommendedScopes.length > 0 && sameScopeSet(scopes, recommendedScopes)) return 'recommended';
    if (readonlyScopes.length > 0 && sameScopeSet(scopes, readonlyScopes)) return 'readonly';
    return 'custom';
  }, [isFullSelected, readonlyScopes, recommendedScopes, scopes]);

  const load = useCallback(async () => {
    try {
      const tokenRes = await fetch('/api/v1/admin/security/tokens', { cache: 'no-store' });
      const tokenJson = await tokenRes.json().catch(() => null);
      if (!tokenRes.ok) throw new Error(tokenJson?.error?.message ?? '读取失败');
      setTokens(tokenJson.data.tokens ?? []);
      if (typeof tokenJson.data.callerCanIssueFullAccess === 'boolean') {
        setCallerCanIssueFullAccess(tokenJson.data.callerCanIssueFullAccess);
        if (!tokenJson.data.callerCanIssueFullAccess) {
          const allowed = Array.isArray(tokenJson.data.callerScopes) ? tokenJson.data.callerScopes as string[] : [];
          setCallerScopes(allowed);
          setScopes((prev) => (prev.includes('*') ? allowed.filter((item): item is TokenScope => item !== '*') : prev));
        }
      }
      if (Array.isArray(tokenJson.data.callerScopes)) {
        setCallerScopes(tokenJson.data.callerScopes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取失败');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 数据加载（异步 setState）
    void load();
  }, [load]);

  function applyScopeMode(mode: ScopeMode) {
    setError('');
    if (mode === 'full') {
      if (!callerCanIssueFullAccess) return;
      setScopes(['*']);
      return;
    }
    if (mode === 'recommended') {
      setScopes(recommendedScopes);
      return;
    }
    if (mode === 'readonly') {
      setScopes(readonlyScopes);
      return;
    }
    if (isFullSelected) {
      setScopes(recommendedScopes);
    }
  }

  function toggleSingleScope(scope: TokenScope) {
    if (!canUseScope(scope)) return;
    setError('');
    const current = isFullSelected
      ? TOKEN_SCOPE_GROUPS.flatMap((group) => group.items.map((item) => item.scope)).filter(canUseScope)
      : scopes;
    const next = current.includes(scope)
      ? current.filter((item) => item !== scope)
      : [...current, scope];
    setScopes(next);
  }

  async function createToken(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setCreatedSecret(null);

    if (!name.trim()) {
      setError('请填写 Token 名称');
      return;
    }
    if (scopes.length === 0) {
      setError('至少选择一个权限 scope');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/admin/security/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), scopes }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(json?.error?.message ?? '创建失败');
      setCreatedSecret({
        label: `API Token「${json.data.name}」`,
        token: json.data.token,
        scopes: json.data.scopes,
      });
      setCopiedSecret(false);
      setNotice(`已签发 ${json.data.name}（明文仅此一次可见）。`);
      setName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function revokeToken(id: number) {
    setError('');
    setNotice('');
    const response = await fetch(`/api/v1/admin/security/tokens/${id}`, { method: 'DELETE' });
    if (response.ok) {
      setNotice('Token 已吊销，对应访问立即失效。');
      await load();
    } else {
      const json = await response.json().catch(() => null);
      setError(json?.error?.message ?? '吊销失败');
    }
  }

  async function copyMcpConfig() {
    setError('');
    try {
      await navigator.clipboard.writeText(JSON.stringify({
        mcpServers: {
          homeops: {
            type: 'http',
            url: `${window.location.origin}/api/v1/mcp`,
            headers: { Authorization: 'Bearer <TOKEN>' },
          },
        },
      }, null, 2));
      setNotice('已复制通用 MCP 配置，替换 <TOKEN> 为有效 Bearer Token 即可接入（支持 2026-07-28 与旧版握手）。');
    } catch {
      setError('复制失败，请前往 MCP 接入页查看完整配置。');
    }
  }

  async function copyCreatedSecret() {
    if (!createdSecret) return;
    try {
      await navigator.clipboard.writeText(createdSecret.token);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 1800);
    } catch {
      setError('复制失败，请手动选中复制。');
    }
  }

  return (
    <AdminConsoleShell
      eyebrow="ADMIN / SECURITY"
      title="API 凭据"
      description="MCP / CLI / 脚本使用带 scopes 的 Bearer Token，数据库仅存哈希"
    >
      <div className="grid gap-4 min-w-0">
        {error ? (
          <div role="alert" className="u5-alert u5-alert-bad">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div role="status" className="u5-alert u5-alert-ok">
            {notice}
          </div>
        ) : null}

        {createdSecret ? (
          <section
            role="status"
            aria-live="polite"
            className="u5-panel p-4 grid gap-2.5"
            style={{
              background: 'var(--u5-warn-soft)',
              borderColor: 'color-mix(in srgb, var(--u5-warn) 32%, transparent)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-[13px] font-semibold text-[var(--u5-ink)]">
                {createdSecret.label} 已生成（明文仅展示一次）
              </strong>
              {createdSecret.scopes ? (
                <span
                  className="u5-badge u5-mono"
                  style={{ background: 'var(--u5-surface)', color: 'var(--u5-warn)' }}
                >
                  {isFullAccessScopes(createdSecret.scopes) ? '全权限 (*)' : createdSecret.scopes.join(', ')}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--u5-r-ctrl)] border border-[var(--u5-border)] bg-[var(--u5-surface)] px-3 py-2">
              <code className="flex-1 min-w-0 break-all text-[12px] u5-mono text-[var(--u5-ink)]">
                {createdSecret.token}
              </code>
              <button
                type="button"
                onClick={() => void copyCreatedSecret()}
                className="u5-btn u5-btn-secondary"
              >
                {copiedSecret ? <Check size={12} aria-hidden="true" /> : <Clipboard size={12} aria-hidden="true" />}
                <span>{copiedSecret ? '已复制' : '复制明文'}</span>
              </button>
            </div>
          </section>
        ) : null}

        <section className="u5-panel p-4 grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="u5-sec-title">HOMEOPS 统一 MCP 端点</h2>
            <span
              className="u5-badge u5-mono"
              style={{ background: 'var(--u5-selected)', color: 'var(--u5-blue)' }}
            >
              MCP 2026-07-28 · 兼容旧版
            </span>
          </div>
          <p className="m-0 text-[12px] text-[var(--u5-ink-2)] leading-relaxed">
            Streamable HTTP 端点：<code className="u5-mono text-[var(--u5-blue)]">/api/v1/mcp</code>。
            工具发现与执行按 Token scope 动态过滤，危险操作服务端强制校验 <code className="u5-mono">confirm=&quot;CONFIRM&quot;</code>；
            已有旧 Token 维持原权限，绝不会自动提权。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {callerCanIssueFullAccess ? (
              <button
                type="button"
                onClick={() => { setName(HOMEOPS_MCP_TOKEN_NAME); setScopes([...MCP_DEFAULT_FULL_SCOPES]); }}
                className="u5-btn u5-btn-secondary"
              >
                填入 MCP 全权限 (*)
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => { setName('openclaw-mcp'); setScopes(recommendedScopes); }}
              className="u5-btn u5-btn-secondary"
            >
              填入推荐缩小权限
            </button>
            <button
              type="button"
              onClick={() => { setName('homeops-readonly'); setScopes(readonlyScopes); }}
              className="u5-btn u5-btn-secondary"
            >
              填入仅只读权限
            </button>
            <button
              type="button"
              onClick={() => void copyMcpConfig()}
              className="u5-btn u5-btn-secondary"
            >
              复制通用 MCP 配置
            </button>
            <a href="/agent" className="u5-btn u5-btn-ghost">
              <span>前往 MCP 接入页</span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          </div>
        </section>

        <section className="u5-panel p-4 grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="u5-sec-title">API Token 管理</h2>
            <span
              className="u5-badge u5-mono"
              style={{ background: 'var(--u5-subtle)', color: 'var(--u5-ink-2)' }}
            >
              {tokens.length} 个活跃
            </span>
          </div>

          <form onSubmit={(e) => void createToken(e)} className="grid gap-3.5">
            <div className="grid gap-1.5 max-w-[360px]">
              <label htmlFor={tokenNameId} className="text-[11px] font-medium text-[var(--u5-ink-2)]">
                Token 名称
              </label>
              <input
                id={tokenNameId}
                name="name"
                value={name}
                maxLength={60}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
                className="u5-input u5-mono"
                placeholder="如：homeops-mcp / CI 脚本"
              />
            </div>

            <fieldset className="grid gap-2.5 border-0 p-0 m-0 min-w-0">
              <legend className="text-[11px] font-medium text-[var(--u5-ink-2)] mb-1">
                授权 Scopes（默认全权限，可按需缩小）
              </legend>

              <div className="flex flex-wrap items-center gap-2">
                <div className="u5-capsule-seg" role="radiogroup" aria-label="权限预设">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scopeMode === 'full'}
                    disabled={!callerCanIssueFullAccess}
                    className={scopeMode === 'full' ? 'on' : undefined}
                    onClick={() => applyScopeMode('full')}
                  >
                    完全访问 (*)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scopeMode === 'recommended'}
                    disabled={recommendedScopes.length === 0}
                    className={scopeMode === 'recommended' ? 'on' : undefined}
                    onClick={() => applyScopeMode('recommended')}
                  >
                    推荐缩小
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scopeMode === 'readonly'}
                    disabled={readonlyScopes.length === 0}
                    className={scopeMode === 'readonly' ? 'on' : undefined}
                    onClick={() => applyScopeMode('readonly')}
                  >
                    仅只读
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={scopeMode === 'custom'}
                    className={scopeMode === 'custom' ? 'on' : undefined}
                    onClick={() => applyScopeMode('custom')}
                  >
                    自定义
                  </button>
                </div>
              </div>

              {isFullSelected ? (
                <div className="u5-alert u5-alert-warn" role="note">
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="text-[12px] leading-relaxed">
                      <strong>全权限（*）— 允许全部读写与管理能力</strong>
                      <div className="text-[11px] text-[var(--u5-ink-2)]">
                        {callerCanIssueFullAccess
                          ? '切换上方预设或进入自定义即可立即缩小为受限 Token；不会影响已存在的旧 Token。'
                          : '当前凭据不具备 * 全权限，无法签发超出自身范围的权限。'}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid gap-2.5">
                  <div className="u5-alert u5-alert-ok" role="note">
                    <div className="flex items-center gap-1.5 text-[12px]">
                      <ShieldCheck size={14} aria-hidden="true" />
                      <span>当前已缩小为 {scopes.length} 项具体 scope</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {TOKEN_SCOPE_GROUPS.map((group) => (
                      <div key={group.id} className="u5-tile-soft p-3 grid gap-2">
                        <div>
                          <div className="text-[12px] font-semibold text-[var(--u5-ink)]">{group.label}</div>
                          <div className="text-[11px] text-[var(--u5-ink-3)]">{group.description}</div>
                        </div>
                        <div className="grid gap-1.5">
                          {group.items.map((item) => {
                            const allowed = canUseScope(item.scope);
                            const inputId = `${scopePrefixId}-${item.scope.replace(/:/g, '-')}`;
                            return (
                              <label
                                key={item.scope}
                                htmlFor={inputId}
                                className={`flex items-start gap-2 text-[12px] ${allowed ? 'cursor-pointer' : 'opacity-45 cursor-not-allowed'}`}
                              >
                                <input
                                  id={inputId}
                                  type="checkbox"
                                  checked={scopes.includes(item.scope)}
                                  disabled={!allowed}
                                  onChange={() => toggleSingleScope(item.scope)}
                                  className="mt-0.5 h-3.5 w-3.5 accent-[var(--u5-blue)]"
                                />
                                <span className="min-w-0">
                                  <code className="u5-mono text-[11px] text-[var(--u5-ink)]">{item.scope}</code>
                                  <span className="ml-1.5 text-[11px] text-[var(--u5-ink-3)]">{item.label}</span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </fieldset>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={submitting}
                className="u5-btn u5-btn-primary"
              >
                {submitting ? '创建中…' : isFullSelected ? '创建全权限 Token' : `创建受限 Token（${scopes.length} 项）`}
              </button>
              <span className="text-[11px] text-[var(--u5-ink-3)]">明文仅创建时展示一次，旧 Token 不会被改动或提权</span>
            </div>
          </form>

          <div className="border-t border-[var(--u5-hairline)] pt-3 overflow-x-auto">
            {tokens.length === 0 ? (
              <p className="m-0 py-4 text-center text-[12px] text-[var(--u5-ink-3)]">暂无活跃 API Token</p>
            ) : (
              <table className="u5-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>前缀</th>
                    <th>权限等级</th>
                    <th>授权 Scopes</th>
                    <th className="text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((token) => {
                    const full = token.isFullAccess ?? isFullAccessScopes(token.scopes);
                    return (
                      <tr key={token.id}>
                        <td className="font-semibold text-[var(--u5-ink)] whitespace-nowrap">{token.name}</td>
                        <td className="u5-mono text-[var(--u5-ink-3)] whitespace-nowrap">{token.prefix}…</td>
                        <td className="whitespace-nowrap">
                          <span
                            className="u5-badge u5-mono"
                            style={
                              full
                                ? { background: 'var(--u5-warn-soft)', color: 'var(--u5-warn)' }
                                : { background: 'var(--u5-selected)', color: 'var(--u5-blue)' }
                            }
                          >
                            {full ? '全权限 (*)' : `限定 ${token.scopes.length} 项`}
                          </span>
                        </td>
                        <td className="u5-mono text-[11px] text-[var(--u5-ink-2)] break-all">
                          {full ? '全部能力读写与管理权限 (*)' : token.scopes.join(', ')}
                        </td>
                        <td className="text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void revokeToken(token.id)}
                            className="u5-btn u5-btn-danger"
                          >
                            吊销
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

      </div>
    </AdminConsoleShell>
  );
}
