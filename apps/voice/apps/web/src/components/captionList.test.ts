import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '@arbio-station/voice-contracts';
import { CaptionList } from './CaptionList';

function transcriptItem(overrides: Partial<TranscriptItem> & Pick<TranscriptItem, 'id' | 'text'>): TranscriptItem {
  return {
    sessionId: 'session-fixture',
    participantId: 'participant-fixture',
    role: 'arbio-station',
    kind: 'assistant',
    language: 'en',
    timestamp: '2026-01-01T00:00:00.000Z',
    sourceIds: [],
    revision: 0,
    delivery: 'generated',
    recipient: 'guest',
    provider: 'fixture-provider',
    modeEpoch: 0,
    final: false,
    ...overrides
  };
}

describe('caption accessibility announcements', () => {
  it('keeps streaming partial rewrites out of the live region while preserving the visible caption list', () => {
    const partial = transcriptItem({ id: 'partial-1', text: 'streaming partial rewrite', timestamp: '2026-01-01T00:00:01.000Z' });
    const final = transcriptItem({ id: 'final-1', text: 'final caption announcement', final: true, timestamp: '2026-01-01T00:00:02.000Z' });
    const html = renderToStaticMarkup(createElement(CaptionList, { items: [partial, final] }));

    const listOpeningTag = /<ol[^>]*>/.exec(html)?.[0] ?? '';
    expect(listOpeningTag).toContain('caption-list');
    expect(listOpeningTag).not.toContain('aria-live');
    expect(listOpeningTag).not.toContain('aria-relevant');

    const liveRegion = /<div class="visually-hidden"[^>]*>(.*?)<\/div>/.exec(html)?.[1] ?? '';
    expect(liveRegion).toContain('Arbio Station: final caption announcement');
    expect(liveRegion).not.toContain('streaming partial rewrite');

    // Visual caption behaviour is unchanged: the interim row is still rendered. The
    // visually hidden announcement is deliberately after the rows in DOM order so text
    // queries and user navigation encounter the real caption first.
    expect(html).toContain('streaming partial rewrite');
    expect(html).toContain('interim');
    expect(html.indexOf('<p>final caption announcement</p>')).toBeLessThan(html.indexOf('visually-hidden'));
  });

  it('announces a final correction rather than the superseded final row', () => {
    const superseded = transcriptItem({ id: 'old-final', text: 'outdated final text', final: true, timestamp: '2026-01-01T00:00:01.000Z' });
    const correction = transcriptItem({
      id: 'correction-final',
      text: 'corrected final text',
      final: true,
      revision: 1,
      supersedes: 'old-final',
      timestamp: '2026-01-01T00:00:02.000Z'
    });
    const html = renderToStaticMarkup(createElement(CaptionList, { items: [superseded, correction], includeSuperseded: true }));

    const liveRegion = /<div class="visually-hidden"[^>]*>(.*?)<\/div>/.exec(html)?.[1] ?? '';
    expect(liveRegion).toContain('corrected final text');
    expect(liveRegion).not.toContain('outdated final text');
  });

  it('can disable live announcements for secondary visual previews without changing rows', () => {
    const final = transcriptItem({ id: 'final-preview', text: 'preview final text', final: true });
    const html = renderToStaticMarkup(createElement(CaptionList, { items: [final], compact: true, announceFinals: false }));

    expect(html).not.toContain('aria-live');
    expect(html).toContain('preview final text');
  });
  it('labels partial delivery as observed playback with unknown completeness', () => {
    const item = transcriptItem({ id: 'partial-playback', text: 'heard output', final: true, delivery: 'partial' });
    const html = renderToStaticMarkup(createElement(CaptionList, { items: [item], showDeliveryEvidence: true }));
    expect(html).toContain('playback observed; completeness unknown');
    expect(html).not.toContain('partially played');
  });

});
