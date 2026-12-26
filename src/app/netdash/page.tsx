import { permanentRedirect } from 'next/navigation';

interface OldNetDashPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** 兼容 /netdash 历史书签：保留查询参数并永久重定向到 /admin/netdash。 */
export default async function OldNetDashPage({ searchParams }: OldNetDashPageProps) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') query.set(key, value);
    else value?.forEach((item) => query.append(key, item));
  }
  permanentRedirect(`/admin/netdash${query.size ? `?${query.toString()}` : ''}`);
}
