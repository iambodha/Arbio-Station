import { describe, expect, it } from 'vitest';
import { resolveUnit } from '../test/legacy/resolveUnit';

describe('resolveUnit', () => {
  const r = resolveUnit('unt-a80ad179fd0b');
  it('inherits house rules from the property', () => {
    expect(r.unit.houseRules ?? null).toBeNull();
    expect(r.houseRules?.checkOutTime).toBe('11:00');
  });
  it('orders check-in steps property -> building -> unit', () => {
    const layers = r.checkInSteps.map(s => s.layer);
    expect(layers[0]).toBe('property');
    expect(layers).toContain('building');
    expect(layers).toContain('unit');
  });
  it('resolves time zones', () => {
    expect(r.timeZone).toBe('Europe/Berlin');
    expect(resolveUnit('unt-a3bd2dc97b50').timeZone).toBe('Europe/Vienna');
  });
  it('resolves wifi and technical', () => {
    expect(r.wifi?.ssid).toBe('Lindenhof-31');
    expect(r.technical.electrical).toBe('Fuse box next to the entrance');
    expect(r.technical.heating).toBeTruthy();
  });
  it('throws on unknown unit', () => {
    expect(() => resolveUnit('unt-nope')).toThrow('unit not found');
  });
});
