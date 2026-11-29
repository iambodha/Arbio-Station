import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPoller } from './poll';

afterEach(() => vi.useRealTimers());

function setup(opts: { fail?: () => boolean; hidden?: () => boolean } = {}) {
  vi.useFakeTimers();
  const loads: number[] = [];
  const errors: unknown[] = [];
  const data: number[] = [];
  const p = createPoller({
    load: async () => {
      loads.push(Date.now());
      if (opts.fail?.()) throw new Error('down');
      return loads.length;
    },
    onData: (d) => data.push(d),
    onError: (e) => errors.push(e),
    isHidden: opts.hidden ?? (() => false),
  });
  return { p, loads, errors, data, start: Date.now() };
}

describe('createPoller', () => {
  it('polls every 10 s while visible', async () => {
    const h = setup();
    await h.p.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.loads.map((t) => t - h.start)).toEqual([0, 10_000, 20_000, 30_000]);
    h.p.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.loads).toHaveLength(4);
  });

  it('backs off while hidden and loads at once when woken', async () => {
    let hidden = true;
    const h = setup({ hidden: () => hidden });
    await h.p.start();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(h.loads.map((t) => t - h.start)).toEqual([0, 60_000, 180_000]);
    hidden = false;
    await h.p.wake();
    expect(h.loads).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.loads).toHaveLength(5);
    h.p.stop();
  });

  it('reports errors and backs off, then recovers', async () => {
    let fail = true;
    const h = setup({ fail: () => fail });
    await h.p.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.loads.map((t) => t - h.start)).toEqual([0, 20_000]);
    expect(h.errors).toHaveLength(2);
    fail = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(h.data.length).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.data.length).toBe(2);
    h.p.stop();
  });
});
