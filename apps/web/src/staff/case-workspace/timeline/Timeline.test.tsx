import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../../types';
import { Timeline } from './Timeline';

const ev = (id: string, at: string): TimelineEvent => ({ id, at, kind: 'note', tone: 'neutral', label: id, actor: 'x', detail: null, turn: null });

describe('Timeline', () => {
  it('prefixes a weekday for older events and shows time only for today', () => {
    // Now is "today" in Berlin at any hour; noon UTC is yesterday there between 00:00 and 01:00/02:00.
    const today = new Date();
    const old = new Date(today.getTime() - 2 * 86_400_000);
    const html = renderToString(<Timeline known={new Set()} events={[ev('old', old.toISOString()), ev('new', today.toISOString())]} />);
    const times = [...html.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map(m => m[1]);
    expect(times[0]).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    expect(times[1]).toMatch(/^\d{2}:\d{2}$/);
  });
});
