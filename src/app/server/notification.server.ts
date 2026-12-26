import {
  getSystemBarkKey,
  sendMessageByBark,
  type BarkLevel,
} from '@/app/server/bark.server';

/** 系统通知使用独立的 Bark 通道。 */
export interface SystemNotificationPayload {
  title: string;
  content: string | string[];
  level?: BarkLevel;
  group?: string;
  sound?: string;
}

export type SystemNotificationResult =
  | { ok: true }
  | { ok: false; message: string };

export async function isSystemNotificationConfigured(): Promise<boolean> {
  return Boolean(await getSystemBarkKey());
}

export async function sendSystemNotification(
  payload: SystemNotificationPayload,
): Promise<SystemNotificationResult> {
  if (!(await isSystemNotificationConfigured())) {
    return { ok: false, message: '未配置系统 Bark 推送 Key（BARK_KEY）' };
  }
  try {
    await sendMessageByBark(payload.title, payload.content, {
      level: payload.level,
      group: payload.group,
      sound: payload.sound,
    });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '系统通知推送失败',
    };
  }
}
