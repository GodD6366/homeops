import type {
  InfraHostInput,
  InfraHostPublic,
  InfraHostRole,
  InfraHostSuggestion,
  InfraSshAuthType,
  InfraTransport,
} from '@/app/types/netdash-infra.type';

/** 基础设施界面共用格式化、标签与脱敏请求工具。 */

export const ROLE_LABELS: Record<InfraHostRole, string> = {
  'nas-fnos': '飞牛 NAS (fnOS)',
  server: '通用服务器',
  docker: 'Docker 宿主机',
  hypervisor: '虚拟化宿主机 (PVE)',
  router: '路由网关',
};

export const TRANSPORT_LABELS: Record<InfraTransport, string> = {
  ssh: 'SSH 受控连接',
  local: '本机只读采集',
  proxmox: 'Proxmox VE API',
  openwrt: 'OpenWrt ubus',
};

export const SSH_AUTH_LABELS: Record<InfraSshAuthType, string> = {
  'key-inline': '托管私钥（服务端加密存储）',
  'key-file': '服务端私钥文件路径',
  agent: 'SSH Agent / 服务端默认密钥',
};

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const abs = Math.abs(bytes);
  const idx = Math.min(units.length - 1, Math.floor(Math.log(abs) / Math.log(1024)));
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(digits)} ${units[idx]}`;
}

export function formatRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const mins = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

export function formatPowerOnHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return '—';
  const days = Math.floor(hours / 24);
  if (days >= 1) return `${hours.toLocaleString('zh-CN')} h（约 ${days} 天）`;
  return `${hours.toLocaleString('zh-CN')} h`;
}

export function tempSeverity(tempC: number | null | undefined): 'ok' | 'warn' | 'danger' | 'none' {
  if (tempC === null || tempC === undefined || !Number.isFinite(tempC)) return 'none';
  if (tempC >= 70) return 'danger';
  if (tempC >= 55) return 'warn';
  return 'ok';
}

export function diskTempSeverity(tempC: number | null | undefined): 'ok' | 'warn' | 'danger' | 'none' {
  if (tempC === null || tempC === undefined || !Number.isFinite(tempC)) return 'none';
  if (tempC >= 60) return 'danger';
  if (tempC >= 50) return 'warn';
  return 'ok';
}

export function pctSeverity(pct: number | null | undefined): 'ok' | 'warn' | 'danger' | 'none' {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'none';
  if (pct >= 90) return 'danger';
  if (pct >= 75) return 'warn';
  return 'ok';
}

export function emptyHostDraft(): InfraHostInput {
  return {
    name: '',
    description: '',
    role: 'server',
    transport: 'ssh',
    enabled: true,
    serviceHostTag: '',
    capabilities: { metrics: true, docker: true, drive: false },
    sshHost: '',
    sshPort: 22,
    sshUser: 'root',
    sshAuthType: 'key-inline',
    sshKeyPath: '',
    sshPrivateKey: '',
    knownHostKey: '',
    sudoDocker: false,
    sudoSmart: false,
    apiUrl: '',
    useEnvProxmox: true,
    proxmoxTokenId: '',
    proxmoxTokenSecret: '',
    tlsInsecure: true,
  };
}

export function hostToDraft(host: InfraHostPublic): InfraHostInput {
  return {
    id: host.id,
    name: host.name,
    description: host.description,
    role: host.role,
    transport: host.transport,
    enabled: host.enabled,
    serviceHostTag: host.serviceHostTag,
    capabilities: { ...host.capabilities },
    sshHost: host.sshHost,
    sshPort: host.sshPort,
    sshUser: host.sshUser,
    sshAuthType: host.sshAuthType,
    sshKeyPath: host.sshKeyPath,
    sshPrivateKey: '',
    clearSshPrivateKey: false,
    knownHostKey: undefined,
    clearKnownHostKey: false,
    sudoDocker: host.sudoDocker,
    sudoSmart: host.sudoSmart,
    apiUrl: host.apiUrl,
    useEnvProxmox: host.useEnvProxmox,
    proxmoxGuestId: host.proxmoxGuestId,
    proxmoxTokenId: host.proxmoxTokenId,
    proxmoxTokenSecret: '',
    clearProxmoxTokenSecret: false,
    tlsInsecure: host.tlsInsecure,
  };
}

export function suggestionToDraft(suggestion: InfraHostSuggestion): InfraHostInput {
  const base = emptyHostDraft();
  return {
    ...base,
    name: suggestion.name,
    description: suggestion.hint,
    role: suggestion.role,
    transport: suggestion.transport,
    serviceHostTag: suggestion.serviceHostTag,
    capabilities: { ...suggestion.capabilities },
    sshHost: suggestion.transport === 'ssh' ? suggestion.suggestedHost : '',
    sshUser: suggestion.role === 'nas-fnos' ? 'root' : 'root',
    sudoDocker: suggestion.role === 'nas-fnos',
    sudoSmart: suggestion.role === 'nas-fnos',
    useEnvProxmox: suggestion.transport === 'proxmox',
  };
}

export async function fetchApiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  let payload: { success?: boolean; data?: T & { message?: string }; error?: { message?: string } } = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok || payload.success === false) {
    const msg = payload.error?.message || payload.data?.message || `请求失败 (${response.status})`;
    throw new Error(msg);
  }
  return (payload.data as T);
}
