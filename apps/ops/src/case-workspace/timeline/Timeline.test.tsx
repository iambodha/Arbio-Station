import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../../types';
import { Timeline } from './Timeline';

const ev = (id: string, at: string): TimelineEvent => ({ id, at, kind: 'note', tone: 'neutral', label: id, actor: 'x', detail: null, turn: null });

describe('Timeline', () => {
  it('prefixes a weekday for older events and shows time only for today', () => {
    const today = new Date(); today.setUTCHours(12, 0, 0, 0);
    const old = new Date(today.getTime() - 2 * 86_400_000);
    const html = renderToString(<Timeline known={new Set()} events={[ev('old', old.toISOString()), ev('new', today.toISOString())]} />);
    const times = [...html.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map(m => m[1]);
    expect(times[0]).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    expect(times[1]).toMatch(/^\d{2}:\d{2}$/);
  });
});
