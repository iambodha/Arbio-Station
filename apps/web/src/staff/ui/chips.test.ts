import { describe, expect, it } from 'vitest';
import { formatSla } from './chips';

const now = new Date('2026-11-28T09:30:00+01:00');
const due = (m: number) => new Date(now.getTime() + m * 60_000).toISOString();

describe('formatSla', () => {
  it('formats remaining time and tone', () => {
    expect(formatSla(null, now)).toEqual({ text: '—', tone: 'none' });
    expect(formatSla(due(24), now)).toEqual({ text: '00:24', tone: 'red' });
    expect(formatSla(due(90), now)).toEqual({ text: '01:30', tone: 'amber' });
    expect(formatSla(due(180), now)).toEqual({ text: '03:00', tone: 'none' });
    expect(formatSla(due(-15), now)).toEqual({ text: '-00:15', tone: 'red' });
  });

  it('shows formatted Berlin timestamps instead of false red breach countdowns on frozen demo clocks', () => {
    const demoDue = '2026-06-12T10:30:00Z';
    const res = formatSla(demoDue, now, { demo: true, slaRisk: 'on_track' });
    expect(res.tone).toBe('none');
    expect(res.text).toBe('12 Jun 12:30');
    expect(res.text).not.toContain('-');
    expect(formatSla(demoDue, now, { demo: true, slaRisk: 'breached' }).tone).toBe('red');
  });
});
