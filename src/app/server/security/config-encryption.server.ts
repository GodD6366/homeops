import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * 配置加密（PLAN 阶段三）：AES-256-GCM + key id + keyring。
 *
 * - `CONFIG_ENCRYPTION_KEY`：逗号分隔的 `keyId:key` 列表；第一个为最新 key（用于加密），
 *   其余作为 keyring 仅用于解密旧值。key 为 32 字节（base64 或 hex）。
 * - 存储格式：`enc:v1:<keyId>:<ivHex>:<tagHex>:<dataHex>`。
 * - 个人模式可设置 `ALLOW_PLAINTEXT_SECRETS=true` 允许明文，但后台与日志持续显示高风险警告。
 */

const ENC_PREFIX = 'enc:v1:';

interface KeyEntry {
  id: string;
  key: Buffer;
}

function parseKeys(value: string | undefined): KeyEntry[] {
  if (!value) return [];
  const entries: KeyEntry[] = [];
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [id, keyMaterial] = trimmed.split(':');
    if (!id || !keyMaterial) continue;
    let key: Buffer | null = null;
    try {
      key = Buffer.from(keyMaterial, 'base64');
      if (key.length !== 32) key = null;
    } catch {
      key = null;
    }
    if (!key) {
      try {
        const hex = Buffer.from(keyMaterial, 'hex');
        if (hex.length === 32) key = hex;
      } catch {
        key = null;
      }
    }
    if (key && key.length === 32) entries.push({ id, key });
  }
  return entries;
}

function isPlaintextAllowed(): boolean {
  return ['1', 'true', 'yes', 'on'].includes((process.env.ALLOW_PLAINTEXT_SECRETS ?? '').trim().toLowerCase());
}

export interface EncryptionState {
  /** 是否有可用的加密 key。 */
  hasKey: boolean;
  /** 是否明文模式（高风险）。 */
  plaintextMode: boolean;
  /** 当前加密使用的 keyId。 */
  activeKeyId: string | null;
}

export function getEncryptionState(): EncryptionState {
  const keys = parseKeys(process.env.CONFIG_ENCRYPTION_KEY);
  return {
    hasKey: keys.length > 0,
    plaintextMode: !keys.length && isPlaintextAllowed(),
    activeKeyId: keys[0]?.id ?? null,
  };
}

/** 明文模式下的高风险警告（后台与日志持续显示）。 */
export function warnPlaintextSecrets(module: string): void {
  if (!getEncryptionState().plaintextMode) return;
  console.warn(
    `[高风险] ${module}：ALLOW_PLAINTEXT_SECRETS=true 且未配置 CONFIG_ENCRYPTION_KEY，敏感配置以明文存储。生产部署请设置 CONFIG_ENCRYPTION_KEY。`,
  );
}

export function encryptSecret(value: string): string {
  const keys = parseKeys(process.env.CONFIG_ENCRYPTION_KEY);
  if (keys.length === 0) {
    if (isPlaintextAllowed()) return value;
    throw new Error('未配置 CONFIG_ENCRYPTION_KEY：无法加密敏感配置（可设置 ALLOW_PLAINTEXT_SECRETS=true 明文模式）');
  }
  const { id, key } = keys[0];
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${id}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(value: string): string {
  if (!value.startsWith(ENC_PREFIX)) return value; // 明文（迁移期兼容）
  // 存储格式 `enc:v1:<keyId>:<ivHex>:<tagHex>:<dataHex>` 共 6 段，须逐一定位，
  // 仅解构前 5 段会把 keyId 误读为 'v1'、iv 误读为 keyId，导致解密失败。
  const [prefix, version, keyId, ivHex, tagHex, dataHex] = value.split(':');
  if (prefix !== 'enc' || version !== 'v1' || !keyId || !ivHex || !tagHex || !dataHex) return value;
  const keys = parseKeys(process.env.CONFIG_ENCRYPTION_KEY);
  const entry = keys.find((item) => item.id === keyId);
  if (!entry) throw new Error(`缺少解密 key：keyId=${keyId}（请检查 CONFIG_ENCRYPTION_KEY keyring）`);
  const decipher = createDecipheriv('aes-256-gcm', entry.key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

/** 是否为加密格式的值。 */
export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(ENC_PREFIX);
}
