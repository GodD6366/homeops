import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';

export const TZ = 'Asia/Shanghai';
dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.tz.setDefault(TZ);

export function utcDayjs(args?: string | number) {
  return dayjs.tz(args);
}

export function utcDayjsShort(args?: string | number) {
  return dayjs.tz(parseFloat(args + '000'));
}
