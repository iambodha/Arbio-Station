// TODO(connect): Ivan
import { now } from '../../domain/clock';
import type { DeviceClient, DeviceStatus } from '../types';
import { latency } from './store';

const QUIET = { from: '22:00', to: '07:00' } as const;

export const mockDevice: DeviceClient = {
  async getStatus(unitId): Promise<DeviceStatus | null> {
    await latency();
    const at = now();
    const lastSeenAt = at.toISOString();
    if (unitId === 'unt-a80ad179fd0b') // Lindenhof Loft 31
      return { online: true, micMuted: false, lastSeenAt, temperatureC: 15, humidityPct: 58, quietHours: QUIET, backupKey: { state: 'in_place', at: '2026-11-27T12:00:00+01:00' } };
    if (unitId === 'unt-04d1cfc2733a') { // Lindenhof Studio 11, S02: key taken 23:52
      const taken = at.getTime() >= Date.parse('2026-11-28T23:52:00+01:00');
      return { online: true, micMuted: false, lastSeenAt, quietHours: QUIET,
        backupKey: taken ? { state: 'taken', at: '2026-11-28T23:52:00+01:00' } : { state: 'in_place', at: '2026-11-27T12:00:00+01:00' } };
    }
    return null;
  },
};
