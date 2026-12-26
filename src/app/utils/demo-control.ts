import type { HomeEntity } from '@/app/types/smart-home.type';
import type { SceneCommand } from '@/app/server/smart-home/floorplan-control';

/** 仅操作演示快照，从不向设备转发。 */
export function applyDemoControl(entity: HomeEntity, command: SceneCommand) {
  const details = entity.details;
  switch (command.action) {
    case 'lightOff':
      entity.state = 'off';
      break;
    case 'lightOn':
      entity.state = 'on';
      if (command.brightness) details.brightness = Math.round(command.brightness * 2.55);
      if (command.kelvin) details.color_temp_kelvin = command.kelvin;
      break;
    case 'open':
    case 'close':
    case 'position':
      details.current_position =
        command.action === 'position' ? command.position : command.action === 'open' ? 100 : 0;
      entity.state = details.current_position ? 'open' : 'closed';
      break;
    case 'temperature':
      details.temperature = command.temperature;
      entity.state = command.mode;
      break;
    case 'mode':
      entity.state = command.mode;
      break;
    case 'power':
      entity.state = command.on ? 'on' : 'off';
      break;
    case 'speed':
      details.percentage = command.percentage;
      break;
    case 'volume':
      details.volume_level = command.volume / 100;
      break;
    case 'humidity':
      details.humidity = command.humidity;
      break;
    case 'preset':
      details.preset_mode = command.mode;
      break;
    case 'setting':
      entity.state = String(command.value);
      break;
  }
  entity.updated = Date.now();
}
