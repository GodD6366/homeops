import { isDemoHome } from '@/app/server/smart-home/private-site';
import { parseNikkiAccessControlState } from '@/app/server/netdash-nikki.server';
import { withAppliances } from '@/app/server/demo-appliances.server';

import type { AdGuardDashboard } from '@/app/server/netdash-adguard.server';
import type { ChinaDnsStatus } from '@/app/server/netdash-chinadns.server';
import type { MeshSnapshot } from '@/app/netdash/v2/telemetry';
import type { NikkiDashboard } from '@/app/server/netdash-nikki.server';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

export interface DemoNetwork {
  router: XiaomiRouterDashboard;
  mesh: MeshSnapshot;
  nikki: NikkiDashboard;
  adguard: AdGuardDashboard;
  chinadns: ChinaDnsStatus;
}

export async function demoNetwork(): Promise<DemoNetwork | null> {
  if (!isDemoHome()) return null;
  return withAppliances(false, (s, net) => {
    const { mode, whitelistMacs } = parseNikkiAccessControlState(s.uci.nikki);
    const panel = net.nikki;
    panel.mode = mode;
    panel.whitelistCount = whitelistMacs.length;
    for (const device of panel.devices) {
      device.managed = whitelistMacs.includes(device.mac.toLowerCase());
      device.effectiveManaged = mode === 'all' || (mode === 'whitelist' && device.managed);
    }
    panel.effectiveCount = panel.devices.filter(d => d.effectiveManaged).length;
    net.chinadns = s.china;
    return net;
  });
}
