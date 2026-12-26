import { isDemoHome } from '@/app/server/smart-home/private-site';
import { readDemoInfra } from '@/app/server/demo-infra.server';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getHomeServices } from '@/app/server/home-services.server';
import { invalidateNetDashCache } from '@/app/server/netdash-cache.server';
import { getRepositories } from '@/app/server/repositories';
import {
  decryptSecret,
  encryptSecret,
  getEncryptionState,
  isEncryptedSecret,
  warnPlaintextSecrets,
} from '@/app/server/security/config-encryption.server';

import type { JsonValue } from '@/app/server/repositories/types';
import type {
  InfraCapabilities,
  InfraHostInput,
  InfraHostPublic,
  InfraHostRole,
  InfraHostSuggestion,
  InfraSshAuthType,
  InfraTransport,
} from '@/app/types/netdash-infra.type';

/**
 * 多主机基础设施配置存储（app_configs key: netdash-infra-hosts）。
 *
 * - 敏感凭据（SSH 托管私钥、Proxmox Token Secret）使用 config-encryption.server.ts 加密落库；
 * - 面向前端与 MCP 的读取全部经 toPublicInfraHost 脱敏；
 * - SSH 主机必须保存经过校验的 knownHostKey（支持 StrictHostKeyChecking=yes）。
 */

const CONFIG_KEY = 'netdash-infra-hosts';
const CONFIG_VERSION = 1;
const MAX_HOSTS = 32;
const MAX_PRIVATE_KEY_LENGTH = 32_768;
const MAX_KNOWN_HOST_LINES = 6;

const VALID_TRANSPORTS = new Set<InfraTransport>(['ssh', 'local', 'proxmox', 'openwrt']);
const VALID_ROLES = new Set<InfraHostRole>(['server', 'nas-fnos', 'docker', 'hypervisor', 'router']);
const VALID_SSH_AUTH_TYPES = new Set<InfraSshAuthType>(['key-inline', 'key-file', 'agent']);
const ALLOWED_SSH_KEY_TYPES = new Set([
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'ssh-rsa',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
]);

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SSH_USER_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const HOSTNAME_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export interface StoredInfraHostRecord {
  id: string;
  name: string;
  description: string;
  role: InfraHostRole;
  transport: InfraTransport;
  enabled: boolean;
  serviceHostTag: string;
  capabilities: InfraCapabilities;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  sshAuthType: InfraSshAuthType;
  sshKeyPath: string;
  encryptedPrivateKey: string;
  knownHostKey: string;
  hostKeyFingerprint: string;
  sudoDocker: boolean;
  sudoSmart: boolean;
  apiUrl: string;
  useEnvProxmox: boolean;
  proxmoxGuestId?: number;
  proxmoxTokenId: string;
  encryptedProxmoxTokenSecret: string;
  tlsInsecure: boolean;
  createdAt: number;
  updatedAt: number;
}

interface StoredInfraConfig {
  version: number;
  hosts: StoredInfraHostRecord[];
}

const globalState = globalThis as typeof globalThis & {
  netdashInfraHostsCache?: {
    hosts: StoredInfraHostRecord[];
    loadedAt: number;
    loading: Promise<StoredInfraHostRecord[]> | null;
  };
};

function getCache() {
  globalState.netdashInfraHostsCache ??= {
    hosts: [],
    loadedAt: 0,
    loading: null,
  };
  return globalState.netdashInfraHostsCache;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function validateSshHostAddress(raw: string): string {
  const value = raw.trim().replace(/^\[|\]$/g, '');
  if (!value || value.length > 253) throw new Error('SSH 主机地址不能为空');
  if (value.startsWith('-') || /[\s@:/\\'"`;$|&<>]/.test(value) && isIP(value) !== 6) {
    throw new Error('SSH 主机地址格式无效');
  }
  if (isIP(value) === 4 || isIP(value) === 6) return value;
  if (!HOSTNAME_PATTERN.test(value)) {
    throw new Error('SSH 主机地址必须是合法的 IP 或域名');
  }
  return value;
}

export function validateSshPort(raw: unknown): number {
  const port = raw === undefined || raw === null || raw === '' ? 22 : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SSH 端口必须是 1–65535 之间的整数');
  }
  return port;
}

export function validateSshUser(raw: string): string {
  const user = raw.trim();
  if (!user || user.startsWith('-') || !SSH_USER_PATTERN.test(user)) {
    throw new Error('SSH 用户名格式无效（仅支持字母、数字、点、下划线和连字符）');
  }
  return user;
}

export function validateSshKeyPath(raw: string): string {
  const keyPath = raw.trim();
  if (!keyPath) throw new Error('请填写服务端私钥文件路径');
  if (!keyPath.startsWith('/') || keyPath.startsWith('-') || /[\0\r\n]/.test(keyPath) || keyPath.length > 512) {
    throw new Error('私钥文件路径必须是有效的服务端绝对路径');
  }
  return keyPath;
}

export function computeSshKeyFingerprint(keyBlobBase64: string): string {
  const digest = createHash('sha256')
    .update(Buffer.from(keyBlobBase64, 'base64'))
    .digest('base64')
    .replace(/=+$/, '');
  return `SHA256:${digest}`;
}

export function formatKnownHostTarget(host: string, port: number): string {
  const normalizedHost = isIP(host) === 6 ? `[${host}]` : host;
  if (port === 22) return host;
  return `[${normalizedHost.replace(/^\[|\]$/g, '')}]:${port}`;
}

/**
 * 校验并标准化 OpenSSH 主机公钥 / known_hosts 文本。
 * 支持两种输入：
 * 1) `ssh-keyscan` 输出的完整 known_hosts 行：`<host> <keyType> <base64>`
 * 2) 纯公钥行：`<keyType> <base64> [comment]`
 * 返回标准化后的多行 known_hosts 文本及首选 SHA256 指纹。
 */
export function normalizeKnownHostKeys(
  raw: string,
  sshHost: string,
  sshPort: number,
): { knownHostKey: string; primaryFingerprint: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  if (lines.length === 0) {
    throw new Error('请提供 SSH 主机公钥（可点击「扫描主机密钥」获取并核对指纹）');
  }
  if (lines.length > MAX_KNOWN_HOST_LINES) {
    throw new Error(`主机公钥最多保存 ${MAX_KNOWN_HOST_LINES} 条`);
  }

  const target = formatKnownHostTarget(sshHost, sshPort);
  const parsed: Array<{ keyType: string; blob: string; fingerprint: string; line: string }> = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const parts = line.split(/\s+/);
    let keyType = '';
    let blob = '';
    if (parts.length >= 2 && ALLOWED_SSH_KEY_TYPES.has(parts[0])) {
      keyType = parts[0];
      blob = parts[1];
    } else if (parts.length >= 3 && ALLOWED_SSH_KEY_TYPES.has(parts[1])) {
      keyType = parts[1];
      blob = parts[2];
    } else {
      throw new Error('SSH 主机公钥格式无效（需要 ed25519 / ecdsa / rsa 公钥或 ssh-keyscan 输出）');
    }
    if (!BASE64_PATTERN.test(blob) || blob.length < 32 || blob.length > 4096) {
      throw new Error('SSH 主机公钥编码无效');
    }
    const dedupeKey = `${keyType}:${blob}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    parsed.push({
      keyType,
      blob,
      fingerprint: computeSshKeyFingerprint(blob),
      line: `${target} ${keyType} ${blob}`,
    });
  }

  if (parsed.length === 0) {
    throw new Error('未解析到有效的 SSH 主机公钥');
  }

  // 指纹优先展示 ed25519，其次 ecdsa，再 rsa。
  const preferred = parsed.find((item) => item.keyType === 'ssh-ed25519')
    ?? parsed.find((item) => item.keyType.startsWith('ecdsa-'))
    ?? parsed[0];

  return {
    knownHostKey: parsed.map((item) => item.line).join('\n'),
    primaryFingerprint: preferred.fingerprint,
  };
}

function validatePrivateKeyMaterial(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  if (normalized.length > MAX_PRIVATE_KEY_LENGTH) {
    throw new Error('SSH 私钥内容过长');
  }
  if (!normalized.includes('-----BEGIN ') || !normalized.includes('PRIVATE KEY-----')) {
    throw new Error('SSH 私钥格式无效（需要标准 OpenSSH / PEM 私钥块）');
  }
  if (normalized.includes('\0')) {
    throw new Error('SSH 私钥包含非法字符');
  }
  return `${normalized}\n`;
}

function validateHttpBaseUrl(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${label}格式无效，需要以 http:// 或 https:// 开头`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label}必须是干净的 HTTP(S) 地址，不能包含账密或查询参数`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function protectSecretValue(value: string, label: string): string {
  if (!value) return '';
  const state = getEncryptionState();
  if (!state.hasKey && !state.plaintextMode) {
    throw new Error(
      `保存${label}需要服务端配置 CONFIG_ENCRYPTION_KEY（可改用服务器私钥路径 / SSH Agent，或配置密钥后重试）`,
    );
  }
  if (state.plaintextMode) {
    warnPlaintextSecrets('netdash-infra');
  }
  return encryptSecret(value);
}

export function revealInfraSecret(storedValue: string): string {
  if (!storedValue) return '';
  if (!isEncryptedSecret(storedValue)) return storedValue;
  return decryptSecret(storedValue);
}

function slugFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return /^[a-z0-9]/.test(slug) ? slug : `host-${randomUUID().slice(0, 8)}`;
}

function normalizeCapabilities(raw: unknown, transport: InfraTransport): InfraCapabilities {
  const rec = isRecord(raw) ? raw : {};
  const metrics = rec.metrics !== false;
  const docker = transport === 'ssh' || transport === 'local' ? Boolean(rec.docker) : false;
  const drive = transport === 'ssh' || transport === 'local' || transport === 'proxmox'
    ? Boolean(rec.drive)
    : false;
  return { metrics, docker, drive };
}

function normalizeStoredRecord(raw: unknown): StoredInfraHostRecord | null {
  if (!isRecord(raw)) return null;
  const id = cleanText(raw.id, 64);
  const name = cleanText(raw.name, 60);
  const transport = VALID_TRANSPORTS.has(raw.transport as InfraTransport)
    ? (raw.transport as InfraTransport)
    : null;
  if (!id || !name || !transport) return null;
  const role = VALID_ROLES.has(raw.role as InfraHostRole) ? (raw.role as InfraHostRole) : 'server';
  const sshAuthType = VALID_SSH_AUTH_TYPES.has(raw.sshAuthType as InfraSshAuthType)
    ? (raw.sshAuthType as InfraSshAuthType)
    : 'agent';
  const sshPort = typeof raw.sshPort === 'number' && Number.isInteger(raw.sshPort) && raw.sshPort >= 1 && raw.sshPort <= 65535
    ? raw.sshPort
    : 22;
  return {
    id,
    name,
    description: cleanText(raw.description, 160),
    role,
    transport,
    enabled: raw.enabled !== false,
    serviceHostTag: cleanText(raw.serviceHostTag, 48),
    capabilities: normalizeCapabilities(raw.capabilities, transport),
    sshHost: cleanText(raw.sshHost, 253),
    sshPort,
    sshUser: cleanText(raw.sshUser, 64),
    sshAuthType,
    sshKeyPath: cleanText(raw.sshKeyPath, 512),
    encryptedPrivateKey: typeof raw.encryptedPrivateKey === 'string' ? raw.encryptedPrivateKey : '',
    knownHostKey: typeof raw.knownHostKey === 'string' ? raw.knownHostKey : '',
    hostKeyFingerprint: cleanText(raw.hostKeyFingerprint, 128),
    sudoDocker: Boolean(raw.sudoDocker),
    sudoSmart: Boolean(raw.sudoSmart),
    apiUrl: cleanText(raw.apiUrl, 256),
    useEnvProxmox: Boolean(raw.useEnvProxmox),
    proxmoxGuestId: transport === 'proxmox' && typeof raw.proxmoxGuestId === 'number' ? raw.proxmoxGuestId : undefined,
    proxmoxTokenId: cleanText(raw.proxmoxTokenId, 128),
    encryptedProxmoxTokenSecret: typeof raw.encryptedProxmoxTokenSecret === 'string'
      ? raw.encryptedProxmoxTokenSecret
      : '',
    tlsInsecure: raw.tlsInsecure !== false,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  };
}

export function toPublicInfraHost(record: StoredInfraHostRecord): InfraHostPublic {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    role: record.role,
    transport: record.transport,
    enabled: record.enabled,
    serviceHostTag: record.serviceHostTag,
    capabilities: { ...record.capabilities },
    sshHost: record.sshHost,
    sshPort: record.sshPort,
    sshUser: record.sshUser,
    sshAuthType: record.sshAuthType,
    sshKeyPath: record.sshKeyPath,
    hasInlineKey: Boolean(record.encryptedPrivateKey),
    hasKnownHostKey: Boolean(record.knownHostKey),
    hostKeyFingerprint: record.hostKeyFingerprint,
    sudoDocker: record.sudoDocker,
    sudoSmart: record.sudoSmart,
    apiUrl: record.apiUrl,
    useEnvProxmox: record.useEnvProxmox,
    proxmoxGuestId: record.proxmoxGuestId,
    proxmoxTokenId: record.proxmoxTokenId,
    hasProxmoxTokenSecret: Boolean(record.encryptedProxmoxTokenSecret),
    tlsInsecure: record.tlsInsecure,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** 配置可能由本进程或其他实例写入。仅淘汰已更改或删除的主机，防止同 ID 复用旧数据。 */
function replaceHostCache(hosts: StoredInfraHostRecord[]) {
  const cache = getCache();
  const updates = new Map(hosts.map(host => [host.id, host.updatedAt]));
  for (const host of cache.hosts) {
    if (updates.get(host.id) !== host.updatedAt) invalidateInfraCaches(host.id);
  }
  cache.hosts = hosts;
  cache.loadedAt = Date.now();
}

async function loadStoredHosts(): Promise<StoredInfraHostRecord[]> {
  const cache = getCache();
  // CLI 和 Web 实例共享配置，定期回读以同步其他进程的更改。
  if (Date.now() - cache.loadedAt < 15_000) return cache.hosts;
  if (cache.loading) return cache.loading;
  cache.loading = (async () => {
    try {
      const json = await getRepositories().appConfig.getJson(CONFIG_KEY);
      const rawHosts = isRecord(json) && Array.isArray(json.hosts) ? json.hosts : [];
      replaceHostCache(rawHosts
        .map(normalizeStoredRecord)
        .filter((item): item is StoredInfraHostRecord => item !== null));
    } catch (error) {
      console.error('读取基础设施主机配置失败:', error);
      throw error;
    }
    return cache.hosts;
  })().finally(() => {
    cache.loading = null;
  });
  return cache.loading;
}

async function persistStoredHosts(hosts: StoredInfraHostRecord[]): Promise<void> {
  const payload: StoredInfraConfig = { version: CONFIG_VERSION, hosts };
  await getRepositories().appConfig.upsertJson(CONFIG_KEY, payload as unknown as JsonValue);
  replaceHostCache(hosts.map((item) => ({ ...item, capabilities: { ...item.capabilities } })));
}

export function invalidateInfraCaches(hostId?: string): void {
  if (hostId) {
    invalidateNetDashCache(
      `netdash:infra:metrics:${hostId}`,
      `netdash:infra:docker:${hostId}`,
      `netdash:infra:drive:${hostId}`,
    );
    return;
  }
  const cache = getCache();
  const keys = cache.hosts.flatMap((host) => [
    `netdash:infra:metrics:${host.id}`,
    `netdash:infra:docker:${host.id}`,
    `netdash:infra:drive:${host.id}`,
  ]);
  if (keys.length > 0) invalidateNetDashCache(...keys);
}

export async function listStoredInfraHosts(): Promise<StoredInfraHostRecord[]> {
  const hosts = await loadStoredHosts();
  return hosts.map((item) => ({ ...item, capabilities: { ...item.capabilities } }));
}

export async function listPublicInfraHosts(): Promise<InfraHostPublic[]> {
  if (isDemoHome()) return (await readDemoInfra()).nodes;
  return (await loadStoredHosts()).map(toPublicInfraHost);
}

export async function getStoredInfraHost(id: string): Promise<StoredInfraHostRecord | null> {
  const host = (await loadStoredHosts()).find((item) => item.id === id);
  return host ? { ...host, capabilities: { ...host.capabilities } } : null;
}

export function buildValidatedHostRecord(
  input: InfraHostInput,
  existing?: StoredInfraHostRecord | null,
): StoredInfraHostRecord {
  const name = cleanText(input.name, 60);
  if (!name) throw new Error('主机名称不能为空');
  if (!VALID_TRANSPORTS.has(input.transport)) throw new Error('连接方式无效');
  const role: InfraHostRole = VALID_ROLES.has(input.role) ? input.role : 'server';
  const capabilities = normalizeCapabilities(input.capabilities, input.transport);
  if (!capabilities.metrics && !capabilities.docker && !capabilities.drive) {
    throw new Error('请至少启用一项监测或管理能力（服务器监控 / Docker / 存储）');
  }

  const now = Date.now();
  const requestedId = cleanText(input.id, 64);
  const id = existing
    ? existing.id
    : requestedId && ID_PATTERN.test(requestedId)
      ? requestedId
      : slugFromName(name);

  let sshHost = '';
  let sshPort = 22;
  let sshUser = '';
  let sshAuthType: InfraSshAuthType = 'agent';
  let sshKeyPath = '';
  let encryptedPrivateKey = '';
  let knownHostKey = '';
  let hostKeyFingerprint = '';
  let sudoDocker = false;
  let sudoSmart = false;

  let apiUrl = '';
  let useEnvProxmox = false;
  let proxmoxTokenId = '';
  let encryptedProxmoxTokenSecret = '';
  let tlsInsecure = true;

  if (input.transport === 'ssh') {
    sshHost = validateSshHostAddress(input.sshHost ?? '');
    sshPort = validateSshPort(input.sshPort);
    sshUser = validateSshUser(input.sshUser ?? '');
    sshAuthType = VALID_SSH_AUTH_TYPES.has(input.sshAuthType as InfraSshAuthType)
      ? (input.sshAuthType as InfraSshAuthType)
      : 'key-inline';
    sudoDocker = Boolean(input.sudoDocker);
    sudoSmart = Boolean(input.sudoSmart);

    const rawKnownHost = input.clearKnownHostKey
      ? ''
      : (input.knownHostKey !== undefined ? input.knownHostKey : (existing?.knownHostKey ?? ''));
    const normalizedKeys = normalizeKnownHostKeys(rawKnownHost, sshHost, sshPort);
    knownHostKey = normalizedKeys.knownHostKey;
    hostKeyFingerprint = normalizedKeys.primaryFingerprint;

    if (sshAuthType === 'key-file') {
      sshKeyPath = validateSshKeyPath(input.sshKeyPath ?? '');
    } else if (sshAuthType === 'key-inline') {
      const providedKey = typeof input.sshPrivateKey === 'string' ? input.sshPrivateKey : '';
      if (input.clearSshPrivateKey) {
        encryptedPrivateKey = '';
      } else if (providedKey.trim()) {
        const validKey = validatePrivateKeyMaterial(providedKey);
        encryptedPrivateKey = protectSecretValue(validKey, 'SSH 私钥');
      } else if (existing?.encryptedPrivateKey) {
        encryptedPrivateKey = existing.encryptedPrivateKey;
      }
      if (!encryptedPrivateKey) {
        throw new Error('托管私钥认证模式需要提供有效的 SSH 私钥（或切换为私钥路径 / SSH Agent）');
      }
    }
  } else if (input.transport === 'proxmox') {
    if (input.proxmoxGuestId !== undefined) {
      if (!Number.isSafeInteger(input.proxmoxGuestId) || input.proxmoxGuestId < 100 || input.proxmoxGuestId > 999999999) {
        throw new Error('请填写有效的 Proxmox VM / LXC 编号');
      }
      if (capabilities.drive) throw new Error('请在 Proxmox 集群主机上启用存储监测');
    }
    useEnvProxmox = Boolean(input.useEnvProxmox);
    tlsInsecure = input.tlsInsecure !== false;
    if (!useEnvProxmox) {
      apiUrl = validateHttpBaseUrl(input.apiUrl ?? '', 'Proxmox API 地址');
      proxmoxTokenId = cleanText(input.proxmoxTokenId, 128);
      if (!proxmoxTokenId || !proxmoxTokenId.includes('!')) {
        throw new Error('Proxmox Token ID 格式应为 user@realm!token-name');
      }
      const providedSecret = typeof input.proxmoxTokenSecret === 'string' ? input.proxmoxTokenSecret.trim() : '';
      if (input.clearProxmoxTokenSecret) {
        encryptedProxmoxTokenSecret = '';
      } else if (providedSecret) {
        encryptedProxmoxTokenSecret = protectSecretValue(providedSecret, 'Proxmox Token Secret');
      } else if (existing?.encryptedProxmoxTokenSecret) {
        encryptedProxmoxTokenSecret = existing.encryptedProxmoxTokenSecret;
      }
      if (!encryptedProxmoxTokenSecret) {
        throw new Error('请填写 Proxmox Token Secret，或勾选复用全局环境变量配置');
      }
    }
  }

  return {
    id,
    name,
    description: cleanText(input.description, 160),
    role,
    transport: input.transport,
    enabled: input.enabled !== false,
    serviceHostTag: cleanText(input.serviceHostTag, 48),
    capabilities,
    sshHost,
    sshPort,
    sshUser,
    sshAuthType,
    sshKeyPath,
    encryptedPrivateKey,
    knownHostKey,
    hostKeyFingerprint,
    sudoDocker,
    sudoSmart,
    apiUrl,
    useEnvProxmox,
    proxmoxGuestId: input.transport === 'proxmox' ? input.proxmoxGuestId : undefined,
    proxmoxTokenId,
    encryptedProxmoxTokenSecret,
    tlsInsecure,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export async function createInfraHost(input: InfraHostInput): Promise<InfraHostPublic> {
  const hosts = await loadStoredHosts();
  if (hosts.length >= MAX_HOSTS) {
    throw new Error(`最多配置 ${MAX_HOSTS} 台主机`);
  }
  const record = buildValidatedHostRecord(input, null);
  let uniqueId = record.id;
  while (hosts.some((item) => item.id === uniqueId)) {
    uniqueId = `${record.id.slice(0, 48)}-${randomUUID().slice(0, 6)}`;
  }
  const finalRecord: StoredInfraHostRecord = { ...record, id: uniqueId };
  await persistStoredHosts([...hosts, finalRecord]);
  return toPublicInfraHost(finalRecord);
}

export async function updateInfraHost(id: string, input: InfraHostInput): Promise<InfraHostPublic> {
  const hosts = await loadStoredHosts();
  const existing = hosts.find((item) => item.id === id);
  if (!existing) throw new Error(`未找到主机配置：${id}`);
  const updated = buildValidatedHostRecord({ ...input, id: existing.id }, existing);
  await persistStoredHosts(hosts.map((item) => (item.id === id ? updated : item)));
  return toPublicInfraHost(updated);
}

export async function deleteInfraHost(id: string): Promise<void> {
  const hosts = await loadStoredHosts();
  if (!hosts.some((item) => item.id === id)) {
    throw new Error(`未找到主机配置：${id}`);
  }
  await persistStoredHosts(hosts.filter((item) => item.id !== id));
}

function extractIpFromText(text: string): string {
  const matched = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(text);
  return matched ? matched[1] : '';
}

function extractHostFromUrl(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

/**
 * 基于真实首页服务目录与已配置环境变量（PROXMOX / OPENWRT），生成一键接入主机建议。
 * 仅提供预填配置模板，绝不虚构任何监控数值。
 */
export async function getInfraHostSuggestions(): Promise<InfraHostSuggestion[]> {
  const [services, configuredHosts, proxmoxUrl, gatewayUrl] = await Promise.all([
    getHomeServices(),
    loadStoredHosts(),
    getResolvedAppSetting('PROXMOX_URL'),
    getResolvedAppSetting('OPENWRT_ROUTER_URL'),
  ]);
  const openWrtUrl = cleanText(gatewayUrl, 256);

  const configuredTags = new Set(
    configuredHosts
      .flatMap((host) => [host.serviceHostTag, host.sshHost, host.name])
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );

  const byTag = new Map<string, { count: number; ips: string[]; hasDocker: boolean }>();
  for (const card of services) {
    const tag = (card.host ?? '').trim();
    if (!tag || tag === 'SaaS' || tag === '公网' || tag === '内置') continue;
    const entry = byTag.get(tag) ?? { count: 0, ips: [], hasDocker: false };
    entry.count += 1;
    const ip = extractIpFromText(tag) || extractHostFromUrl(card.href);
    if (ip && !entry.ips.includes(ip) && isIP(ip) !== 0) {
      entry.ips.push(ip);
    }
    if (/docker|dokploy/i.test(card.deploy ?? '')) entry.hasDocker = true;
    byTag.set(tag, entry);
  }

  const suggestions: InfraHostSuggestion[] = [];
  for (const [tag, info] of byTag.entries()) {
    const lower = tag.toLowerCase();
    const isFn = /飞牛|fnos|nas/i.test(tag);
    const isPve = /pve|proxmox/i.test(tag);
    const suggestedHost = info.ips[0] ?? '';
    const isRouter = /软路由|openwrt|ikuai|路由/i.test(tag)
      && (!suggestedHost || suggestedHost === extractHostFromUrl(openWrtUrl));

    const role: InfraHostRole = isFn
      ? 'nas-fnos'
      : isPve
        ? 'hypervisor'
        : isRouter
          ? 'router'
          : info.hasDocker
            ? 'docker'
            : 'server';

    const transport: InfraTransport = isPve && proxmoxUrl
      ? 'proxmox'
      : isRouter && openWrtUrl
        ? 'openwrt'
        : 'ssh';

    const alreadyConfigured = configuredTags.has(lower)
      || (suggestedHost ? configuredTags.has(suggestedHost.toLowerCase()) : false)
      || (transport === 'proxmox' && configuredHosts.some((host) => host.transport === 'proxmox' && !host.proxmoxGuestId))
      || (transport === 'openwrt' && configuredHosts.some((host) => host.transport === 'openwrt'));

    suggestions.push({
      id: slugFromName(tag),
      name: tag,
      serviceHostTag: tag,
      suggestedHost,
      role,
      transport,
      capabilities: {
        metrics: true,
        docker: transport === 'ssh' && (info.hasDocker || isFn),
        drive: isFn || transport === 'proxmox',
      },
      serviceCount: info.count,
      alreadyConfigured,
      hint: isFn
        ? '来自服务目录，推荐 SSH 接入（含主机监控、Docker 与飞牛只读存储）'
        : isPve && proxmoxUrl
          ? '检测到环境变量已配置 Proxmox API，可直接免密钥接入'
          : isRouter && openWrtUrl
            ? '检测到已配置 OpenWrt ubus，可直接复用现有接口'
            : `服务目录中关联 ${info.count} 个服务，支持 SSH 受控接入`,
    });
  }

  // 若配置了 OpenWrt 但服务目录未标注，补充一条快捷接入建议。
  if (openWrtUrl && !suggestions.some((item) => item.transport === 'openwrt')) {
    suggestions.push({
      id: 'openwrt-gateway',
      name: 'OpenWrt 主路由',
      serviceHostTag: 'OpenWrt',
      suggestedHost: extractHostFromUrl(openWrtUrl),
      role: 'router',
      transport: 'openwrt',
      capabilities: { metrics: true, docker: false, drive: false },
      serviceCount: 0,
      alreadyConfigured: configuredHosts.some((host) => host.transport === 'openwrt'),
      hint: '复用现有 NetDash OpenWrt ubus 连接，无需额外凭据',
    });
  }

  return suggestions;
}
