import { isDemoHome } from '@/app/server/smart-home/private-site';

export const DEMO_LANDING_PATH = '/admin/netdash/v2';

const DEMO_HOST = '127.0.0.1:3001';
const DEMO_ORIGIN = 'http://' + DEMO_HOST;

/** 专用启动器在确认隔离库后开启。正式部署、普通开发和数据库生成进程都不启用。 */
export function isLocalDemo() {
  return process.env.NODE_ENV === 'development' && process.env.HOMEOPS_LOCAL_PREVIEW === '1' &&
    process.env.BETTER_AUTH_URL === DEMO_ORIGIN && isDemoHome();
}

export function isLocalDemoRequest(headers: Headers) {
  if (!isLocalDemo() || headers.get('host') !== DEMO_HOST || headers.has('authorization')) return false;
  if (headers.has('origin') && headers.get('origin') !== DEMO_ORIGIN) return false;
  const site = headers.get('sec-fetch-site');
  return !site || site === 'none' || site === 'same-origin' || headers.get('sec-fetch-mode') === 'navigate';
}
