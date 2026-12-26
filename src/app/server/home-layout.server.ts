import { z } from 'zod';

import { getRepositories } from '@/app/server/repositories';

import type { JsonValue } from '@/app/server/repositories/types';

export const HOME_LAYOUT_SECTION_IDS = ['network', 'widgets', 'links'] as const;

export type HomeLayoutSectionId = (typeof HOME_LAYOUT_SECTION_IDS)[number];

export interface HomeLayoutSectionConfig {
  id: HomeLayoutSectionId;
  visible: boolean;
}

export interface HomeLayoutConfig {
  version: 1;
  sections: HomeLayoutSectionConfig[];
}

export const DEFAULT_HOME_LAYOUT: HomeLayoutConfig = {
  version: 1,
  sections: [
    { id: 'network', visible: true },
    { id: 'widgets', visible: true },
    { id: 'links', visible: true },
  ],
};

const VALID_SECTION_IDS = new Set<string>(HOME_LAYOUT_SECTION_IDS);
const USER_ID_PATTERN = /^[a-zA-Z0-9._:@-]{1,128}$/;

const sectionSchema = z.strictObject({
  // 旧版页面仍可能提交已退役的测速栏，接受旧字段并在保存时忽略。
  id: z.enum([...HOME_LAYOUT_SECTION_IDS, 'speed']),
  visible: z.boolean(),
});

const layoutInputSchema = z.strictObject({
  sections: z.array(sectionSchema).min(1).max(HOME_LAYOUT_SECTION_IDS.length + 1),
});

const globalLayoutCache = globalThis as typeof globalThis & {
  homeLayoutCacheV1?: Map<string, HomeLayoutConfig>;
};

function getCache(): Map<string, HomeLayoutConfig> {
  globalLayoutCache.homeLayoutCacheV1 ??= new Map<string, HomeLayoutConfig>();
  return globalLayoutCache.homeLayoutCacheV1;
}

function cloneLayout(layout: HomeLayoutConfig): HomeLayoutConfig {
  return {
    version: 1,
    sections: layout.sections.map((section) => ({ ...section })),
  };
}

function configKeyForUser(userId: string): string {
  const safeId = userId.trim();
  if (!USER_ID_PATTERN.test(safeId)) {
    throw new Error('无效的用户标识');
  }
  return `home-layout:user:${safeId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 归一化持久化读取的布局数据：去重、保留既有顺序并补全新增默认区块。 */
export function normalizeHomeLayout(raw: unknown): HomeLayoutConfig {
  const sourceSections = isRecord(raw) && Array.isArray(raw.sections) ? raw.sections : null;
  if (!sourceSections) return cloneLayout(DEFAULT_HOME_LAYOUT);

  const seen = new Set<HomeLayoutSectionId>();
  const sections: HomeLayoutSectionConfig[] = [];

  for (const item of sourceSections) {
    if (!isRecord(item) || typeof item.id !== 'string' || !VALID_SECTION_IDS.has(item.id)) continue;
    const id = item.id as HomeLayoutSectionId;
    if (seen.has(id)) continue;
    seen.add(id);
    sections.push({
      id,
      visible: item.visible !== false,
    });
  }

  for (const fallback of DEFAULT_HOME_LAYOUT.sections) {
    if (!seen.has(fallback.id)) {
      sections.push({ ...fallback });
    }
  }

  return { version: 1, sections };
}

/** 校验客户端提交的首页布局配置，不允许未知或重复的区块 ID。 */
export function parseHomeLayoutInput(raw: unknown): HomeLayoutConfig {
  const candidate = isRecord(raw) && isRecord(raw.layout) ? raw.layout : raw;
  const parsed = layoutInputSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error('首页布局配置格式无效，请检查区块列表');
  }

  const seen = new Set<HomeLayoutSectionId>();
  const sections: HomeLayoutSectionConfig[] = [];
  for (const item of parsed.data.sections) {
    if (item.id === 'speed') continue;
    if (seen.has(item.id)) {
      throw new Error(`区块 ${item.id} 重复`);
    }
    seen.add(item.id);
    sections.push({ id: item.id, visible: item.visible });
  }

  for (const fallback of DEFAULT_HOME_LAYOUT.sections) {
    if (!seen.has(fallback.id)) {
      sections.push({ ...fallback });
    }
  }

  return { version: 1, sections };
}

/** 读取指定用户的首页布局配置，未保存过时返回默认布局。 */
export async function getUserHomeLayout(userId: string): Promise<HomeLayoutConfig> {
  const key = configKeyForUser(userId);
  const cached = getCache().get(key);
  if (cached) return cloneLayout(cached);

  try {
    const raw = await getRepositories().appConfig.getJson(key);
    const normalized = normalizeHomeLayout(raw);
    getCache().set(key, cloneLayout(normalized));
    return normalized;
  } catch (error) {
    console.error('读取用户首页布局配置失败，使用默认布局:', error);
    return cloneLayout(DEFAULT_HOME_LAYOUT);
  }
}

/** 校验并持久化指定用户的首页布局配置。 */
export async function saveUserHomeLayout(userId: string, raw: unknown): Promise<HomeLayoutConfig> {
  const key = configKeyForUser(userId);
  const next = parseHomeLayoutInput(raw);
  const stored: JsonValue = {
    version: next.version,
    sections: next.sections.map((section) => ({
      id: section.id,
      visible: section.visible,
    })),
  };
  await getRepositories().appConfig.upsertJson(key, stored);
  getCache().set(key, cloneLayout(next));
  return cloneLayout(next);
}
