import type { DomainEvent } from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import { guestStagesOf, guestTimelineOf } from '../../src/guest/index.js';
import { fixture } from '../cases/fixtures.js';

const at = (m: number) => `2026-11-28T10:${String(m).padStart(2, '0')}:00.000Z`;
const ev = (type: string, data: Record<string, unknown>, m: number) =>
  ({
    id: `evt_${type.replace(/\W/g, '')}${m}`,
    type,
    occurredAt: at(m),
    data,
  }) as unknown as DomainEvent;

describe('guest case templates (closed, guest-safe)', () => {
  const s = fixture(1);
  s.actions = [
    {
      ...({} as (typeof s.actions)[number]),
      id: 'act_00000001',
      toolId: 'maintenance.create_work_order',
    } as (typeof s.actions)[number],
  ];
  const events = [
    ev('case.opened', { caseId: s.case.id, title: 'SECRET internal title' }, 0),
    ev('case.state_changed', { to: 'investigating', waitingOn: null }, 1),
    ev('case.note_added', { note: { text: 'INTERNAL note: vendor X is slow' } }, 2),
    ev('action.execution_confirmed', { actionId: 'act_00000001' }, 3),
    ev('case.state_changed', { to: 'waiting', waitingOn: 'external_party' }, 4),
    ev('case.state_changed', { to: 'verifying', waitingOn: null }, 5),
  ];

  it('renders only templates, never titles, notes or tool payloads', () => {
    const timeline = guestTimelineOf(events, s);
    expect(timeline.map((e) => e.text)).toEqual([
      'We received your report.',
      'We are looking into it.',
      'A repair has been arranged.',
      'We are waiting for a partner to get back to us.',
      'We think it is fixed. Please tell us whether it works again.',
    ]);
    const json = JSON.stringify(timeline);
    expect(json).not.toMatch(/SECRET|INTERNAL|vendor/);
  });

  it('marks stages done / current / upcoming from the case state and when each was reached', () => {
    s.case.state = 'verifying';
    const stages = guestStagesOf(events, s);
    expect(stages.map((x) => [x.key, x.state, x.at])).toEqual([
      ['received', 'done', s.case.createdAt],
      ['diagnosing', 'done', at(1)],
      ['fixing', 'done', at(4)],
      ['checking', 'current', at(5)],
      ['done', 'upcoming', null],
    ]);
    s.case.state = 'resolved';
    const done = guestStagesOf(events, s);
    expect(done.at(-1)).toMatchObject({ key: 'done', state: 'done', label: 'Fixed' });
    s.case.state = 'cancelled';
    expect(guestStagesOf(events, s).at(-1)).toMatchObject({ label: 'Closed' });
  });
});
