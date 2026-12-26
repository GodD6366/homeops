import type { OpenAiStatus } from '@/app/types/openai-status.type';
import styles from '@/app/ai-usage/ai-usage.module.css';

const STATUS_LABELS: Record<string, string> = {
  investigating: '调查中', identified: '已定位', monitoring: '观察中',
  resolved: '已恢复', completed: '已完成', unknown: '状态未知',
};

export function OpenAiStatusPanel({ status }: { status?: OpenAiStatus }) {
  const active = status?.incidents.filter((incident) => !incident.isResolved) ?? [];
  const recent = status?.incidents.filter((incident) => incident.isResolved).slice(0, 3) ?? [];
  // 无进行中事件时隐藏；从未同步成功的失败也不展示，避免官方源不可达时常驻报错
  if (active.length === 0 && (status === undefined || status.ok || !status.lastSuccessAt)) return null;
  const label = status && !status.ok ? '获取失败' : `${active.length} 起事件处理中`;
  const renderIncidents = (incidents: OpenAiStatus['incidents']) => incidents.map((incident) => (
    <li key={incident.id} className={styles.openaiIncident}>
      <div className={styles.openaiIncidentHeading}>
        <a href={incident.url} target="_blank" rel="noopener noreferrer">{incident.title} ↗</a>
        <span>{STATUS_LABELS[incident.status.toLowerCase()] ?? incident.status}</span>
      </div>
      <p>{incident.summary}</p>
      <time dateTime={new Date(incident.publishedAt).toISOString()}>
        事件更新时间 · {new Date(incident.publishedAt).toLocaleString('zh-CN')}
      </time>
    </li>
  ));
  return (
    <section className={styles.openaiStatusPanel} aria-label="OpenAI 官方状态">
      <div className={styles.openaiStatusHeading}>
        <h2>OpenAI 官方状态</h2>
        <span className={status?.ok && !active.length ? styles.openaiStatusQuiet : styles.openaiStatusAlert} role="status">{label}</span>
        <a href="https://status.openai.com/" target="_blank" rel="noopener noreferrer">官方状态页 ↗</a>
      </div>
      {!status?.ok && status?.error && <p role="alert">{status.error}{status.lastSuccessAt ? '，以下为上次成功获取的记录。' : '。'}</p>}
      {active.length > 0 && <ul className={styles.openaiIncidentList}>{renderIncidents(active)}</ul>}
      {recent.length > 0 && (
        <details className={styles.openaiRecent}>
          <summary>最近已恢复事件 · {recent.length}</summary>
          <ul className={styles.openaiIncidentList}>{renderIncidents(recent)}</ul>
        </details>
      )}
      <div className={styles.openaiStatusNote}>
        <span>官方 RSS 事件订阅 · 每分钟随大盘刷新 · 非实时可用性探测</span>
        {status?.lastSuccessAt && <span>最近同步 {new Date(status.lastSuccessAt).toLocaleString('zh-CN')}</span>}
        <a href="https://status.openai.com/feed.rss" target="_blank" rel="noopener noreferrer">RSS ↗</a>
      </div>
    </section>
  );
}
