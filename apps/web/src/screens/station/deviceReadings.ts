import type { DeviceStatus } from '../../clients/types';
import '../../clients/mock/copy';
import { t } from '../../i18n/i18n';

const COMFORT_MIN_C = 18;
const minutes = (hhmm: string) => { const [h = 0, m = 0] = hhmm.split(':').map(Number); return h * 60 + m; };

/** Inside [from, to), handling windows that wrap midnight (22:00–07:00) and ones that don't (13:30–15:00). */
export function inWindow(localTime: string, from: string, to: string): boolean {
  const [m, f, e] = [minutes(localTime), minutes(from), minutes(to)];
  return f <= e ? m >= f && m < e : m >= f || m < e;
}

/** Copy for each reading; null = no sensor value (the screen says "Sensor not attached" or hides the row). localTime is "HH:MM" in the unit's zone. */
export function deviceReadings(s: DeviceStatus, localTime: string) {
  const { from, to } = s.quietHours;
  return {
    temperature: s.temperatureC === undefined ? null : t(s.temperatureC < COMFORT_MIN_C ? 'device.temp.low' : 'device.temp.value', { t: s.temperatureC }),
    humidity: s.humidityPct === undefined ? null : t('device.humidity.value', { h: s.humidityPct }),
    loudness: s.loudnessDb === undefined ? null : t('device.loudness.value', { db: s.loudnessDb }),
    quietNudge: s.loudnessDb !== undefined && inWindow(localTime, from, to) ? t('device.quietNudge', { from, to }) : null,
  };
}
