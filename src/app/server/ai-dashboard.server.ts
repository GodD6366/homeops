import { isDemoHome } from '@/app/server/smart-home/private-site';
import { getHomeServices } from '@/app/server/home-services.server';

/** 只有管理员明确启用的外部卡片才能接收旧链接。 */
export async function dashboardHref(path: string): Promise<string> {
  if (isDemoHome()) {
    const query = new URL(path, 'https://demo.invalid').search;
    return '/admin/ai-usage' + query;
  }
  const card = (await getHomeServices()).find(({ id, enabled }) => id === 'ai-dashboard' && enabled);
  if (!card || !URL.canParse(card.href)) return '/homepage';
  const url = new URL(card.href);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '/homepage';
  const ownUrl = process.env.BETTER_AUTH_URL;
  if (ownUrl && URL.canParse(ownUrl) && url.origin === new URL(ownUrl).origin) return '/homepage';
  return url.origin + path;
}
