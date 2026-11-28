import { describe, expect, it } from 'vitest';
import type { DeviceStatus } from '../../clients/types';
import { deviceReadings } from './deviceReadings';

const base: DeviceStatus = { online: true, micMuted: false, lastSeenAt: '2026-11-28T10:00:00+01:00', quietHours: { from: '22:00', to: '07:00' } };

describe('deviceReadings', () => {
  it('a unit without sensors yields nulls, never a crash (Review Focus 2)', () => {
    expect(deviceReadings(base, '10:00')).toEqual({ temperature: null, humidity: null, loudness: null, quietNudge: null });
  });
  it('below 18 °C says we were notified', () => {
    expect(deviceReadings({ ...base, temperatureC: 15 }, '10:00').temperature).toBe("15 °C — below comfort range; we've been notified");
    expect(deviceReadings({ ...base, temperatureC: 21 }, '10:00').temperature).toBe('21 °C');
  });
  it('quiet-hours nudge only with a loudness reading, from 22:00 to 07:00 (minutes count)', () => {
    const loud = { ...base, loudnessDb: 62 };
    expect(deviceReadings(loud, '21:59').quietNudge).toBeNull();
    expect(deviceReadings(loud, '22:00').quietNudge).toContain('22:00');
    expect(deviceReadings(loud, '06:59').quietNudge).not.toBeNull();
    expect(deviceReadings(loud, '07:00').quietNudge).toBeNull();
    expect(deviceReadings(base, '23:00').quietNudge).toBeNull();
  });
  it('a window that does not wrap midnight, with minutes', () => {
    const q = { from: '13:30', to: '15:00' } as unknown as DeviceStatus['quietHours'];
    const loud = { ...base, loudnessDb: 62, quietHours: q };
    expect(deviceReadings(loud, '13:29').quietNudge).toBeNull();
    expect(deviceReadings(loud, '13:30').quietNudge).not.toBeNull();
    expect(deviceReadings(loud, '14:59').quietNudge).not.toBeNull();
    expect(deviceReadings(loud, '15:00').quietNudge).toBeNull();
    expect(deviceReadings(loud, '23:00').quietNudge).toBeNull();
  });
});
