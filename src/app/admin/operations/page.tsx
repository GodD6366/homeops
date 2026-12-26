import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { getNetDashRecoveryStatus } from '@/app/server/netdash-recovery.server';

import type { NetDashOperationStatus, NetDashOperationType } from '@/app/server/netdash-recovery.server';

const ACTIONS: Record<NetDashOperationType, string> = {
  'router-wan-redial': 'WAN 重拨',
  'router-reboot': '网关重启',
  'service-restart': '服务重启',
  'configuration-change': '配置变更',
  diagnostic: '网络诊断',
};

const STATUS: Record<NetDashOperationStatus, string> = {
  pending: '待执行',
  scheduled: '已安排',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
};

function statusBadgeStyle(status: NetDashOperationStatus) {
  if (status === 'succeeded') {
    return { background: 'var(--u5-ok-soft)', color: 'var(--u5-ok)' };
  }
  if (status === 'failed') {
    return { background: 'var(--u5-bad-soft)', color: 'var(--u5-bad)' };
  }
  if (status === 'pending' || status === 'scheduled') {
    return { background: 'var(--u5-warn-soft)', color: 'var(--u5-warn)' };
  }
  return { background: 'var(--u5-subtle)', color: 'var(--u5-ink-2)' };
}

const TIME = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'short',
  timeStyle: 'medium',
  hour12: false,
});

/** 操作记录与自动恢复共用持久化历史，查看时不触发主动探测。 */
export default async function OperationsPage() {
  const auth = await getSessionAuthContext(await headers());
  if (!auth.authenticated) redirect('/login');
  if (!auth.isOwner || !(await isFeatureEnabled('netdash'))) redirect('/homepage');
  const history = await getNetDashRecoveryStatus().catch((error) => {
    console.error('读取网络操作记录失败', error);
    return null;
  });
  const rows = history?.state.actions.slice().sort((a, b) => b.createdAt - a.createdAt);

  return (
    <AdminConsoleShell
      eyebrow="SYSTEM / OPERATIONS"
      title="操作日志"
      description="最近的网络管理和自动恢复记录，时间按上海时区显示"
    >
      {!rows ? (
        <div className="u5-alert u5-alert-bad" role="alert">
          无法读取操作日志，请稍后重试。
        </div>
      ) : !rows.length ? (
        <div className="u5-panel px-4 py-10 text-center text-[12px] text-[var(--u5-ink-3)]">
          暂无操作记录
        </div>
      ) : (
        <section className="u5-panel overflow-hidden" aria-label="操作历史记录">
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--u5-hairline)]">
            <h2 className="u5-sec-title">操作历史</h2>
            <span
              className="u5-badge u5-mono"
              style={{ background: 'var(--u5-subtle)', color: 'var(--u5-ink-2)' }}
            >
              共 {rows.length} 条
            </span>
          </div>
          <div className="w-full overflow-x-auto">
            <table className="u5-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作类型</th>
                  <th>触发来源</th>
                  <th>原因与执行结果</th>
                  <th className="text-right">状态</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="u5-mono text-[var(--u5-ink-2)] whitespace-nowrap">
                      <time dateTime={new Date(row.createdAt).toISOString()}>
                        {TIME.format(row.createdAt)}
                      </time>
                    </td>
                    <td className="font-semibold text-[var(--u5-ink)] whitespace-nowrap">
                      {ACTIONS[row.operation]}
                    </td>
                    <td className="text-[var(--u5-ink-2)] whitespace-nowrap">
                      <span
                        className="u5-badge"
                        style={
                          row.source === 'automatic'
                            ? { background: 'var(--u5-selected)', color: 'var(--u5-blue)' }
                            : { background: 'var(--u5-subtle)', color: 'var(--u5-ink-2)' }
                        }
                      >
                        {row.source === 'automatic' ? '自动恢复' : row.actor}
                      </span>
                    </td>
                    <td className="min-w-[240px]">
                      <div className="text-[var(--u5-ink)] break-words">{row.reason}</div>
                      {(row.outcome || row.error) && (
                        <div
                          className="mt-1 text-[11px] break-words"
                          style={{ color: row.error ? 'var(--u5-bad)' : 'var(--u5-ink-3)' }}
                        >
                          {row.error || row.outcome}
                        </div>
                      )}
                    </td>
                    <td className="text-right whitespace-nowrap">
                      <span className="u5-badge" style={statusBadgeStyle(row.status)}>
                        {STATUS[row.status]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </AdminConsoleShell>
  );
}
