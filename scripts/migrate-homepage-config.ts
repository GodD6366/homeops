import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { config as loadDotenv } from 'dotenv';
import { parse } from 'yaml';

type UnknownRecord = Record<string, unknown>;

interface LegacyService {
  name: string;
  icon: string | null;
  widget: UnknownRecord | null;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function readLegacyServices(value: unknown): LegacyService[] {
  if (!Array.isArray(value)) return [];
  const services: LegacyService[] = [];
  for (const group of value) {
    if (!isRecord(group)) continue;
    for (const entries of Object.values(group)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!isRecord(entry)) continue;
        for (const [name, service] of Object.entries(entry)) {
          if (!isRecord(service)) continue;
          services.push({
            name,
            icon: asString(service.icon),
            widget: isRecord(service.widget) ? service.widget : null,
          });
        }
      }
    }
  }
  return services;
}

function addSetting(updates: Map<string, string>, key: string, value: unknown): void {
  const stringValue = asString(value);
  if (stringValue) updates.set(key, stringValue);
}

function collectWidgetSettings(services: LegacyService[]): Map<string, string> {
  const updates = new Map<string, string>();
  addSetting(updates, 'LUCKY_URL', process.env.LUCKY_URL);
  addSetting(updates, 'LUCKY_OPEN_TOKEN', process.env.LUCKY_OPEN_TOKEN);

  for (const service of services) {
    const type = asString(service.widget?.type)?.toLowerCase();
    if (type === 'linkwarden') {
      addSetting(updates, 'LINKWARDEN_URL', service.widget?.url);
      addSetting(updates, 'LINKWARDEN_API_KEY', service.widget?.key);
    }
    if (type === 'proxmox') {
      addSetting(updates, 'PROXMOX_URL', service.widget?.url);
      addSetting(updates, 'PROXMOX_TOKEN_ID', service.widget?.username);
      addSetting(updates, 'PROXMOX_TOKEN_SECRET', service.widget?.password);
    }
  }
  return updates;
}

async function collectMilocoSettings(updates: Map<string, string>): Promise<void> {
  const path = process.env.MILOCO_CONFIG_PATH?.trim();
  if (!path) return;
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
    const server = isRecord(value) && isRecord(value.server) ? value.server : {};
    addSetting(updates, 'MILOCO_URL', server.url);
    addSetting(updates, 'MILOCO_TOKEN', server.token);
  } catch (error) {
    console.warn('未迁移 Miloco 配置:', error instanceof Error ? error.message : String(error));
  }
}

function legacyIconForCard(cardId: string, cardName: string, services: LegacyService[]): string | null {
  const aliases: Record<string, string[]> = {
    fnmedia: ['jellyfin'],
    uptime: ['uptime'],
    'pve-router': ['pverouter'],
  };
  const candidates = new Set([
    normalizeKey(cardId),
    normalizeKey(cardName),
    ...(aliases[cardId] ?? []),
  ]);
  return services.find((service) => candidates.has(normalizeKey(service.name)))?.icon ?? null;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { source: { type: 'string' }, 'dry-run': { type: 'boolean' } },
  });
  if (!values.source?.trim()) {
    throw new Error('请用 --source <services.yaml> 指定 Homepage 配置文件');
  }
  const isDryRun = values['dry-run'];
  const sourcePath = resolve(values.source);

  loadDotenv({ path: resolve('.env.local'), quiet: true });
  loadDotenv({ path: resolve('.env'), quiet: true });

  const source = parse(await readFile(sourcePath, 'utf8')) as unknown;
  const legacyServices = readLegacyServices(source);
  const settingUpdates = collectWidgetSettings(legacyServices);
  await collectMilocoSettings(settingUpdates);

  const { getHomeServices, saveHomeServices } = await import('@/app/server/home-services.server');
  const cards = await getHomeServices();
  let iconUpdates = 0;
  const migratedCards = cards.map((card) => {
    if (card.iconUrl) return card;
    const iconUrl = legacyIconForCard(card.id, card.name, legacyServices);
    if (!iconUrl) return card;
    iconUpdates += 1;
    return { ...card, iconUrl };
  });

  const summary = {
    sourcePath,
    settings: [...settingUpdates.keys()],
    iconUpdates,
    missing: [
      !settingUpdates.has('KARAKEEP_API_KEY') ? 'KARAKEEP_API_KEY' : null,
    ].filter((value): value is string => value !== null),
  };

  if (isDryRun) {
    console.log(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
    return;
  }

  const { updateAppSettings } = await import('@/app/server/app-config.server');
  await updateAppSettings([...settingUpdates].map(([key, value]) => ({ key, value })));
  if (iconUpdates > 0) await saveHomeServices(migratedCards);

  const { getHomeWidgets } = await import('@/app/server/home-widgets.server');
  const widgets = await getHomeWidgets();
  console.log(JSON.stringify({
    mode: 'migrated',
    ...summary,
    widgets: widgets.map(({ id, ok, error }) => ({ id, ok, error })),
  }, null, 2));
}

main().catch((error) => {
  console.error('迁移 Homepage 配置失败:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
