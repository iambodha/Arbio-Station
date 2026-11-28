import { describe, expect, it } from 'vitest';
import type { DeviceStatus } from '../../clients/types';
import { deviceReadings } from './deviceReadings';

const base: DeviceStatus = { online: true, micMuted: false, lastSeenAt: '2026-11-28T10:00:00+01:00', quietHours: { from: '22:00', to: '07:00' } };

describe('deviceReadings', () => {
  it('a unit without sensors yields nulls, never a crash (Review Focus 2)', () => {
    expect(deviceReadings(base, 10)).toEqual({ temperature: null, humidity: null, loudness: null, quietNudge: null });
  });
  it('below 18 °C says we were notified', () => {
    expect(deviceReadings({ ...base, temperatureC: 15 }, 10).temperature).toBe("15 °C — below comfort range; we've been notified");
    expect(deviceReadings({ ...base, temperatureC: 21 }, 10).temperature).toBe('21 °C');
  });
  it('quiet-hours nudge only with a loudness reading, from 22:00 to 07:00', () => {
    const loud = { ...base, loudnessDb: 62 };
    expect(deviceReadings(loud, 21).quietNudge).toBeNull();
    expect(deviceReadings(loud, 23).quietNudge).toContain('22:00');
    expect(deviceReadings(loud, 6).quietNudge).not.toBeNull();
    expect(deviceReadings(base, 23).quietNudge).toBeNull();
  });
});
