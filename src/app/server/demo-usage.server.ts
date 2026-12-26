import { computeAiUsageSourceId, getAiUsageConfig } from '@/app/server/ai-usage-config.server';
import { getRepositories } from '@/app/server/repositories';

/** 复用现有大盘的解析、分组与汇总逻辑，演示请求仅从隔离快照构造响应。 */
export async function demoUsage(path: string) {
  const { accounts, baseUrl } = await getAiUsageConfig();
  const source = computeAiUsageSourceId(baseUrl);
  const repo = getRepositories().aiUsage;
  if (path.startsWith('/admin/accounts?')) {
    return { items: accounts.map(({ id, groupName }) => ({
      id, name: '演示账号 ' + id, status: 'active', account_groups: [{ group_id: id, group: { name: groupName } }],
    })) };
  }
  const account = path.match(/^\/admin\/accounts\/(\d+)\/(stats|usage)/);
  if (account) {
    const id = Number(account[1]);
    if (account[2] === 'usage') {
      const window = (seconds: number, used: number) => ({
        utilization: used, remaining_seconds: seconds, resets_at: new Date(Date.now() + seconds * 1000).toISOString(),
      });
      return { updated_at: new Date().toISOString(), five_hour: window(5400, id * 13 % 100), seven_day: window(182000, id * 17 % 100) };
    }
    const history = (await repo.listAccountDailyStatsSince(source, '2000-01-01'))
      .filter(row => row.accountId === id).sort((a,b) => a.day.localeCompare(b.day)).slice(-30)
      .map(row => ({ date: row.day, label: row.day.slice(5), requests: row.requests, tokens: Number(row.tokens),
        cost: row.cost, actual_cost: row.actualCost, user_cost: row.userCost }));
    const total = history.reduce((sum, row) => sum + row.requests, 0);
    const days = history.length;
    return { history, summary: {
      days, actual_days_used: days, total_requests: total, total_tokens: total * 1500, total_cost: total * .012,
      avg_daily_requests: total / (days || 1), avg_daily_cost: total * .012 / (days || 1),
    } };
  }
  const group = path.match(/^\/admin\/groups\/(\d+)\/api-keys/);
  if (group || path.startsWith('/admin/dashboard/api-keys-')) {
    const rows = await repo.listDailyStatsSince(source, '2000-01-01');
    if (group) {
      const items = [...new Set(rows.map(row => row.keyId))]
        .filter(id => accounts[(id - 1) % accounts.length]?.id === Number(group[1]))
        .map(id => ({ id, name: '演示 Key ' + id, status: 'active' }));
      return { items, total: items.length };
    }
    const stats: Record<number, { total_actual_cost: number; today_actual_cost: number }> = {};
    const trend = rows.map(({ keyId, day, requests, tokens, cost }) => {
      const stat = stats[keyId] ??= { total_actual_cost: 0, today_actual_cost: 0 };
      stat.total_actual_cost += cost;
      return { api_key_id: keyId, date: day, requests, tokens: Number(tokens) };
    });
    return { stats, trend };
  }
  return {};
}
