export type HomeCategory = '能源' | '环境' | '维护' | '设备';
export interface HomeEntity {
  id: string;
  name: string;
  area: string;
  device: string;
  deviceId: string;
  domain: string;
  state: string;
  unit: string;
  updated: number;
  category: HomeCategory;
  details: Record<string, string | number | boolean>;
  controls?: { modes?: string[]; dimmable?: boolean; min?: number; max?: number; step?: number; features?: number };
}
export interface HomeTask {
  id: string;
  priority: '处理' | '核实' | '计划';
  reason: string;
  action: string;
}
export type HomeReading = { time: number; value: number };
export type HomeHistory = Record<string, HomeReading[]>;
export interface SmartHomeSnapshot {
  time: number;
  entities: HomeEntity[];
  tasks: HomeTask[];
  devices: number;
  directory: { id: string; name: string; area: string; model: string; softwareVersion?: string }[];
  areas: string[];
  warnings: string[];
  history: HomeHistory;
}

export interface SceneReading {
  id: string;
  state: string;
  unit?: string;
  updated: number;
  details: Partial<Record<typeof SCENE_NUMBERS[number], number> & Record<typeof SCENE_MODES[number], string>>;
}

export type StageState = Pick<HomeEntity, 'domain' | 'state' | 'details'>;
export type MotionState = StageState & Pick<HomeEntity, 'id' | 'deviceId'>;

/** 旧版分享页的动效格式，不包含原始实体与设备标识。 */
export interface VisitorEffect {
  id: string;
  lamp?: { brightness: number; kelvin: number };
  opening?: number;
  drops?: (number | null)[];
  flow?: { kind: 'heat' | 'cool' | 'dry' | 'fan' | 'purify' | 'humidify' | 'extract'; strength?: number };
}

export const SCENE_NUMBERS = ['brightness', 'color_temp_kelvin', 'current_position', 'temperature',
  'current_temperature', 'current_humidity', 'humidity', 'volume_level', 'percentage'] as const;
export const SCENE_MODES = ['mode', 'preset_mode', 'hvac_action', 'fan_mode'] as const;
