import core from './data-core.js';

function getShardUrl(name) {
  return window.__PAGES_MANIFEST__?.shards?.[name] ?? `./data-${name}.js`;
}

const delta = Date.now() - core.generatedAt;
const houseOffset = Date.now() - core.routerUpdatedAt;

function shiftTimes(data) {
  if (!data || typeof data !== 'object') return;
  for (const [key, value] of Object.entries(data)) {
    if (
      typeof value === 'number' &&
      /(?:At|^t|time|timestamp|updated|rangeEnd|rangeStart)$/.test(key) &&
      value > 1e12 &&
      value < 3e12
    ) {
      data[key] += delta;
    } else {
      shiftTimes(value);
    }
  }
}

function unpackHistory(packed, offset) {
  const result = {};
  for (const [id, entry] of Object.entries(packed)) {
    if (Array.isArray(entry) && entry.length === 3 && Array.isArray(entry[2])) {
      const [start, step, values] = entry;
      const base = start + offset;
      result[id] = values.map((value, i) => ({ time: base + i * step, value }));
    } else if (Array.isArray(entry)) {
      const list = [];
      for (let i = 0; i < entry.length; i += 2) {
        list.push({ time: entry[i] + offset, value: entry[i + 1] });
      }
      result[id] = list;
    } else {
      result[id] = [];
    }
  }
  return result;
}

shiftTimes(core.api);

export const fixture = {
  generatedAt: core.generatedAt,
  routerUpdatedAt: core.routerUpdatedAt,
  protocol: core.protocol,
  capabilitiesCount: core.capabilitiesCount,
  api: { ...core.api },
  house: {},
  services: [],
  groups: [],
  builtInIds: [],
  widgets: [],
  widgetOptions: [],
  capabilities: [],
  containers: {},
};

const loaded = new Set();
const pending = new Map();
const hooks = new Map();

export function onShardLoaded(name, fn) {
  hooks.set(name, fn);
}

export function loadShard(name) {
  if (loaded.has(name)) return Promise.resolve(fixture);
  if (pending.has(name)) return pending.get(name);
  const url = getShardUrl(name);
  const task = import(/* @vite-ignore */ url)
    .then(({ default: shard }) => {
      if (shard.api) {
        shiftTimes(shard.api);
        Object.assign(fixture.api, shard.api);
      }
      if (name === 'smart') {
        const snapshot = shard.snapshot;
        snapshot.history = unpackHistory(shard.historyPacked, houseOffset);
        for (const entity of snapshot.entities) entity.updated += houseOffset;
        fixture.house.snapshot = snapshot;
      } else if (name === 'floorplan') {
        fixture.house.plan = shard.plan;
        fixture.house.bindings = shard.bindings;
        fixture.floorplan = shard.floorplan;
        fixture.mesh = shard.mesh;
        fixture.visitor = shard.visitor;
      } else if (name === 'home') {
        fixture.services = shard.services;
        fixture.groups = shard.groups;
        fixture.builtInIds = shard.builtInIds;
        fixture.widgets = shard.widgets;
        fixture.widgetOptions = shard.widgetOptions;
      } else if (name === 'docs') {
        fixture.capabilities = shard.capabilities;
      } else if (name === 'infra') {
        fixture.containers = shard.containers;
      } else if (name === 'netdash-tools') {
        fixture.trace = shard.trace;
      }
      loaded.add(name);
      hooks.get(name)?.(fixture);
      return fixture;
    })
    .finally(() => {
      pending.delete(name);
    });
  pending.set(name, task);
  return task;
}

export function shardForApiPath(path) {
  if (path === '/api/home/navigation') return null;
  if (path.startsWith('/api/home/') || path.startsWith('/api/v1/admin/home/')) return 'home';
  if (path.startsWith('/api/netdash/infra/')) return 'infra';
  if (
    path.startsWith('/api/netdash/route-trace') ||
    path.startsWith('/api/netdash/dns/') ||
    path.startsWith('/api/netdash/clash')
  ) {
    return 'netdash-tools';
  }
  if (path.startsWith('/api/netdash')) return 'netdash-main';
  if (path.startsWith('/api/ai-usage') || path.startsWith('/api/v1/admin/ai-usage/')) return 'ai';
  if (
    path.startsWith('/api/settings') ||
    path.startsWith('/api/ai-config') ||
    path.startsWith('/api/v1/admin/features') ||
    path.startsWith('/api/v1/admin/security/tokens') ||
    path.startsWith('/api/v1/admin/backups')
  ) {
    return 'admin';
  }
  return null;
}
