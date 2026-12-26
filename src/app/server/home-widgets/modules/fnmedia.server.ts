import { createHash, randomInt } from 'node:crypto';

import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asNumber,
  asString,
  failedWidget,
  formatCompactNumber,
  isRecord,
  normalizeBaseUrl,
  type UnknownRecord,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule } from '@/app/server/home-widgets/types';

const FNMEDIA_CLIENT_VERSION = '616';
let sessionToken: string | null = null;

function hash(value: string, algorithm: 'md5' | 'sha256' = 'md5'): string {
  return createHash(algorithm).update(value).digest('hex');
}

function getBaseUrl(): string {
  const configured = normalizeBaseUrl(process.env.FNMEDIA_URL?.trim() || '');
  if (!configured) throw new Error('未配置飞牛影视地址');
  return configured.endsWith('/v') ? configured.slice(0, -2) : configured;
}

function getHeaders(pathname: string, body: UnknownRecord | null, token?: string): Record<string, string> {
  const prefix = process.env.FNMEDIA_SIGN_PREFIX;
  const apiKey = process.env.FNMEDIA_API_KEY;
  if (!prefix || !apiKey) throw new Error('未配置飞牛影视请求签名');
  const nonce = String(randomInt(100_000, 1_000_000));
  const timestamp = String(Date.now());
  const payloadHash = hash(body ? JSON.stringify(body) : '');
  const signature = hash([prefix, pathname, nonce, timestamp, payloadHash, apiKey].join('_'));
  return {
    Authorization: token ?? '',
    Authx: `nonce=${nonce}&timestamp=${timestamp}&sign=${signature}`,
    'Content-Type': 'application/json',
    'X-Trim-Client': 'web',
    'X-Trim-Client-Version': FNMEDIA_CLIENT_VERSION,
  };
}

function unwrapResponse(value: unknown): UnknownRecord {
  if (!isRecord(value)) throw new Error('飞牛影视返回格式无效');
  const code = asNumber(value.code);
  if (code !== 0) throw new Error(asString(value.msg) ?? `飞牛影视请求失败 (${code})`);
  return isRecord(value.data) ? value.data : {};
}

async function login(): Promise<string> {
  const configuredToken = process.env.FNMEDIA_TOKEN?.trim();
  if (configuredToken) return configuredToken;
  if (sessionToken) return sessionToken;
  const username = process.env.FNMEDIA_USERNAME?.trim();
  const password = process.env.FNMEDIA_PASSWORD;
  if (!username || !password) throw new Error('飞牛影视登录凭据未配置');
  const pathname = '/v/api/v2/user/loginByPassword';
  const body = { username, password: hash(password, 'sha256'), app_name: 'homeops' };
  const response = await axios.post<unknown>(`${getBaseUrl()}${pathname}`, body, {
    headers: getHeaders(pathname, body),
    timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
  });
  const token = asString(unwrapResponse(response.data).token);
  if (!token) throw new Error('飞牛影视登录未返回令牌');
  sessionToken = token;
  return token;
}

async function requestSummary(token: string): Promise<UnknownRecord> {
  const pathname = '/v/api/v1/mediadb/sum';
  const response = await axios.get<unknown>(`${getBaseUrl()}${pathname}`, {
    headers: getHeaders(pathname, null, token),
    timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
  });
  return unwrapResponse(response.data);
}

export const fnMediaHomeWidget: HomeWidgetModule = {
  id: 'fnmedia',
  label: '飞牛影视',
  description: '读取飞牛影视媒体库分类数量。',
  version: 1,
  configKeys: ['FNMEDIA_URL', 'FNMEDIA_TOKEN', 'FNMEDIA_USERNAME', 'FNMEDIA_PASSWORD', 'FNMEDIA_SIGN_PREFIX', 'FNMEDIA_API_KEY'],
  sensitiveConfigKeys: ['FNMEDIA_TOKEN', 'FNMEDIA_USERNAME', 'FNMEDIA_PASSWORD', 'FNMEDIA_SIGN_PREFIX', 'FNMEDIA_API_KEY'],
  agentInstructions: '优先使用只读 Token；用户名密码仅用于获取会话，不输出凭据或会话令牌。',
  async fetch() {
    const hasToken = Boolean(process.env.FNMEDIA_TOKEN?.trim());
    const hasCredentials = Boolean(process.env.FNMEDIA_USERNAME?.trim() && process.env.FNMEDIA_PASSWORD);
    if (!hasToken && !hasCredentials) return failedWidget('fnmedia', '请在后台配置飞牛登录');
    let token = await login();
    let counts: UnknownRecord;
    try {
      counts = await requestSummary(token);
    } catch (error) {
      if (hasToken) throw error;
      sessionToken = null;
      token = await login();
      counts = await requestSummary(token);
    }
    return {
      id: 'fnmedia',
      ok: true,
      stats: [
        { label: '全部', value: formatCompactNumber(asNumber(counts.total)) },
        { label: '电影', value: formatCompactNumber(asNumber(counts.movie)) },
        { label: '剧集', value: formatCompactNumber(asNumber(counts.tv)) },
        { label: '视频', value: formatCompactNumber(asNumber(counts.video)) },
      ],
      error: null,
    };
  },
};
