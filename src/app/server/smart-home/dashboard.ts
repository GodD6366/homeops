import { createHash } from 'node:crypto';
import { z } from 'zod';

import { isFeatureActive } from '@/app/server/features/gating.server';
import { sendSystemNotification } from '@/app/server/notification.server';
import { getRepositories } from '@/app/server/repositories';
import { connection, haRead, liveHome, maintenance } from '@/app/server/smart-home/assistant';
import { hasHomeSettings, isDemoHome } from '@/app/server/smart-home/private-site';

import type { HomeEntity, HomeHistory, HomeTask, SmartHomeSnapshot } from '@/app/types/smart-home.type';

const HOUR = 3600000;
const DAY = HOUR * 24;
const dayOf = (time: number) => new Date(time + 8 * HOUR).toISOString().slice(0, 10);
const POINTS = z.array(
  z.array(
    z.object({
      entity_id: z.string().optional(),
      last_changed: z.string(),
      state: z.string(),
    }),
  ),
);
const SHARD = z.record(z.string(), z.array(z.object({ time: z.number(), value: z.number() })));
function source() {
  return 'smart-home-' + createHash('sha256').update(connection().origin).digest('hex').slice(0, 16);
}
function tracked(e: HomeEntity) {
  return (
    e.domain === 'sensor' &&
    (e.category === '能源' || e.category === '环境' || (e.category === '维护' && e.unit === '%'))
  );
}

/** 按上海自然日落库，每小时保留最后一次有效读数。电表记录上报时间，不推断账期。 */
async function archive(snapshot: SmartHomeSnapshot) {
  const { time, entities, warnings } = snapshot;
  const repo = getRepositories().appConfig;
  const prefix = source() + '-day-';
  const today = dayOf(time);
  const shards = new Map<string, HomeHistory>();
  for (const row of await repo.getJsonRange(prefix, dayOf(time - 29 * DAY), today)) {
    shards.set(row.day, SHARD.parse(row.value));
  }
  const dirty = new Set<string>();
  function add(id: string, ts: number, raw: string) {
    if (!Number.isFinite(ts) || !raw.trim() || !Number.isFinite(Number(raw))) return;
    const day = dayOf(ts);
    const shard = shards.get(day) ?? {};
    const readings = (shard[id] ??= []);
    const hour = Math.floor(ts / HOUR);
    const index = readings.findIndex((point) => Math.floor(point.time / HOUR) >= hour);
    const prev = readings[index];
    if (prev && Math.floor(prev.time / HOUR) === hour) {
      if (ts <= prev.time || prev.value === Number(raw)) return;
      readings[index] = { time: ts, value: Number(raw) };
    } else {
      readings.splice(index < 0 ? readings.length : index, 0, { time: ts, value: Number(raw) });
    }
    shards.set(day, shard);
    dirty.add(day);
  }
  const sensors = entities.filter(tracked);
  const last = Math.max(
    0,
    ...Array.from(shards.values()).flatMap((shard) =>
      Object.values(shard).map((points) => points.at(-1)?.time ?? 0),
    ),
  );
  const start = Math.max(last, time - 7 * DAY);
  const marker = source() + '-backfill';
  const retry = await repo.getJson(marker);
  const from = typeof retry === 'number' ? Math.max(time - 7 * DAY, retry) : start;
  let failed = false;
  if (time - from > 2 * HOUR) {
    const ids = sensors.filter((e) => /电表|温湿度|环境参数|TDS/.test(e.name)).map((e) => e.id);
    try {
      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        const query = new URLSearchParams({
          end_time: new Date(time).toISOString(),
          filter_entity_id: batch.join(','),
          minimal_response: '1',
          no_attributes: '1',
          skip_initial_state: '1',
        });
        const groups = POINTS.parse(
          await haRead('history/period/' + new Date(from).toISOString() + '?' + query),
        );
        for (const group of groups) {
          const id = group[0]?.entity_id;
          if (id && batch.includes(id))
            for (const point of group) add(id, Date.parse(point.last_changed), point.state);
        }
      }
    } catch {
      failed = true;
      warnings.push('HA 历史回填不完整，暂时仅展示已采集的数据。');
      await repo.upsertJson(marker, from);
    }
  }
  for (const e of sensors) add(e.id, time, e.state);
  for (const day of dirty) await repo.upsertJson(prefix + day, shards.get(day)!);
  if (!failed && retry !== null) await repo.delete(marker);
  const current = new Set(sensors.map((e) => e.id));
  const history: HomeHistory = {};
  for (const day of [...shards.keys()].sort()) {
    for (const [id, points] of Object.entries(shards.get(day)!)) {
      if (!current.has(id)) continue;
      (history[id] ??= []).push(...points);
    }
  }
  return history;
}

const PRIORITY = { 处理: 0, 核实: 1, 计划: 2 };
async function collect(): Promise<SmartHomeSnapshot> {
  const live = await liveHome();
  const tasks = live.entities
    .map(maintenance)
    .filter((t): t is HomeTask => Boolean(t))
    .sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority]);
  const snapshot: SmartHomeSnapshot = { ...live, tasks, history: {} };
  try {
    snapshot.history = await archive(snapshot);
  } catch {
    console.error('[smart-home] 读写历史快照失败');
    snapshot.warnings.push('历史快照不可用，当前仅显示实时读数。');
  }
  return snapshot;
}

let cache: SmartHomeSnapshot | undefined;
let pending: Promise<SmartHomeSnapshot> | undefined;
export function invalidateSmartHome() {
  cache = undefined;
}

export async function smartHomeDashboard(): Promise<SmartHomeSnapshot> {
  if (isDemoHome()) {
    const demo = await getRepositories().appConfig.getJson('demo-house');
    if (!demo) throw new Error('演示家庭尚未初始化');
    return { ...demo as unknown as SmartHomeSnapshot, time: Date.now() };
  }
  if (cache && Date.now() - cache.time < 15000) return cache;
  pending ??= collect()
    .then((result) => (cache = result))
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

/** 可选通知仅对连续两轮仍存在的事项发送一次，恢复后允许再次提醒。 */
async function notify(tasks: HomeTask[]) {
  const key = source() + '-alerts';
  const repo = getRepositories().appConfig;
  const old = z
    .record(z.string(), z.boolean())
    .catch({})
    .parse(await repo.getJson(key));
  const next: Record<string, boolean> = {};
  const fresh: HomeTask[] = [];
  for (const t of tasks) {
    const id = t.id + '/' + t.priority + '/' + t.reason;
    if (old[id] === false) fresh.push(t);
    next[id] = old[id] ?? false;
  }
  if (fresh.length) {
    const result = await sendSystemNotification({
      title: '智能家居 · ' + fresh.length + ' 项新待办',
      content: [...new Set(fresh.map((t) => t.reason))].join('、') + '，请在 HomeOps 查看详情。',
      group: '智能家居',
    });
    if (result.ok) for (const id in next) if (old[id] === false) next[id] = true;
  }
  if (JSON.stringify(old) !== JSON.stringify(next)) await repo.upsertJson(key, next);
}

export function startSmartHomeWorker() {
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      if (!(await isFeatureActive('smartHome')) || !hasHomeSettings()) return;
      const data = await smartHomeDashboard();
      if (process.env.HA_BARK_ENABLED === 'true') await notify(data.tasks);
    } catch {
      console.error('[smart-home] 采集失败，请检查 HA 连接与数据库');
    } finally {
      running = false;
    }
  }
  void run();
  setInterval(run, 15 * 60000).unref();
}
