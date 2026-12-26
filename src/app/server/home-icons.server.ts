import https from 'node:https';

import axios from 'axios';

import { getHomeServices } from '@/app/server/home-services.server';

export interface HomeServiceIcon {
  body: Buffer;
  contentType: string;
}

const ICON_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const ICON_MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 6_000;
const insecureHttpsAgent = new https.Agent({ rejectUnauthorized: false });
const DASHBOARD_ICON = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';

/** 卡片没填 iconUrl 时用的真实图标。仅列出公共 CDN 图标。 */
const BUILTIN_ICON_URLS = new Map([
  ['karakeep', `${DASHBOARD_ICON}/svg/karakeep.svg`],
  ['uptime', `${DASHBOARD_ICON}/svg/uptimerobot.svg`],
  ['openlist', `${DASHBOARD_ICON}/svg/openlist.svg`],
  ['dokploy', `${DASHBOARD_ICON}/svg/dokploy.svg`],
  ['dokploy-public', `${DASHBOARD_ICON}/svg/dokploy.svg`],
  ['go2rtc', `${DASHBOARD_ICON}/png/go2rtc.png`],
  ['duplicati', `${DASHBOARD_ICON}/svg/duplicati.svg`],
  ['homebox', `${DASHBOARD_ICON}/svg/homebox.svg`],
  ['pve-router', `${DASHBOARD_ICON}/svg/proxmox.svg`],
  ['memos', `${DASHBOARD_ICON}/svg/memos.svg`],
  ['prowlarr', `${DASHBOARD_ICON}/svg/prowlarr.svg`],
  ['neko-master', `${DASHBOARD_ICON}/svg/neko.svg`],
  ['open-notebook', `${DASHBOARD_ICON}/svg/open-notebook.svg`],
  ['homepage-legacy', `${DASHBOARD_ICON}/png/homepage.png`],
  ['adguard', `${DASHBOARD_ICON}/svg/adguard-home.svg`],
  ['openclaw', `${DASHBOARD_ICON}/svg/openclaw.svg`],
]);

const iconCache = new Map<string, { expiresAt: number; icon: HomeServiceIcon }>();
const FALLBACK_ICON = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none">
    <path d="M24 6 40 15v18L24 42 8 33V15L24 6Z" stroke="#0284c7" stroke-width="3"/>
    <circle cx="24" cy="24" r="6" fill="#0284c7"/>
    <path d="M24 12v6M24 30v6M12 18l6 3M30 27l6 3M12 30l6-3M30 21l6-3" stroke="#0284c7" stroke-width="2" stroke-linecap="round"/>
  </svg>
`);

function fallbackIcon(): HomeServiceIcon {
  return { body: FALLBACK_ICON, contentType: 'image/svg+xml' };
}

function normalizeServiceKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function unwrapGitBookImageUrl(value: string): string {
  const url = new URL(value);
  if (url.hostname !== 'www.gitbook.com' || !url.pathname.startsWith('/cdn-cgi/image/')) return value;
  const encodedSource = url.pathname.match(/\/(https?%3A%2F%2F.+)$/i)?.[1];
  if (!encodedSource) return value;
  try {
    return getHttpUrl(decodeURIComponent(encodedSource)) ?? value;
  } catch {
    return value;
  }
}

/** 获取并缓存服务图标；只使用卡片自身地址、内建地址或本地兜底。 */
export async function getHomeServiceIcon(serviceKey: string): Promise<HomeServiceIcon | null> {
  const normalizedKey = normalizeServiceKey(serviceKey);
  if (!normalizedKey) return null;

  const services = await getHomeServices();
  const service = services.find((card) => (
    card.id === serviceKey || normalizeServiceKey(card.name) === normalizedKey
  ));
  const iconUrl = service?.iconUrl
    || BUILTIN_ICON_URLS.get(service?.id ?? serviceKey)
    || BUILTIN_ICON_URLS.get(normalizedKey);
  const cacheKey = `${normalizedKey}:${iconUrl ?? 'fallback'}`;
  const cached = iconCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.icon;

  if (!iconUrl) {
    if (!service) return null;
    const fallback = fallbackIcon();
    iconCache.set(cacheKey, { expiresAt: Date.now() + ICON_CACHE_TTL_MS, icon: fallback });
    return fallback;
  }

  try {
    // GitBook 的图片变换端点会拒绝服务端请求，取其编码的同源原图地址。
    const fetchUrl = unwrapGitBookImageUrl(iconUrl);
    const response = await axios.get<ArrayBuffer>(fetchUrl, {
      responseType: 'arraybuffer',
      timeout: REQUEST_TIMEOUT_MS,
      maxContentLength: ICON_MAX_BYTES,
      maxBodyLength: ICON_MAX_BYTES,
      httpsAgent: insecureHttpsAgent,
    });
    const contentType = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error(`Homepage 图标响应类型无效: ${contentType || 'unknown'}`);
    }

    const body = Buffer.from(response.data);
    if (body.byteLength === 0 || body.byteLength > ICON_MAX_BYTES) {
      throw new Error('Homepage 图标大小无效');
    }

    const icon = { body, contentType };
    iconCache.set(cacheKey, { expiresAt: Date.now() + ICON_CACHE_TTL_MS, icon });
    return icon;
  } catch (error) {
    if (!service) throw error;
    console.warn(`服务图标加载失败，使用占位图: ${service.name}`);
    const fallback = fallbackIcon();
    iconCache.set(cacheKey, { expiresAt: Date.now() + ICON_CACHE_TTL_MS, icon: fallback });
    return fallback;
  }
}
