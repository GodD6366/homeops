import AiUsageManagement from '@/app/ai-usage/ai-usage-management';

export default function AiUsageSettingsRoute({ params }) {
  return <AiUsageManagement account={params.get('account') ?? undefined} />;
}
