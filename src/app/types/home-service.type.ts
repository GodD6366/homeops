/** 首页层级：primary 直接展示在服务入口，secondary 收进「二级页面」抽屉（默认不重要）。 */
export type HomeServiceTier = 'primary' | 'secondary';

export type HomeServiceAccent = 'cyan' | 'green' | 'amber' | 'pink' | 'violet';

export type HomeWidgetId =
  | 'lucky'
  | 'fnmedia'
  | 'linkwarden'
  | 'karakeep'
  | 'uptime'
  | 'miloco'
  | 'proxmox'
  | 'adguard'
  | 'openclaw'
  | 'myspeed'
  | 'newapi'
  | 'openlist'
  | 'notebook'
  | 'surge'
  | 'probe';

/** 卡片运行时探测：不填表示不探测，只作为入口链接。 */
export type HomeServiceProbe = 'http' | 'none';

export interface HomeServiceCard {
  id: string;
  name: string;
  description: string;
  href: string;
  /** 首页分组 id；分组清单可在首页配置里自定义（不再固定为 4 个）。 */
  group: string;
  accent: HomeServiceAccent;
  enabled: boolean;
  /** 未填时按二级页面处理。 */
  tier?: HomeServiceTier;
  /** 所属服务器/主机标签，便于分组识别（如 飞牛NAS / 192.0.2.18 / 公网）。 */
  host?: string;
  /** 部署方式说明（Docker Compose / Dokploy / macOS App 等）。 */
  deploy?: string;
  /** 健康检查路径，默认 /health；仅 probe=http 时使用。 */
  probePath?: string;
  iconUrl: string;
  iconTreatment: 'normal' | 'invert';
  widgetId: HomeWidgetId | null;
}

export interface HomeServiceGroupOption {
  id: string;
  label: string;
  /** 首页分组标题下方的英文副标题，可为空。 */
  short: string;
}

export interface HomeWidgetOption {
  id: HomeWidgetId;
  label: string;
}

/** 首页探测结果（仅供首页展示，不持久化）。 */
export interface HomeServiceStatus {
  id: string;
  ok: boolean;
  latencyMs: number | null;
  checkedAt: number;
}
