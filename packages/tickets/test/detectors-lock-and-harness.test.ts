import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import { detectLowLockBatteries, findBackupCodeConflict } from '../src/detectors/lock-battery.js';
import { SimulatedClock } from '../src/shared/time.js';
import { replaySituations, situationEvents } from '../src/simulation/harness.js';
import { at, packData, SNAPSHOT } from './helpers.js';

describe('detector: smart lock battery low with an arrival within 24 h', () => {
  it('finds only Studio 11 (vendor_b, 9%) with Daniel arriving today', async () => {
    const data = await packData();
    const found = detectLowLockBatteries(data, SNAPSHOT, defaultConfig);
    expect(found).toHaveLength(1);
    expect(found[0]?.unitIds).toEqual(['unt-04d1cfc2733a']);
    expect(found[0]?.affectedReservations[0]?.reservationId).toBe('rsv-198d6c3f0eda');
    expect(found[0]?.subtickets[0]).toMatchObject({
      kind: 'replace_lock_battery',
      owningTeam: 'property_management_de',
    });
    expect(found[0]?.warnings[0]?.code).toBe('conflicting_backup_codes');
  });

  it('ignores vendor_a pin pads (no battery data) and finds nothing when no one arrives within 24 h', async () => {
    const data = await packData();
    expect(detectLowLockBatteries(data, at('2026-12-02T12:00:00'), defaultConfig)).toEqual([]);
  });

  it('flags the backup key box code that differs between unit notes and knowledge', async () => {
    const data = await packData();
    expect(findBackupCodeConflict('unt-04d1cfc2733a', data)?.codes.map((c) => c.code)).toEqual([
      '2580',
      '1937',
    ]);
    expect(findBackupCodeConflict('unt-6afae923ccc8', data)).toBeNull();
  });
});

describe('situation replay harness', () => {
  it('orders events in time, marks "If" events as conditional and keys them', async () => {
    const data = await packData();
    const events = situationEvents(data, ['S01']);
    expect(events.map((e) => e.key)).toEqual([
      'S01 2026-11-28T10:20',
      'S01 2026-11-28T11:40',
      'S01 2026-11-28T12:10',
      'S01 2026-11-28T13:30',
      'S01 2026-11-28T16:45',
      'S01 2026-11-28T17:10',
      'S01 2026-11-30T09:15',
    ]);
    expect(events.filter((e) => e.conditional).map((e) => e.key)).toEqual([
      'S01 2026-11-28T11:40',
      'S01 2026-11-28T12:10',
      'S01 2026-11-28T16:45',
      'S01 2026-11-30T09:15',
    ]);
  });

  it('skips conditional events unless enabled, reports unmapped ones and ticks in between', async () => {
    const data = await packData();
    const clock = new SimulatedClock(SNAPSHOT);
    let ticks = 0;
    const seen: string[] = [];
    const report = await replaySituations({
      data,
      situationIds: ['S12'],
      clock,
      enable: ['S12 2026-11-28T21:30'],
      handlers: { 'S12 2026-11-28T15:00': async (e) => void seen.push(e.key) },
      tick: async () => void ticks++,
    });
    expect(seen).toEqual(['S12 2026-11-28T15:00']);
    expect(report.skippedConditional.map((e) => e.key)).toEqual(['S12 2026-11-28T16:00']);
    expect(report.unmapped.map((e) => e.key)).toEqual(['S12 2026-11-28T21:30']);
    expect(ticks).toBeGreaterThan(100);
    expect(clock.now().toISOString()).toBe('2026-11-28T20:30:00.000Z');
  });
});
