import AiUsagePage from '@/app/ai-usage/ai-usage-view';

export default function AiUsageRoute({ params }) {
  return <AiUsagePage initialAccountParam={params.get('account') ?? undefined} />;
}
