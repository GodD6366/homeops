/** 可映射到 HTTP 状态码的 AI Usage 查询错误。 */
export class AiUsageQueryError extends Error {
  readonly status: 400 | 404;

  constructor(message: string, status: 400 | 404) {
    super(message);
    this.name = 'AiUsageQueryError';
    this.status = status;
  }
}

/** 解析并严格校验 `?account=<正整数>` 查询参数。 */
export function parseAiUsageAccountParam(url: string): number | undefined {
  const value = new URL(url).searchParams.get('account');
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new AiUsageQueryError('account 必须是正整数账号 ID', 400);
  }
  const accountId = Number(value);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    throw new AiUsageQueryError('account 必须是正整数账号 ID', 400);
  }
  return accountId;
}

/** 从监控账号中选出本次查询范围，并拒绝未配置账号。 */
export function selectAiUsageAccounts<T extends { id: number }>(accounts: T[], accountId?: number): T[] {
  if (accountId === undefined) return accounts;
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    throw new AiUsageQueryError('account 必须是正整数账号 ID', 400);
  }
  const selected = accounts.filter((account) => account.id === accountId);
  if (selected.length === 0) throw new AiUsageQueryError(`未监控账号 #${accountId}`, 404);
  return selected;
}
