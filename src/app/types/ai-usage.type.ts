export const VEHICLE_ENERGY_TYPES = ['generic', 'fuel', 'electric', 'hybrid'] as const;

export type VehicleEnergyType = (typeof VEHICLE_ENERGY_TYPES)[number];

export const DEFAULT_VEHICLE_ENERGY_TYPE: VehicleEnergyType = 'generic';

/** 3D 用量分析全局配色（后台配置，所有车辆共用一套）。 */
export const AI_USAGE_PALETTE_IDS = ['matrix', 'neon', 'violet'] as const;

export type AiUsagePaletteId = (typeof AI_USAGE_PALETTE_IDS)[number];

export const DEFAULT_AI_USAGE_PALETTE_ID: AiUsagePaletteId = 'matrix';
