import { getRepositories } from '@/app/server/repositories';
import { isDemoHome } from '@/app/server/smart-home/private-site';

import type { JsonValue } from '@/app/server/repositories/types';
import type { DockerActionType, DockerHostSnapshot, DriveHostSnapshot, HostMetricsSnapshot, InfraHostPublic } from '@/app/types/netdash-infra.type';

interface DemoInfra {
  nodes: InfraHostPublic[];
  servers: HostMetricsSnapshot[];
  docker: DockerHostSnapshot[];
  drive: DriveHostSnapshot[];
}

export async function readDemoInfra() {
  if (!isDemoHome()) throw new Error('未启用演示模式');
  const data = await getRepositories().appConfig.getJson('demo-infra');
  if (!data) throw new Error('演示主机尚未初始化');
  return data as unknown as DemoInfra;
}

export async function demoOverview<K extends 'servers' | 'docker' | 'drive'>(type: K, hostId?: string) {
  const data = await readDemoInfra();
  const list: DemoInfra[K][number][] = data[type];
  const hosts = list.filter(host => !hostId || host.hostId === hostId);
  return { hosts, sampledAt: Date.now(), configuredCount: list.length, enabledCount: list.length, onlineCount: hosts.length };
}

export async function demoContainer(hostId: string, containerId: string) {
  const data = await readDemoInfra();
  const host = data.docker.find(h => h.hostId === hostId);
  const c = host?.containers.find(c => c.id === containerId);
  if (!host || !c) throw new Error('演示容器不存在');
  const identity = { hostId, hostName: host.hostName, containerId, containerName: c.name };
  const sampledAt = Date.now();
  return {
    detail: { ...identity, ...c, sampledAt, imageId: c.id, startedAt: c.createdAt, finishedAt: null,
      restartPolicy: 'unless-stopped', restartCount: 0, networkMode: 'bridge', ipAddresses: [], mounts: [],
      cmd: [c.command], entrypoint: [], workingDir: '/', envCount: 0, labels: {} },
    logs: { ...identity, sampledAt, tail: 1, since: null, truncated: false, lines: ['[演示] ' + c.name + ' ' + c.state] },
    async apply(action: DockerActionType) {
      const stop = action === 'stop';
      c.state = stop ? 'exited' : 'running';
      c.status = stop ? 'Exited' : 'Up';
      c.health = stop ? 'none' : 'healthy';
      if (host.engine) {
        host.engine.running = host.containers.filter(item => item.state === 'running').length;
        host.engine.stopped = host.containers.length - host.engine.running;
      }
      await getRepositories().appConfig.upsertJson('demo-infra', data as unknown as JsonValue);
      return { ...identity, action, ok: true, message: '演示容器已更新', completedAt: Date.now() };
    },
  };
}
