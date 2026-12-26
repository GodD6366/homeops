import { dashboardHref } from '@/app/server/ai-dashboard.server';
import { redirect } from 'next/navigation';

/** AI 用量已迁至独立站点（ai-dashboard）；此旧公开链接只做重定向，查询参数原样带上。 */
export default async function PublicAiUsagePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) query.append(key, item);
    } else if (typeof value === 'string') {
      query.append(key, value);
    }
  }
  const suffix = query.toString();
  redirect(await dashboardHref(`/public/ai-usage${suffix ? `?${suffix}` : ''}`));
}
