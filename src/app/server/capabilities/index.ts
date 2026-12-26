import { getRegisteredPluginCapabilities } from '@/plugins/bootstrap';
import { CapabilityRegistry } from '@/app/server/capabilities/registry';
import { aiConfigCapabilities } from '@/app/server/capabilities/definitions/ai-config';
import { aiUsageCapabilities } from '@/app/server/capabilities/definitions/ai-usage';
import { backupCapabilities } from '@/app/server/capabilities/definitions/backup';
import { featuresCapabilities } from '@/app/server/capabilities/definitions/features';
import { homeCapabilities } from '@/app/server/capabilities/definitions/home';
import { deviceControlCapabilities } from '@/app/server/capabilities/definitions/device-control';
import { netdashDnsCapabilities } from '@/app/server/capabilities/definitions/netdash-dns';
import { netdashClashCapabilities } from '@/app/server/capabilities/definitions/netdash-clash';
import { netdashGatewayCapabilities } from '@/app/server/capabilities/definitions/netdash-gateway';
import { netdashInfraCapabilities } from '@/app/server/capabilities/definitions/netdash-infra';
import { netdashSpeedtestCapabilities } from '@/app/server/capabilities/definitions/netdash-speedtest';
import { netdashCapabilities } from '@/app/server/capabilities/definitions/netdash';
import { smartHomeCapabilities } from '@/app/server/capabilities/definitions/smart-home';
import { securityCapabilities } from '@/app/server/capabilities/definitions/security';

/** 全局能力注册表（进程内单例，按模块注册）。 */
function buildCapabilityRegistry(): CapabilityRegistry {
  return new CapabilityRegistry().register(
    ...homeCapabilities,
    ...smartHomeCapabilities,
    ...netdashCapabilities,
    ...deviceControlCapabilities,
    ...netdashSpeedtestCapabilities,
    ...netdashInfraCapabilities,
    ...netdashGatewayCapabilities,
    ...netdashClashCapabilities,
    ...netdashDnsCapabilities,
    ...aiUsageCapabilities,
    ...aiConfigCapabilities,
    ...backupCapabilities,
    ...featuresCapabilities,
    ...securityCapabilities,
    ...getRegisteredPluginCapabilities(),
  );
}

const globalForCapabilities = globalThis as typeof globalThis & { __homeopsCapabilityRegistry?: CapabilityRegistry };

export function getCapabilityRegistry(): CapabilityRegistry {
  globalForCapabilities.__homeopsCapabilityRegistry ??= buildCapabilityRegistry();
  return globalForCapabilities.__homeopsCapabilityRegistry;
}

export { CapabilityRegistry, CapabilityError, canAccessScope, describeCapability } from '@/app/server/capabilities/registry';
export type { CapabilityDefinition, CapabilityHandler, CapabilityInvocation, CapabilityAnnotations } from '@/app/server/capabilities/types';
