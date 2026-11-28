import { describe, expect, it } from 'vitest';
import { SEEDS } from '../clients/mock/seeds';
import { renderCaseMarkdown } from './caseMarkdown';

const anna = SEEDS.tickets.find(t => t.id === 'tkt-anna-heating')!;
const md = renderCaseMarkdown(anna, {
  reservationId: 'rsv-3eeb36b503f1', unitId: 'unt-a80ad179fd0b', guestStage: 'waiting_on_you', language: 'en',
  quotes: ['Hello, there is no heating and no hot water since the night.'], photos: [], decisions: [],
});

describe('renderCaseMarkdown', () => {
  it('has front-matter, headings in order and one timeline row per event', () => {
    expect(md).toContain('caseId: tkt-anna-heating');
    expect(md).toContain('reservationId: rsv-3eeb36b503f1');
    expect(md).toContain('unitId: unt-a80ad179fd0b');
    expect(md).toContain('guestStage: waiting_on_you');
    expect(md).toContain('urgency: high');
    const heads = ['## Summary', '## Guest & stay', '## What the guest reported', '## Evidence', '## What was already tried',
      '## Guest decisions & consents', '## Open questions', '## Timeline', '## Suggested next step'];
    const at = heads.map(h => md.indexOf(h));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(md).toContain('| Time | Source | Event |');
    expect(md.split('\n').filter(l => /^\| 2026-/.test(l))).toHaveLength(anna.timeline.length);
  });
  it('matches snapshot', () => expect(md).toMatchSnapshot());
});
