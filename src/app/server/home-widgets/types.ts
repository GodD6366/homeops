import type { HomeWidgetId } from '@/app/types/home-service.type';

export interface HomeWidgetStat {
  label: string;
  value: string;
  tone?: 'normal' | 'good' | 'warning';
}

/** 某张卡片带给 Widget 的运行参数。密钥仍走环境变量，不放在卡片上。 */
export interface HomeWidgetContext {
  /** 卡片地址的 origin。环境变量优先于它。 */
  serviceUrl?: string;
  /** 探活路径，以 / 开头。为空时探活模块使用 /health。 */
  probePath?: string;
}

export interface HomeWidgetResult {
  id: HomeWidgetId;
  /** 同一 Widget 类型可挂在多张卡片上，用卡片 id 区分结果。 */
  cardId?: string;
  ok: boolean;
  stats: HomeWidgetStat[];
  nowPlaying?: Array<{
    title: string;
    user: string;
    progress: number;
    isPaused: boolean;
  }>;
  error: string | null;
}

export interface HomeWidgetModule {
  id: HomeWidgetId;
  label: string;
  description: string;
  version: 1;
  configKeys: readonly string[];
  sensitiveConfigKeys: readonly string[];
  agentInstructions: string;
  fetch(context?: HomeWidgetContext): Promise<HomeWidgetResult>;
}

export interface HomeWidgetManifest {
  id: HomeWidgetId;
  label: string;
  description: string;
  version: number;
  configKeys: readonly string[];
  sensitiveConfigKeys: readonly string[];
  agentInstructions: string;
}
