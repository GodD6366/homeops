import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asNumber,
  asString,
  isRecord,
  normalizeBaseUrl,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';


/** 卡片地址优先。后台里留下的旧 Miloco 地址不能盖住首页已经改对的入口。 */
export function resolveMilocoBaseUrl(serviceUrl?: string, envUrl?: string): string {
  return normalizeBaseUrl(serviceUrl?.trim() || envUrl?.trim() || '');
}

function reachabilityWidget(online: boolean): HomeWidgetResult {
  return {
    id: 'miloco',
    ok: true,
    stats: [{ label: '状态', value: online ? '在线' : '离线', tone: online ? 'good' : 'warning' }],
    error: null,
  };
}

/** 管理接口不可用时，只看首页地址是否有响应。连不上才算离线。 */
async function fetchReachability(url: string): Promise<HomeWidgetResult> {
  try {
    const response = await axios.get(url, {
      timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
      maxRedirects: 2,
      validateStatus: () => true,
    });
    return reachabilityWidget(response.status > 0 && response.status < 500);
  } catch {
    return reachabilityWidget(false);
  }
}

export const milocoHomeWidget: HomeWidgetModule = {
  id: 'miloco',
  label: 'Miloco',
  description: '读取 Miloco 版本、MiOT、感知引擎和规则状态。管理接口不可用时改为探测首页地址。',
  version: 1,
  configKeys: ['MILOCO_URL', 'MILOCO_TOKEN'],
  sensitiveConfigKeys: ['MILOCO_TOKEN'],
  agentInstructions: '仅调用管理状态读取接口，不启动、停止或修改规则。管理接口失败时只探测首页地址是否响应。',
  async fetch(context?: HomeWidgetContext) {
    const url = resolveMilocoBaseUrl(context?.serviceUrl, process.env.MILOCO_URL);
    const token = process.env.MILOCO_TOKEN?.trim();
    if (!url) throw new Error('未配置服务地址');
    if (!token) return fetchReachability(url);
    const requestConfig = { headers: { Authorization: `Bearer ${token}` }, timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS };
    try {
      const [statusResponse, versionResponse, engineResponse] = await Promise.all([
        axios.get<unknown>(`${url}/api/admin/status`, requestConfig),
        axios.get<unknown>(`${url}/api/admin/version`, requestConfig),
        axios.get<unknown>(`${url}/api/perception/engine/status`, requestConfig),
      ]);
      const getData = (value: unknown) => {
        const body = isRecord(value) ? value : {};
        return isRecord(body.data) ? body.data : {};
      };
      const status = getData(statusResponse.data);
      const version = getData(versionResponse.data);
      const engine = getData(engineResponse.data);
      const miot = isRecord(status.miot) ? status.miot : {};
      const ruleEngine = isRecord(status.rule_engine) ? status.rule_engine : {};
      const isMiotOk = miot.ok === true;
      const isEngineRunning = engine.running === true;
      return {
        id: 'miloco',
        ok: true,
        stats: [
          { label: '版本', value: asString(version.version) ?? '--' },
          { label: 'MiOT', value: isMiotOk ? '在线' : '异常', tone: isMiotOk ? 'good' : 'warning' },
          { label: '感知', value: isEngineRunning ? '运行中' : '已停止', tone: isEngineRunning ? 'good' : 'warning' },
          { label: '规则', value: `${asNumber(ruleEngine.enabled_rules)} / ${asNumber(ruleEngine.total_rules)}` },
        ],
        error: null,
      };
    } catch {
      return fetchReachability(url);
    }
  },
};
