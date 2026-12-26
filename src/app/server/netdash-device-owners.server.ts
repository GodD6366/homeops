import { randomUUID } from 'node:crypto';

import {
  getNetDashCachedResult,
  invalidateNetDashCache,
  NETDASH_CACHE_KEYS,
  setNetDashCachedResult,
} from '@/app/server/netdash-cache.server';
import { normalizeNetDashMac } from '@/app/server/netdash-config.server';
import { getRepositories } from '@/app/server/repositories';
import type { JsonValue } from '@/app/server/repositories/types';

export const DEVICE_OWNER_COLORS = [
  'blue',
  'emerald',
  'violet',
  'amber',
  'rose',
  'cyan',
  'indigo',
  'teal',
] as const;

export type DeviceOwnerColor = (typeof DEVICE_OWNER_COLORS)[number];

export interface NetDashDevicePerson {
  id: string;
  name: string;
  color: DeviceOwnerColor;
  order: number;
}

export interface NetDashDeviceOwnersConfig {
  people: NetDashDevicePerson[];
  /** key 为规范化大写 MAC（AA:BB:CC:DD:EE:FF），value 为 person.id */
  assignments: Record<string, string>;
  updatedAt: number;
}

export const DEFAULT_DEVICE_OWNERS_CONFIG: NetDashDeviceOwnersConfig = {
  people: [],
  assignments: {},
  updatedAt: 0,
};

const CONFIG_KEY = 'device-owners';
const MAX_PEOPLE = 50;
const MAX_ASSIGNMENTS = 500;
const MAX_NAME_LENGTH = 32;
const PERSON_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const COLOR_SET = new Set<string>(DEVICE_OWNER_COLORS);

function normalizeColor(value: unknown, fallbackIndex: number): DeviceOwnerColor {
  if (typeof value === 'string' && COLOR_SET.has(value)) {
    return value as DeviceOwnerColor;
  }
  return DEVICE_OWNER_COLORS[fallbackIndex % DEVICE_OWNER_COLORS.length];
}

function createPersonId(): string {
  return `p_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/** 宽松归一化（用于读取历史库配置，永不抛错）。 */
export function normalizeDeviceOwnersConfig(value: unknown): NetDashDeviceOwnersConfig {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  const rawPeople = Array.isArray(raw.people) ? raw.people : [];
  const people: NetDashDevicePerson[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  for (const item of rawPeople) {
    if (people.length >= MAX_PEOPLE) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH) continue;
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    const rawId = typeof record.id === 'string' ? record.id.trim() : '';
    const id = PERSON_ID_PATTERN.test(rawId) && !seenIds.has(rawId) ? rawId : createPersonId();
    const order = typeof record.order === 'number' && Number.isFinite(record.order)
      ? Math.trunc(record.order)
      : people.length;
    seenIds.add(id);
    seenNames.add(nameKey);
    people.push({
      id,
      name,
      color: normalizeColor(record.color, people.length),
      order,
    });
  }

  people.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-CN'));
  people.forEach((person, index) => {
    person.order = index;
  });

  const validIds = new Set(people.map((person) => person.id));
  const assignments: Record<string, string> = {};
  const rawAssignments = raw.assignments && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)
    ? (raw.assignments as Record<string, unknown>)
    : {};

  for (const [rawMac, rawPersonId] of Object.entries(rawAssignments)) {
    if (Object.keys(assignments).length >= MAX_ASSIGNMENTS) break;
    const mac = normalizeNetDashMac(rawMac);
    if (!mac || typeof rawPersonId !== 'string') continue;
    const personId = rawPersonId.trim();
    if (!validIds.has(personId)) continue;
    assignments[mac] = personId;
  }

  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
    ? Math.trunc(raw.updatedAt)
    : 0;

  return { people, assignments, updatedAt };
}

/** 严格校验写入载荷，拒绝重名、空名、超限和非法 MAC。 */
export function validateDeviceOwnersInput(
  value: unknown,
  now = Date.now(),
): { ok: true; data: NetDashDeviceOwnersConfig } | { ok: false; error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: '请求体必须是 JSON 对象' };
  }
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.people)) {
    return { ok: false, error: '缺少成员列表 people' };
  }
  if (raw.people.length > MAX_PEOPLE) {
    return { ok: false, error: `成员数量不能超过 ${MAX_PEOPLE} 个` };
  }

  const people: NetDashDevicePerson[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  for (let index = 0; index < raw.people.length; index++) {
    const item = raw.people[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: '成员条目格式无效' };
    }
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) {
      return { ok: false, error: '成员姓名不能为空' };
    }
    if (name.length > MAX_NAME_LENGTH) {
      return { ok: false, error: `成员姓名不能超过 ${MAX_NAME_LENGTH} 个字符` };
    }
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) {
      return { ok: false, error: `成员「${name}」重复，请使用不同名称` };
    }
    const rawId = typeof record.id === 'string' ? record.id.trim() : '';
    let id: string;
    if (rawId) {
      if (!PERSON_ID_PATTERN.test(rawId)) {
        return { ok: false, error: `成员「${name}」标识格式无效` };
      }
      if (seenIds.has(rawId)) {
        return { ok: false, error: `成员标识「${rawId}」重复` };
      }
      id = rawId;
    } else {
      id = createPersonId();
      while (seenIds.has(id)) id = createPersonId();
    }
    if (record.color !== undefined && (typeof record.color !== 'string' || !COLOR_SET.has(record.color))) {
      return { ok: false, error: `成员「${name}」颜色配置无效` };
    }
    const order = typeof record.order === 'number' && Number.isFinite(record.order)
      ? Math.trunc(record.order)
      : index;
    seenIds.add(id);
    seenNames.add(nameKey);
    people.push({
      id,
      name,
      color: normalizeColor(record.color, index),
      order,
    });
  }

  people.sort((a, b) => a.order - b.order);
  people.forEach((person, index) => {
    person.order = index;
  });

  const validIds = new Set(people.map((person) => person.id));
  const assignments: Record<string, string> = {};
  if (raw.assignments !== undefined) {
    if (!raw.assignments || typeof raw.assignments !== 'object' || Array.isArray(raw.assignments)) {
      return { ok: false, error: '设备归属映射 assignments 格式无效' };
    }
    const entries = Object.entries(raw.assignments as Record<string, unknown>);
    if (entries.length > MAX_ASSIGNMENTS) {
      return { ok: false, error: `设备归属映射数量不能超过 ${MAX_ASSIGNMENTS} 条` };
    }
    for (const [rawMac, rawPersonId] of entries) {
      const mac = normalizeNetDashMac(rawMac);
      if (!mac) {
        return { ok: false, error: `设备 MAC 地址格式无效：${rawMac}` };
      }
      if (rawPersonId === null || rawPersonId === '') continue;
      if (typeof rawPersonId !== 'string') {
        return { ok: false, error: `设备 ${mac} 的归属成员无效` };
      }
      const personId = rawPersonId.trim();
      if (!personId) continue;
      // 若成员已被移除则自动解绑，保持前端删除成员 + 保存流畅。
      if (validIds.has(personId)) {
        assignments[mac] = personId;
      }
    }
  }

  return {
    ok: true,
    data: {
      people,
      assignments,
      updatedAt: now,
    },
  };
}

export async function getNetDashDeviceOwners(): Promise<NetDashDeviceOwnersConfig> {
  return getNetDashCachedResult(
    NETDASH_CACHE_KEYS.deviceOwners,
    Number.POSITIVE_INFINITY,
    async () => {
      try {
        const value = await getRepositories().netdash.getConfigJson(CONFIG_KEY);
        return normalizeDeviceOwnersConfig(value);
      } catch (error) {
        console.error('读取设备归属配置失败:', error);
        return DEFAULT_DEVICE_OWNERS_CONFIG;
      }
    },
  );
}

async function persistDeviceOwners(config: NetDashDeviceOwnersConfig): Promise<NetDashDeviceOwnersConfig> {
  await getRepositories().netdash.upsertConfigJson(CONFIG_KEY, config as unknown as JsonValue);
  setNetDashCachedResult(NETDASH_CACHE_KEYS.deviceOwners, config, Number.POSITIVE_INFINITY);
  invalidateNetDashCache(NETDASH_CACHE_KEYS.aggregate);
  return config;
}

export async function saveNetDashDeviceOwners(
  value: unknown,
  now = Date.now(),
): Promise<{ ok: true; data: NetDashDeviceOwnersConfig } | { ok: false; error: string }> {
  const validated = validateDeviceOwnersInput(value, now);
  if (!validated.ok) return validated;
  const saved = await persistDeviceOwners(validated.data);
  return { ok: true, data: saved };
}

export async function assignNetDashDeviceOwner(
  rawMac: string,
  rawPersonId: string | null,
  now = Date.now(),
): Promise<{ ok: true; data: NetDashDeviceOwnersConfig } | { ok: false; error: string }> {
  const mac = normalizeNetDashMac(rawMac);
  if (!mac) return { ok: false, error: '设备 MAC 地址格式无效' };

  const current = await getNetDashDeviceOwners();
  const nextAssignments = { ...current.assignments };
  const personId = typeof rawPersonId === 'string' ? rawPersonId.trim() : '';

  if (!personId) {
    delete nextAssignments[mac];
  } else {
    if (!current.people.some((person) => person.id === personId)) {
      return { ok: false, error: '目标成员不存在' };
    }
    if (!Object.hasOwn(nextAssignments, mac) && Object.keys(nextAssignments).length >= MAX_ASSIGNMENTS) {
      return { ok: false, error: `设备归属映射数量不能超过 ${MAX_ASSIGNMENTS} 条` };
    }
    nextAssignments[mac] = personId;
  }

  const next: NetDashDeviceOwnersConfig = {
    people: current.people,
    assignments: nextAssignments,
    updatedAt: now,
  };
  const saved = await persistDeviceOwners(next);
  return { ok: true, data: saved };
}
