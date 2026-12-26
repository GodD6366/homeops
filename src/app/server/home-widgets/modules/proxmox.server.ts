import https from 'node:https';

import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asNumber,
  failedWidget,
  isRecord,
  normalizeBaseUrl,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule } from '@/app/server/home-widgets/types';

const insecureHttpsAgent = new https.Agent({ rejectUnauthorized: false });

export const proxmoxHomeWidget: HomeWidgetModule = {
  id: 'proxmox',
  label: 'Proxmox',
  description: '读取 Proxmox 集群 VM、LXC、CPU 与内存汇总。',
  version: 1,
  configKeys: ['PROXMOX_URL', 'PROXMOX_TOKEN_ID', 'PROXMOX_TOKEN_SECRET'],
  sensitiveConfigKeys: ['PROXMOX_TOKEN_ID', 'PROXMOX_TOKEN_SECRET'],
  agentInstructions: '仅查询 cluster/resources，Token 应配置为只读权限。',
  async fetch() {
    const url = process.env.PROXMOX_URL?.trim();
    const tokenId = process.env.PROXMOX_TOKEN_ID?.trim();
    const tokenSecret = process.env.PROXMOX_TOKEN_SECRET?.trim();
    if (!url || !tokenId || !tokenSecret) return failedWidget('proxmox', '请在后台配置 Proxmox Token');
    const response = await axios.get<unknown>(`${normalizeBaseUrl(url)}/api2/json/cluster/resources`, {
      headers: { Authorization: `PVEAPIToken=${tokenId}=${tokenSecret}` },
      httpsAgent: insecureHttpsAgent,
      timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
    });
    const body = isRecord(response.data) ? response.data : {};
    const resources = Array.isArray(body.data) ? body.data.filter(isRecord) : [];
    const vms = resources.filter((item) => item.type === 'qemu' && item.template !== 1);
    const containers = resources.filter((item) => item.type === 'lxc' && item.template !== 1);
    const nodes = resources.filter((item) => item.type === 'node' && item.status === 'online');
    const runningVms = vms.filter((item) => item.status === 'running').length;
    const runningContainers = containers.filter((item) => item.status === 'running').length;
    const maxMemory = nodes.reduce((total, node) => total + asNumber(node.maxmem), 0);
    const usedMemory = nodes.reduce((total, node) => total + asNumber(node.mem), 0);
    const maxCpu = nodes.reduce((total, node) => total + asNumber(node.maxcpu), 0);
    const usedCpu = nodes.reduce((total, node) => total + asNumber(node.cpu) * asNumber(node.maxcpu), 0);
    return {
      id: 'proxmox',
      ok: true,
      stats: [
        { label: 'VM', value: `${runningVms} / ${vms.length}` },
        { label: 'LXC', value: `${runningContainers} / ${containers.length}` },
        { label: 'CPU', value: maxCpu > 0 ? `${((usedCpu / maxCpu) * 100).toFixed(0)}%` : '--' },
        { label: '内存', value: maxMemory > 0 ? `${((usedMemory / maxMemory) * 100).toFixed(0)}%` : '--' },
      ],
      error: null,
    };
  },
};
