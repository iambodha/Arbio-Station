import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdvanceReport } from '../src/station/demo.js';
import {
  call,
  createStationApp,
  expectNoSecretsOrPersonalData,
  type StationTestApp,
  staffSession,
} from './helpers/station.js';

const LENA = { staffId: 'lena.hartmann', team: 'guest_comm_de_at', role: 'member' } as const;
const JONAS = {
  staffId: 'jonas.albrecht',
  team: 'property_management_de',
  role: 'lead',
} as const;

describe('demo controls are off unless DEMO_MODE=true', () => {
  let t: StationTestApp;
  afterAll(async () => t.close());

  it('POST /demo/reset does not exist without demo mode', async () => {
    t = await createStationApp();
    const jonas = await staffSession(t, JONAS);
    expect((await call(t, 'POST', '/demo/reset', { cookie: jonas })).status).toBe(404);
    expect((await call(t, 'POST', '/demo/advance', { cookie: jonas, body: {} })).status).toBe(404);
  });
});

describe('demo controls (DEMO_MODE=true): reset to the snapshot, advance through the real intake path', () => {
  let t: StationTestApp;
  let lena: string;
  let jonas: string;
  let bootstrapIds: string[];

  beforeAll(async () => {
    t = await createStationApp({ demoMode: true });
    lena = await staffSession(t, LENA);
    jonas = await staffSession(t, JONAS);
    bootstrapIds = (await t.holder.current().tickets()).map((c) => c.id).sort();
  });
  afterAll(async () => t.close());

  it('starts at the snapshot with the bootstrap tickets (Sat 28 Nov 10:00 Berlin)', async () => {
    expect(t.holder.demoClock()?.now().toISOString()).toBe('2026-11-28T09:00:00.000Z');
    expect((await t.holder.current().tickets()).length).toBeGreaterThan(0);
  });

  it('is admin-only: a 2FA-verified member gets 403, no session 401', async () => {
    expect((await call(t, 'POST', '/demo/reset')).status).toBe(401);
    expect((await call(t, 'POST', '/demo/reset', { cookie: lena })).status).toBe(403);
  });

  it('advance plays situations.json up to the given time; every change reaches /stream', async () => {
    const before = t.notices.length;
    const res = await call(t, 'POST', '/demo/advance', {
      cookie: jonas,
      body: { until: '2026-11-28T12:30:00+01:00' },
    });
    expect(res.status).toBe(200);
    const report = (await res.json()) as AdvanceReport;
    expect(report.from).toBe('2026-11-28T09:00:00.000Z');
    expect(report.to).toBe('2026-11-28T11:30:00.000Z');
    const handled = report.steps.filter((s) => s.outcome === 'handled');
    expect(handled.map((s) => s.key)).toContain('S01 2026-11-28T10:20');
    // Every scripted payload passed the real intake validation and handlers.
    expect(report.steps.flatMap((s) => s.errors)).toEqual([]);
    expect(t.notices.length).toBeGreaterThan(before);
    expectNoSecretsOrPersonalData(report, t.pack);
  }, 120_000);

  it('the demo clock only moves forward', async () => {
    const res = await call(t, 'POST', '/demo/advance', {
      cookie: jonas,
      body: { until: '2026-11-28T11:00:00+01:00' },
    });
    expect(res.status).toBe(409);
  });

  it('reset starts a fresh station at the snapshot and tells /stream clients to reload', async () => {
    const before = await t.holder.current().tickets();
    const res = await call(t, 'POST', '/demo/reset', { cookie: jonas });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ now: '2026-11-28T09:00:00.000Z' });
    const after = await t.holder.current().tickets();
    const versions = (cs: readonly { version: number }[]) => cs.reduce((n, c) => n + c.version, 0);
    // Same bootstrap tickets, without what the advance added to them.
    expect(after.map((c) => c.id).sort()).toEqual(bootstrapIds);
    expect(after.length).toBeLessThan(before.length);
    expect(versions(after)).toBeLessThan(versions(before));
    expect(t.notices.at(-1)).toMatchObject({ streamId: 'demo', type: 'DemoReset' });
    // The audit chain of the fresh demo database verifies.
    const chain = await call(t, 'GET', '/audit/chain', { cookie: jonas });
    expect(await chain.json()).toMatchObject({ ok: true });
  });
});
