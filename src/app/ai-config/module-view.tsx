'use client';

import { useState, useEffect } from 'react';
import axios from 'axios';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';

interface ConfigData {
  config: Record<string, string>;
  overrides: string[];
  dbUnavailable?: boolean;
}

const FIELD_LABELS: Record<string, string> = {
  OPENAI_API_KEY: 'API Key',
  OPENAI_BASE_URL: 'API 地址',
  OPENAI_FAST_MODEL: '快速模型',
  OPENAI_TEXT_MODEL: '文本模型',
  OPENAI_VLM_MODEL: '多模态模型',
  OPENAI_EMBEDDING_MODEL: '向量模型',
};

const FIELD_ORDER = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_FAST_MODEL',
  'OPENAI_TEXT_MODEL',
  'OPENAI_VLM_MODEL',
  'OPENAI_EMBEDDING_MODEL',
];

const SENSITIVE_FIELDS = new Set(['OPENAI_API_KEY']);

interface AIConfigPageProps {
  embedded?: boolean;
}

export default function AIConfigPage({ embedded = false }: AIConfigPageProps) {
  const [config, setConfig] = useState<ConfigData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function fetchConfig() {
    try {
      const { data } = await axios.get('/api/ai-config');
      if (data.success) {
        setConfig(data.data);
      }
      setMessage(null);
    } catch {
      setMessage({ type: 'error', text: '加载配置失败' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void fetchConfig(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  function startEdit(field: string) {
    setEditingField(field);
    setEditValue('');
    setMessage(null);
  }

  function cancelEdit() {
    setEditingField(null);
    setEditValue('');
  }

  async function saveField() {
    if (!editingField) return;

    try {
      setSaving(true);
      const payload: Record<string, string> = {};
      payload[editingField] = editValue;

      const { data } = await axios.put('/api/ai-config', payload);
      if (data.success) {
        setConfig(data.data);
        setMessage({ type: 'success', text: `${FIELD_LABELS[editingField] || editingField} 已更新` });
      } else {
        setMessage({ type: 'error', text: data.message || '保存失败' });
      }
      setEditingField(null);
      setEditValue('');
    } catch {
      setMessage({ type: 'error', text: '保存失败' });
    } finally {
      setSaving(false);
    }
  }

  async function resetField(field: string) {
    try {
      setSaving(true);
      const payload: Record<string, string> = {};
      payload[field] = '';

      const { data } = await axios.put('/api/ai-config', payload);
      if (data.success) {
        setConfig(data.data);
        setMessage({ type: 'success', text: `${FIELD_LABELS[field] || field} 已恢复默认` });
      } else {
        setMessage({ type: 'error', text: data.message || '重置失败' });
      }
    } catch {
      setMessage({ type: 'error', text: '重置失败' });
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const response = await axios.post('/api/ai-config/test');
      const data = response.data;
      if (data.success && data.data?.ok) {
        setTestResult({ ok: true, text: data.data.message });
      } else {
        setTestResult({ ok: false, text: data.data?.message ?? '连接失败' });
      }
    } catch {
      setTestResult({ ok: false, text: '测试请求失败' });
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    if (embedded) {
      return (
        <div className="u5-panel px-4 py-6 text-center text-[12px] text-[var(--u5-ink-3)]">
          正在读取 AI 配置…
        </div>
      );
    }
    return (
      <AdminConsoleShell eyebrow="AI / CONFIG" title="AI 服务配置" description="模型与 API 凭据">
        <div className="u5-panel px-4 py-6 text-center text-[12px] text-[var(--u5-ink-3)]">
          加载中…
        </div>
      </AdminConsoleShell>
    );
  }

  const content = (
    <div className="grid gap-3 w-full">
      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="u5-sec-title">模型与接口凭据</span>
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing}
            className="u5-btn u5-btn-secondary"
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
        </div>
      )}

      {testResult && (
        <div className={`u5-alert ${testResult.ok ? 'u5-alert-ok' : 'u5-alert-bad'}`} role="status">
          <span>{testResult.ok ? '连接成功：' : '连接失败：'}{testResult.text}</span>
        </div>
      )}

      {config?.dbUnavailable && (
        <div className="u5-alert u5-alert-warn" role="status">
          <span>数据库不可用，编辑功能暂时禁用。</span>
        </div>
      )}

      {message && (
        <div className={`u5-alert ${message.type === 'success' ? 'u5-alert-ok' : 'u5-alert-bad'}`} role="status">
          <span>{message.text}</span>
        </div>
      )}

      <div className="u5-panel overflow-hidden">
        {FIELD_ORDER.map((field) => {
          const isEditing = editingField === field;
          const isOverridden = config?.overrides?.includes(field);
          const value = config?.config?.[field] || '';
          const isSensitive = SENSITIVE_FIELDS.has(field);

          return (
            <div
              key={field}
              className="px-4 py-3.5 border-b border-[var(--u5-hairline)] last:border-b-0"
              style={isEditing ? { background: 'var(--u5-selected)' } : undefined}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex-1 min-w-0 grid gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-[var(--u5-ink)]">
                      {FIELD_LABELS[field] || field}
                    </span>
                    <code className="u5-mono text-[11px] text-[var(--u5-ink-3)]">{field}</code>
                    <span
                      className="u5-badge"
                      style={
                        isOverridden
                          ? { background: 'var(--u5-selected)', color: 'var(--u5-blue)' }
                          : { background: 'var(--u5-subtle)', color: 'var(--u5-ink-2)' }
                      }
                    >
                      {isOverridden ? '后台覆盖' : '环境默认'}
                    </span>
                  </div>

                  {isEditing ? (
                    <input
                      type={isSensitive ? 'password' : 'text'}
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      placeholder={isSensitive ? '输入新的密钥' : `输入新的${FIELD_LABELS[field]}`}
                      className="u5-input mt-1 max-w-[520px]"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void saveField();
                        if (e.key === 'Escape') cancelEdit();
                      }}
                    />
                  ) : (
                    <p className="u5-mono text-[12px] text-[var(--u5-ink-2)] truncate m-0">
                      {value || <span className="text-[var(--u5-ink-3)]">未配置</span>}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void saveField()}
                        disabled={saving}
                        className="u5-btn u5-btn-primary"
                      >
                        {saving ? '保存中…' : '保存'}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={saving}
                        className="u5-btn u5-btn-secondary"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={config?.dbUnavailable}
                        onClick={() => startEdit(field)}
                        className="u5-btn u5-btn-secondary"
                      >
                        {isSensitive && value ? '更换' : '编辑'}
                      </button>
                      {isOverridden && (
                        <button
                          type="button"
                          onClick={() => void resetField(field)}
                          disabled={saving || config?.dbUnavailable}
                          className="u5-btn u5-btn-danger"
                        >
                          重置
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <AdminConsoleShell
      eyebrow="AI / CONFIG"
      title="AI 服务配置"
      description="密钥已脱敏处理，仅支持编辑无法查看完整值"
      actions={
        <button
          type="button"
          className="u5-btn u5-btn-secondary"
          onClick={() => void runTest()}
          disabled={testing}
        >
          {testing ? '测试中…' : '测试连接'}
        </button>
      }
    >
      {content}
    </AdminConsoleShell>
  );
}
