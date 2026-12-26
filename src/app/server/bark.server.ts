import axios from 'axios';

import {
  BARK_KEY_SETTING_KEY,
  BARK_SERVER_URL_SETTING_KEY,
  getResolvedAppSetting,
} from '@/app/server/app-config.server';

export type BarkLevel = 'active' | 'timeSensitive' | 'passive' | 'critical';

export interface BarkSendOptions {
  key?: string;
  serverUrl?: string;
  level?: BarkLevel;
  group?: string;
  sound?: string;
}

const DEFAULT_BARK_SERVER_URL = 'https://api.day.app';
const DEFAULT_BARK_GROUP = 'homeops';
const MAX_TITLE_BYTES = 200;
const MAX_CONTENT_BYTES = 3200;
// body 与 markdown 会同时进入 APNs 载荷，两者合计需为标题和协议开销留出空间。
const MAX_COMBINED_CONTENT_BYTES = 3000;

/** 规范化 Bark 服务地址：补全协议、去掉尾部斜杠与多余的 /push。 */
export function normalizeBarkServerUrl(value?: string | null): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return DEFAULT_BARK_SERVER_URL;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, '').replace(/\/push$/i, '');
}

export function buildBarkPushUrl(serverUrl?: string | null): string {
  return `${normalizeBarkServerUrl(serverUrl)}/push`;
}

/** APNs 单条载荷约 4KB，按 UTF-8 字节截断，避免长告警被整条拒收。 */
function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  const suffix = '…';
  const budget = maxBytes - Buffer.byteLength(suffix, 'utf8');
  let result = '';
  let used = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > budget) break;
    result += char;
    used += size;
  }
  return `${result}${suffix}`;
}

/** 将常用 Markdown 语法降级为纯文本，供不支持 markdown 的 Bark 客户端兜底显示。 */
export function markdownToPlainText(value: string): string {
  return value
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '• ')
    .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
    .replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 构造 Bark 推送载荷。
 * body 始终为纯文本兜底；只有两份正文合计不超过 APNs 预算时才附带 markdown。
 */
export function buildBarkPayload(
  deviceKey: string,
  title: string,
  content: string | string[],
  options: BarkSendOptions = {},
): Record<string, unknown> {
  const raw = (Array.isArray(content) ? content.join('\n\n') : content).trim();
  const markdown = truncateUtf8(raw, MAX_CONTENT_BYTES);
  const body = truncateUtf8(markdownToPlainText(raw), MAX_CONTENT_BYTES);
  const includeMarkdown = markdown !== body
    && Buffer.byteLength(markdown, 'utf8') + Buffer.byteLength(body, 'utf8') <= MAX_COMBINED_CONTENT_BYTES;
  return {
    device_key: deviceKey,
    title: truncateUtf8(title.trim() || '通知', MAX_TITLE_BYTES),
    body,
    ...(includeMarkdown ? { markdown } : {}),
    group: options.group ?? DEFAULT_BARK_GROUP,
    isArchive: 1,
    ...(options.level ? { level: options.level } : {}),
    ...(options.sound ? { sound: options.sound } : {}),
  };
}

/** 读取系统内部默认 Bark Key（后台持久化配置优先，环境变量兜底）。 */
export async function getSystemBarkKey(): Promise<string | null> {
  const value = await getResolvedAppSetting(BARK_KEY_SETTING_KEY);
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function getBarkServerUrl(): Promise<string> {
  const value = await getResolvedAppSetting(BARK_SERVER_URL_SETTING_KEY);
  return normalizeBarkServerUrl(typeof value === 'string' ? value : '');
}

export async function sendMessageByBark(
  title: string,
  content: string | string[] = '',
  options: BarkSendOptions = {},
) {
  const deviceKey = options.key?.trim() || await getSystemBarkKey();
  if (!deviceKey) {
    throw new Error('未配置 BARK_KEY');
  }

  const serverUrl = options.serverUrl ?? await getBarkServerUrl();
  let response;
  try {
    response = await axios.post(
      buildBarkPushUrl(serverUrl),
      buildBarkPayload(deviceKey, title, content, options),
      {
        timeout: 10_000,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      },
    );
  } catch (error) {
    const remoteMessage = axios.isAxiosError(error)
      ? (error.response?.data as { message?: unknown } | undefined)?.message
      : undefined;
    throw new Error(
      `Bark 推送失败: ${typeof remoteMessage === 'string' && remoteMessage ? remoteMessage : error instanceof Error ? error.message : '未知错误'}`,
    );
  }

  const code = Number(response.data?.code);
  if (Number.isFinite(code) && code !== 200) {
    throw new Error(`Bark 推送失败: ${response.data?.message ?? code}`);
  }
  return response.data;
}
