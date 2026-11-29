import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../../types';
import { Timeline } from './Timeline';

const ev = (id: string, at: string, over: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id, at, kind: 'note', tone: 'neutral', label: id, actor: 'x', detail: null, turn: null, ...over,
});

describe('Timeline', () => {
  it('prefixes a weekday for older events and shows time only for today', () => {
    const today = new Date();
    const old = new Date(today.getTime() - 2 * 86_400_000);
    const html = renderToString(<Timeline known={new Set()} events={[ev('old', old.toISOString()), ev('new', today.toISOString())]} />);
    const times = [...html.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map(m => m[1]);
    expect(times[0]).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    expect(times[1]).toMatch(/^\d{2}:\d{2}$/);
  });

  it('adds a separator between event title and formatted actor name', () => {
    const html = renderToString(
      <Timeline
        known={new Set()}
        events={[ev('e1', '2026-11-28T09:00:00Z', { kind: 'approval', label: 'action.rejected', actor: 'lena.hartmann' })]}
      />,
    );
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('action.rejected · Lena Hartmann');
    expect(text).not.toContain('action.rejectedlena.hartmann');
  });

  it('suppresses duplicate e.detail when it matches the conversation turn bubble text', () => {
    const messageText = 'Wi-Fi is completely down in apartment 4B.';
    const html = renderToString(
      <Timeline
        known={new Set()}
        events={[
          ev('turn-1', '2026-11-28T09:05:00Z', {
            kind: 'message',
            label: 'Guest (web chat)',
            actor: 'Guest',
            detail: messageText,
            turn: {
              id: 'trn-1',
              at: '2026-11-28T09:05:00Z',
              speaker: 'guest',
              channel: 'web_chat',
              text: messageText,
              originalText: null,
              language: 'en',
            },
          }),
        ]}
      />,
    );
    expect(html.split(messageText)).toHaveLength(2); // rendered once inside bubble, never duplicated in e.detail
  });
});
