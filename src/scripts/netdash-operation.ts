import { config as loadEnv } from 'dotenv';
import type { NetDashOperationStatus, NetDashOperationType } from '@/app/server/netdash-recovery.server';

loadEnv({ path: '.env', quiet: true });
loadEnv({ path: '.env.local', override: true, quiet: true });

interface CliArgs {
  command: string;
  values: Record<string, string>;
  flags: Set<string>;
}

function parseArgs(argv: string[]): CliArgs {
  const command = argv[0] ?? '';
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let index = 1; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      flags.add(key);
      continue;
    }
    values[key] = next;
    index += 1;
  }
  return { command, values, flags };
}

function required(values: Record<string, string>, key: string): string {
  const value = values[key]?.trim();
  if (!value) throw new Error(`缺少 --${key}`);
  return value;
}

function evidence(value: string | undefined): string[] {
  return String(value ?? '')
    .split('||')
    .map((item) => item.trim())
    .filter(Boolean);
}

function positiveInteger(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${label} 必须是正整数`);
  return parsed;
}

function operationType(value: string): NetDashOperationType {
  const allowed: NetDashOperationType[] = [
    'router-wan-redial',
    'router-reboot',
    'service-restart',
    'configuration-change',
    'diagnostic',
  ];
  if (!allowed.includes(value as NetDashOperationType)) throw new Error(`不支持的操作类型：${value}`);
  return value as NetDashOperationType;
}

function operationStatus(value: string | undefined, fallback: NetDashOperationStatus): NetDashOperationStatus {
  if (!value) return fallback;
  const allowed: NetDashOperationStatus[] = ['pending', 'scheduled', 'succeeded', 'failed', 'cancelled'];
  if (!allowed.includes(value as NetDashOperationStatus)) throw new Error(`不支持的操作状态：${value}`);
  return value as NetDashOperationStatus;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { initializeDatabase } = await import('@/app/server/database');
  await initializeDatabase();
  const recovery = await import('@/app/server/netdash-recovery.server');
  let result;

  if (args.command === 'record') {
    result = await recovery.recordNetDashOperation({
      operation: operationType(required(args.values, 'operation')),
      actor: required(args.values, 'actor'),
      reason: required(args.values, 'reason'),
      status: operationStatus(args.values.status, 'pending'),
      evidence: evidence(args.values.evidence),
      wanIpBefore: args.values['wan-ip-before'],
      outcome: args.values.outcome,
      error: args.values.error,
    });
  } else if (args.command === 'wan-redial') {
    if (!args.flags.has('confirm-wan-redial')) {
      throw new Error('拒绝触发真实 WAN 重拨：必须显式传入 --confirm-wan-redial');
    }
    result = await recovery.triggerManualOpenWrtWanRedial({
      actor: required(args.values, 'actor'),
      reason: required(args.values, 'reason'),
      evidence: evidence(args.values.evidence),
    });
  } else if (args.command === 'complete') {
    result = await recovery.updateNetDashOperation(required(args.values, 'id'), {
      status: operationStatus(args.values.status, 'succeeded'),
      completedAt: Date.now(),
      scheduleId: positiveInteger(args.values['schedule-id'], '--schedule-id'),
      evidence: evidence(args.values.evidence),
      wanIpAfter: args.values['wan-ip-after'],
      outcome: args.values.outcome,
      error: args.values.error,
    });
  } else if (args.command === 'list') {
    const status = await recovery.getNetDashRecoveryStatus();
    const limit = Math.max(1, Math.min(50, Number(args.values.limit) || 10));
    result = [...status.state.actions]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, limit);
  } else {
    throw new Error([
      '用法：',
      '  netdash-operation record --operation diagnostic --actor NAME --reason TEXT [--status pending] [--evidence "A||B"]',
      '  netdash-operation reboot --actor NAME --reason TEXT --confirm-router-reboot [--evidence "A||B"] [--scheduled-for ISO]',
      '  netdash-operation complete --id ID [--status succeeded] [--schedule-id ID] [--wan-ip-after IP] [--outcome TEXT] [--evidence "A||B"]',
      '  netdash-operation list [--limit 10]',
    ].join('\n'));
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function run(): Promise<void> {
  try {
    await main();
  } finally {
    const { getDatabase } = await import('@/app/server/database');
    await (getDatabase() as unknown as { $disconnect: () => Promise<void> }).$disconnect();
  }
}

void run().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
