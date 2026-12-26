import { generateRandomString } from 'better-auth/crypto';

import { isLocalDemo } from '@/app/server/auth/demo.server';
import { hashPassword } from '@/app/server/auth/password.server';
import { getRepositories } from '@/app/server/repositories';

/**
 * OWNER 创建流程（setup）：第一个注册的账户即管理员（OWNER）。
 * OWNER 创建后注册入口永久关闭。
 */

function isValidUsername(username: string): boolean {
  return /^[a-zA-Z0-9_]{3,30}$/.test(username);
}

/** 是否已完成初始化（存在 OWNER）。 */
export async function isSetupComplete(): Promise<boolean> {
  if (isLocalDemo()) return true;
  return (await getRepositories().instanceOwner.countOwners()) > 0;
}

/**
 * 创建首个 OWNER（第一个注册的账户即管理员）：
 * Better Auth User（username + 内部邮箱 + scrypt 散列密码）
 * 与 InstanceOwner 单例记录（固定主键 id=1）同步创建。
 *
 * 并发抢注由 InstanceOwner 固定主键保证只有一个成功；User 的唯一约束兜底。
 */
export async function createOwner(params: { username: string; password: string }): Promise<{
  username: string;
}> {
  const username = params.username.trim().toLowerCase();
  if (!isValidUsername(username)) {
    throw new Error('用户名只能包含字母、数字和下划线，长度 3-30');
  }
  if (params.password.length < 8) {
    throw new Error('密码至少 8 位');
  }
  if (await isSetupComplete()) {
    throw new Error('实例已初始化，注册入口已关闭');
  }

  const repositories = getRepositories();
  const passwordHash = await hashPassword(params.password);
  const email = `${username}@local.invalid`;
  const now = BigInt(Date.now());

  const user = await repositories.auth.createUserWithPassword({
    username,
    email,
    passwordHash,
  });

  try {
    await repositories.instanceOwner.createOwner({ username, passwordHash, createdAt: now, updatedAt: now });
  } catch (error) {
    // OWNER 记录创建失败（并发抢注等）时回滚已创建的用户，保持一致性。
    await repositories.auth.deleteUser(user.id).catch(() => {});
    throw error;
  }

  return { username };
}

/** 生成单次使用的恢复码（仅返回明文，数据库只存散列）。 */
export async function generateRecoveryCode(): Promise<{ code: string; plaintext: string }> {
  const plaintext = generateRandomString(24, 'a-z', 'A-Z', '0-9');
  const codeHash = await hashPassword(plaintext);
  await getRepositories().recoveryCode.create(codeHash);
  return { code: plaintext, plaintext };
}
