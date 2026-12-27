import type { DockerHostSnapshot, DriveHostSnapshot, HostMetricsSnapshot, InfraHostPublic } from '@/app/types/netdash-infra.type';

/** 仅生成展示快照。没有可供 SSH、API 或本机执行器使用的连接配置。 */
export function demoInfra(count: number, now: number) {
  const gb = 1024 ** 3;
  const nodes: InfraHostPublic[] = [];
  const servers: HostMetricsSnapshot[] = [];
  const docker: DockerHostSnapshot[] = [];
  const drive: DriveHostSnapshot[] = [];
  for (let i = 0; i < count; i++) {
    const id = 'demo-host-' + i;
    const name = i ? '模拟计算节点 ' + i : '模拟存储节点';
    const role = i ? 'server' : 'nas-fnos';
    const capabilities = { metrics: true, docker: true, drive: !i };
    nodes.push({
      id, name, description: '隔离演示', role, transport: 'ssh', enabled: true, capabilities, serviceHostTag: name,
      sshHost: id + '.invalid', sshPort: 22, sshUser: '', sshAuthType: 'agent', sshKeyPath: '',
      hasInlineKey: false, hasKnownHostKey: false, hostKeyFingerprint: '', sudoDocker: false, sudoSmart: false,
      apiUrl: '', useEnvProxmox: false, proxmoxTokenId: '', hasProxmoxTokenSecret: false, tlsInsecure: false,
      createdAt: now, updatedAt: now,
    });
    const host = { hostId: id, hostName: name, role, transport: 'ssh', online: true, sampledAt: now, latencyMs: 4 + i, error: null } as const;
    const size = { totalBytes: 500 * gb, usedBytes: 210 * gb, availBytes: 290 * gb, usedPct: 42 };
    const mount = { device: '/dev/vda', fsType: 'ext4', mount: '/data', ...size };
    servers.push({
      ...host, capabilities, serviceHostTag: name,
      system: { hostname: id, os: 'Linux', kernel: '6.6', arch: 'x86_64', uptimeSec: 432000, cpuModel: 'Demo CPU' },
      cpu: { usagePct: 21 + (i * 11) % 60, cores: 8, load1: .61, load5: .42, load15: .55 },
      memory: { totalBytes: 16 * gb, usedBytes: 6 * gb, availableBytes: 10 * gb, usedPct: 37.5, swapTotalBytes: gb, swapUsedBytes: 0 },
      temperatures: [{ label: 'x86_pkg_temp', sensor: 'Package id 0', tempC: 41, highC: 90 }],
      maxTempC: 41, filesystems: [mount],
      diskIo: { readBytesPerSec: 23000, writeBytesPerSec: 7000 },
      network: { rxBytesPerSec: 456000, txBytesPerSec: 95000, interfaces: [{ name: 'eth0', rxBytesPerSec: 456000, txBytesPerSec: 95000 }] },
    });
    const createdAt = new Date(now - 86400000).toISOString();
    const containers = ['gateway', 'cache', 'media'].map((service, j) => {
      const shortId = (100000 + i * 10 + j).toString(16).padStart(12, '0');
      return {
        id: shortId, shortId, name: service, image: 'demo/' + service + ':1', state: 'running', status: 'Up 1 day',
        health: 'healthy' as const, createdAt, runningFor: '1 day', command: service, ports: [], mountsSummary: [],
        networks: ['bridge'], composeProject: 'demo', composeService: service, cpuPct: 2 + j, memUsedBytes: gb / 4,
        memLimitBytes: gb, memPct: 25, netRxBytes: gb, netTxBytes: gb / 4, blockReadBytes: 120000, blockWriteBytes: 8000, pids: 4,
      };
    });
    docker.push({
      ...host, containers,
      images: containers.map(c => ({ id: c.id, shortId: c.id, repository: c.image.split(':')[0], tag: '1',
        sizeBytes: gb / 8, sizeText: '128 MiB', createdAt, inUseCount: 1 })),
      engine: { version: 'Demo', os: 'Linux', arch: 'amd64', totalContainers: 3, running: 3, paused: 0, stopped: 0,
        imagesCount: 3, memoryTotalBytes: 16 * gb, cpus: 8 },
    });
    if (!i) drive.push({
      ...host, isFnOs: true, osLabel: '模拟 NAS', readOnlyEnforced: true, notes: ['演示存储池'],
      summary: { ...size, poolCount: 1, diskCount: 1, totalReadBytesPerSec: 23000, totalWriteBytesPerSec: 7000,
        maxTempC: 38, unhealthyDisks: 0, degradedPools: 0 },
      pools: [{ ...mount, id: 'vol1', name: '媒体池', kind: 'fnos-vol', mountPoint: '/data', raidLevel: null,
        status: 'healthy', statusText: '正常', members: ['vda'], syncProgressPct: null }],
      disks: [{ name: 'vda', path: mount.device, model: 'Demo SSD', vendor: 'Demo', serial: '', transport: 'SATA',
        mediaType: 'SSD', sizeBytes: size.totalBytes, state: 'online', readBytesPerSec: 23000, writeBytesPerSec: 7000,
        readIops: 12, writeIops: 4, ioUtilPct: 5, partitions: [],
        health: { status: 'healthy', smartSupported: true, smartPassed: true, smartSource: 'smartctl', tempC: 38,
          powerOnHours: 1200, powerCycles: 15, wearPct: 2, reallocatedSectors: 0, pendingSectors: 0, uncorrectableErrors: 0, summary: '正常' } }],
    });
  }
  return { nodes, servers, docker, drive };
}
