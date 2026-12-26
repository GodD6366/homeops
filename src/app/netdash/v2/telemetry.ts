export interface DeviceOwnerPerson {
  id: string;
  name: string;
  color: string;
  order: number;
}

export interface DeviceOwnersSnapshot {
  people: DeviceOwnerPerson[];
  assignments: Record<string, string>;
  updatedAt: number;
}

/** 嵌入页只接收展示所需的字段，不传递凭据、路由器配置或原始响应。 */
export interface Telemetry {
  demo?: boolean;
  apAddresses?: Record<string, string>;
  canOpenFloorplan?: boolean;
  mesh?: MeshSnapshot | null;
  canEdit?: boolean;
  deviceOwners?: DeviceOwnersSnapshot;
  sampledAt: number;
  paused: boolean;
  stale: boolean;
  disabled: boolean;
  source: string;
  model?: string;
  firmware?: string;
  uptime?: number;
  temperature?: number;
  memory?: number;
  cpu?: number;
  online?: number;
  connections?: number;
  up?: number;
  down?: number;
  volumeBytes?: number;
  history: { at: number; up: number; down: number }[];
  clients: {
    id: string; name: string; mac: string; ip: string; managed?: boolean; online: boolean;
    up?: number; down?: number; ownerId?: string; ownerName?: string; ownerColor?: string;
  }[];
  mihomo?: ProxySnapshot;
  proxyUnavailable?: boolean;
  timeline: { id: number; lastSeenAt: number; title: string; severity: string }[];
  proxy?: { enabled: boolean; version: string };
  dns: string;
  rules?: number;
  cacheHit?: number;
  pings: { id: string; label: string; host: string; latencyMs?: number; lost?: boolean }[];
  events: { id: string; time: string; severity: 'critical' | 'warning' | 'info'; message: string }[];
}

export interface ProxySnapshot {
  demoHistory?: {
    rates: {at: number; up: number; down: number}[];
    periods: Record<'24h' | '7d' | '30d' | '90d', number[]>;
  };
  sampledAt: number;
  mode?: 'global' | 'direct' | 'rule';
  memory?: number;
  catalog: {
    name: string; selected: string; all?: string[]; type: string;
    alive?: boolean; delay: number | null;
  }[];
  rules: { name: string; ruleCount: number; behavior: string }[];
  rows: {
    id: string; client: string; domain: string; address: string;
    path: string[]; rule: string; network: string; port: number; country?: string;
    bytes: number; download: number; upload: number; up: number | null; down: number | null;
    start: number | null;
  }[];
}

export type MeshBand = 'wired' | '5g' | '2.4g';

export interface MeshDevice {
  band?: MeshBand;
  mac: string;
  ip: string;
  name: string;
  up?: number;
  down?: number;
}

export interface MeshSnapshot {
  stationCounts?: { '5g': number; '2.4g': number };
  sampledAt: number;
  nodes: {
    ip: string;
    model: string;
    clients: number | null;
    devices?: MeshDevice[];
    uplink: 'root' | 'wired' | 'wireless' | 'unknown';
  }[];
}
