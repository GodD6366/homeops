import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  createInfraHost, getStoredInfraHost, normalizeKnownHostKeys,
  updateInfraHost, validateSshHostAddress, validateSshPort, validateSshUser,
} from '@/app/server/netdash-infra-config.server';
import { testInfraHostConnection } from '@/app/server/netdash-infra.server';
import { scanSshHostKey } from '@/app/server/netdash-infra-ssh.server';
import { decryptSecret, encryptSecret, getEncryptionState } from '@/app/server/security/config-encryption.server';

import type { InfraHostInput, InfraSshEnrollment } from '@/app/types/netdash-infra.type';

const execFileAsync = promisify(execFile);
const TTL_MS = 30 * 60_000;

interface PendingEnrollment {
  target: string;
  knownHostKey: string;
  encryptedKey: string;
  expiresAt: number;
  updatedAt?: number;
  busy: boolean;
}

// 两次请求由同一管理路由处理，重启后必须重新申请。只保存有限期的密文。
const pending = new Map<string, PendingEnrollment>();

function targetFor(input: InfraHostInput) {
  if (input.transport !== 'ssh') throw new Error('仅 SSH 主机支持一键接入');
  const host = validateSshHostAddress(input.sshHost ?? '');
  const port = validateSshPort(input.sshPort);
  const user = validateSshUser(input.sshUser ?? '');
  return { host, port, user, target: JSON.stringify([input.id || '', host, port, user]) };
}

/** 独立生成一把密钥，命令只包含固定脚本、校验过的用户名及新生成的公钥。 */
export async function generateInfraAccessKey(rawUser: string) {
  const user = validateSshUser(rawUser);
  if (!getEncryptionState().hasKey) throw new Error('请先配置 CONFIG_ENCRYPTION_KEY 再使用一键接入');
  const dir = await mkdtemp(join(tmpdir(), 'homeops-enroll-'));
  const path = join(dir, 'key');
  try {
    await execFileAsync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'HomeOps', '-f', path], {
      timeout: 8000, env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
    });
    const publicKey = (await readFile(path + '.pub', 'utf8')).trim();
    if (!/^ssh-ed25519 [A-Za-z0-9+/]{68} HomeOps$/.test(publicKey)) throw new Error('公钥生成失败');
    const encryptedKey = encryptSecret(await readFile(path, 'utf8'));
    const command = `sh -c 'set -eu; [ "$(id -un)" = "${user}" ] || { echo "请以 ${user} 登录"; exit 1; }; umask 077; cd "$HOME"; mkdir -p .ssh; f=.ssh/authorized_keys; [ ! -L "$f" ] || exit 1; touch "$f"; chmod 700 .ssh; chmod 600 "$f"; key="restrict ${publicKey}"; grep -Fqx "$key" "$f" || printf "\\n%s\\n" "$key" >> "$f"; echo "HomeOps 公钥已安装"; for p in /etc/ssh/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ecdsa_key.pub /etc/ssh/ssh_host_rsa_key.pub; do if [ -r "$p" ]; then ssh-keygen -lf "$p"; fi; done'`;
    return { command, encryptedKey };
  } catch {
    throw new Error('无法生成 SSH 专用密钥，请检查 HomeOps 是否安装了 ssh-keygen');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function prepareInfraEnrollment(input: InfraHostInput): Promise<InfraSshEnrollment> {
  if (!getEncryptionState().hasKey) throw new Error('一键接入需要开启服务端配置加密');
  if (pending.size >= 64) throw new Error('待接入的主机过多，请稍后再试');
  const { host, port, user, target } = targetFor(input);
  const existing = input.id ? await getStoredInfraHost(input.id) : null;
  if (input.id && !existing) throw new Error('未找到要更新的主机');
  const pinned = existing?.transport === 'ssh' && existing.sshHost === host && existing.sshPort === port
    ? existing.knownHostKey : '';
  const scan = pinned ? null : await scanSshHostKey(host, port);
  const selected = scan?.keys.find((key) => key.fingerprint === scan.primaryFingerprint);
  const { knownHostKey, primaryFingerprint } = normalizeKnownHostKeys(pinned || selected?.knownHostLine || '', host, port);
  const { command, encryptedKey } = await generateInfraAccessKey(user);
  const id = randomUUID();
  const expiresAt = Date.now() + TTL_MS;
  pending.set(id, { target, encryptedKey, knownHostKey, expiresAt, updatedAt: existing?.updatedAt, busy: false });
  setTimeout(() => pending.delete(id), TTL_MS).unref();
  return { id, command, fingerprint: primaryFingerprint, expiresAt };
}

/** 核对目标和主机指纹，连接成功后才允许替换现有配置。 */
export async function finishInfraEnrollment(id: string, input: InfraHostInput) {
  const item = pending.get(id);
  if (!item || item.expiresAt <= Date.now()) throw new Error('接入命令已过期或已使用，请重新生成');
  if (item.busy) throw new Error('正在验证连接，请勿重复提交');
  if (targetFor(input).target !== item.target) throw new Error('登录目标已改变，请重新生成命令');
  item.busy = true;
  try {
    const draft: InfraHostInput = {
      ...input, sshAuthType: 'key-inline', sshPrivateKey: decryptSecret(item.encryptedKey),
      knownHostKey: item.knownHostKey, clearKnownHostKey: false, clearSshPrivateKey: false,
    };
    const test = await testInfraHostConnection({ draft });
    if (!test.ok) throw new Error(test.message);
    if (draft.id && (await getStoredInfraHost(draft.id))?.updatedAt !== item.updatedAt) {
      throw new Error('主机配置已改变，请重新打开编辑页面');
    }
    const host = draft.id ? await updateInfraHost(draft.id, draft) : await createInfraHost(draft);
    pending.delete(id);
    return { host, message: test.message };
  } finally {
    item.busy = false;
  }
}
