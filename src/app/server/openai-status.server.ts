import { isDemoHome } from '@/app/server/smart-home/private-site';
import { load } from 'cheerio';

import type { OpenAiStatus, OpenAiStatusIncident } from '@/app/types/openai-status.type';

const FEED_URL = 'https://status.openai.com/feed.rss';
const SUCCESS_TTL_MS = 60_000;
const FAILURE_TTL_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 8_000;

let cached: OpenAiStatus | null = null;
let pending: Promise<OpenAiStatus> | null = null;

function placeholderStatus(): OpenAiStatus {
  return { ok: true, checkedAt: Date.now(), lastSuccessAt: null, incidents: [], error: null };
}

function cacheTtl(status: OpenAiStatus): number {
  return status.ok ? SUCCESS_TTL_MS : FAILURE_TTL_MS;
}

function isFresh(status: OpenAiStatus): boolean {
  return Date.now() - status.checkedAt < cacheTtl(status);
}

export function parseOpenAiStatusFeed(xml: string): OpenAiStatusIncident[] {
  const feed = load(xml, { xml: true });
  if (!feed('rss > channel').length) throw new Error('无效的 OpenAI 状态订阅');
  const incidents = new Map<string, OpenAiStatusIncident>();
  feed('channel > item').each((_, element) => {
    const item = feed(element);
    const title = item.children('title').text().trim();
    const url = new URL(item.children('link').text().trim());
    if (url.origin !== 'https://status.openai.com') throw new Error('无效的 OpenAI 事件链接');
    const publishedAt = Date.parse(item.children('pubDate').text());
    if (!title || !Number.isFinite(publishedAt)) throw new Error('OpenAI 事件缺少有效标题或时间');
    const description = load(item.children('description').text());
    description('script, style').remove();
    description('br').replaceWith('\n');
    description('li').prepend('\n');
    const text = description('body').text().trim();
    const status = text.match(/^Status:\s*([^\n]+)/i)?.[1]?.trim() || 'Unknown';
    const id = item.children('guid').text().trim() || url.href;
    const incident = {
      id, title, url: url.href, status, publishedAt,
      isResolved: /^(resolved|completed)$/i.test(status),
      summary: text.replace(/^Status:[^\n]*\n*/i, '').replace(/\s+/g, ' ').slice(0, 800),
    };
    if (!incidents.has(id) || incidents.get(id)!.publishedAt < publishedAt) incidents.set(id, incident);
  });
  return [...incidents.values()].sort((first, second) => second.publishedAt - first.publishedAt);
}

function startRefresh(): Promise<OpenAiStatus> {
  if (pending) return pending;
  pending = (async (): Promise<OpenAiStatus> => {
    let next: OpenAiStatus;
    try {
      const response = await fetch(FEED_URL, {
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Accept: 'application/rss+xml, application/xml, text/xml',
          'User-Agent': 'HomeOps-AI-Usage/1.0',
        },
      });
      if (!response.ok) throw new Error(`OpenAI 状态源返回 HTTP ${response.status}`);
      const incidents = parseOpenAiStatusFeed(await response.text());
      const checkedAt = Date.now();
      next = { ok: true, checkedAt, lastSuccessAt: checkedAt, incidents, error: null };
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : String(error);
      console.error(`获取 OpenAI 状态失败: ${name}: ${message}`);
      next = {
        ok: false,
        checkedAt: Date.now(),
        lastSuccessAt: cached?.lastSuccessAt ?? null,
        incidents: cached?.incidents ?? [],
        error: '暂时无法获取 OpenAI 官方状态，请稍后重试',
      };
    }
    cached = next;
    return next;
  })().finally(() => {
    pending = null;
  });
  return pending;
}

/** 立即返回缓存或占位结果；过期时后台刷新 RSS，不阻塞大盘。 */
export function getOpenAiStatusSnapshot(): OpenAiStatus {
  if (cached && isFresh(cached)) return cached;
  void startRefresh();
  return cached ?? placeholderStatus();
}

export async function getOpenAiStatus(): Promise<OpenAiStatus> {
  if (isDemoHome()) return placeholderStatus();
  if (cached && isFresh(cached)) return cached;
  return startRefresh();
}
