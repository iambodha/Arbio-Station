import type { DeviceStatus } from '../../clients/types';
import { t } from '../../i18n/i18n';

const COMFORT_MIN_C = 18;

/** Copy for each reading; null = no sensor value (the screen says "Sensor not attached" or hides the row). */
export function deviceReadings(s: DeviceStatus, localHour: number) {
  const { from, to } = s.quietHours; // wraps midnight: 22:00–07:00
  const quiet = localHour >= parseInt(from) || localHour < parseInt(to);
  return {
    temperature: s.temperatureC === undefined ? null : t(s.temperatureC < COMFORT_MIN_C ? 'device.temp.low' : 'device.temp.value', { t: s.temperatureC }),
    humidity: s.humidityPct === undefined ? null : t('device.humidity.value', { h: s.humidityPct }),
    loudness: s.loudnessDb === undefined ? null : t('device.loudness.value', { db: s.loudnessDb }),
    quietNudge: s.loudnessDb !== undefined && quiet ? t('device.quietNudge', { from, to }) : null,
  };
}
