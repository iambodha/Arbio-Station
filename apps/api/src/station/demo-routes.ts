import type { ArbioDataSource } from '@arbio-station/tickets';
import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { lenientJsonBodyOf } from '../http/body.js';
import type { EventBus } from '../stream/bus.js';
import { advanceDemo } from './demo.js';
import type { StationHolder } from './holder.js';

const AdvanceBodySchema = z.strictObject({
  /** Play situation events up to this instant (ISO with offset). */
  until: z.iso.datetime({ offset: true }),
});

/** The demo never runs past the situations in the pack. */
const DEMO_END = new Date('2026-12-31T23:00:00.000Z');

/**
 * Demo controls, mounted only when DEMO_MODE=true, behind requireStaff + a lead role.
 * - POST /demo/reset    a fresh station at the snapshot (Sat 28 Nov 10:00) on a new database
 * - POST /demo/advance  { until }: play situations.json through the real intake path
 * Every change reaches /stream: projected events as usual, plus a DemoReset notice so
 * clients drop what they cached from the previous run.
 */
export const demoRoutes = (holder: StationHolder, pack: ArbioDataSource, bus: EventBus): Router => {
  const routes = Router({ caseSensitive: true, strict: true });
  let running: Promise<unknown> = Promise.resolve();
  let resets = 0;
  /** One demo control at a time (the clock only moves forward). */
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = running.then(fn, fn);
    running = run.catch(() => undefined);
    return run;
  };

  routes.post('/reset', async (_req, res) => {
    if (!holder.canReset) throw new ApiError(409, 'CONFLICT', 'This station cannot be reset');
    const station = await exclusive(() => holder.reset());
    resets += 1;
    const now = station.clock.now().toISOString();
    bus.publish({ streamId: 'demo', seq: resets, type: 'DemoReset', occurredAt: now });
    res.json({ now, tickets: (await station.tickets()).length });
  });

  routes.post('/advance', async (req, res) => {
    const body = AdvanceBodySchema.parse(lenientJsonBodyOf(req));
    const until = new Date(body.until);
    const report = await exclusive(async () => {
      const clock = holder.demoClock();
      if (!clock) throw new ApiError(409, 'CONFLICT', 'Not a demo station');
      if (until.getTime() <= clock.now().getTime()) {
        throw new ApiError(409, 'CONFLICT', 'The demo clock only moves forward');
      }
      if (until.getTime() > DEMO_END.getTime()) {
        throw new ApiError(400, 'BAD_REQUEST', 'until is after the end of the demo');
      }
      return advanceDemo(holder.current(), clock, pack, until);
    });
    res.json(report);
  });

  return routes;
};
