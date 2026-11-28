import { describe, expect, it } from 'vitest';
import type { Ticket } from '@arbio-station/voice-contracts';
import { mapTicketToGuestStage, STAGE_ORDER } from './stage';

const base: Ticket = {
  id: 't', title: 't', caseIds: ['c'], unitId: 'u', city: 'Berlin', scope: 'unit', team: 'maintenance', status: 'new',
  urgency: { level: 'P2', baseLevel: 'P2', modifiers: [], reason: 'r' }, guestStatus: 'g', proposedActions: [], linkedTicketIds: [],
  timeline: [{ at: '2026-11-28T09:00:00+01:00', actor: 'system', kind: 'created', text: 'x', guestVisible: true }],
};
const st = (p: Partial<Ticket>) => mapTicketToGuestStage({ ...base, ...p });

describe('mapTicketToGuestStage', () => {
  it('maps each spec row', () => {
    expect(st({ status: 'new' })).toBe('reported');
    expect(st({ status: 'triaged' })).toBe('understood');
    expect(st({ status: 'assigned' })).toBe('in_progress');
    expect(st({ status: 'in-progress' })).toBe('in_progress');
    expect(st({ status: 'waiting', waitingOn: 'guest' })).toBe('waiting_on_you');
    expect(st({ status: 'resolved' })).toBe('fixed_pending_confirmation');
    expect(st({ status: 'closed' })).toBe('resolved');
  });
  it.each(['vendor', 'parts', 'owner', 'approval', 'access'] as const)('waiting on %s: dueBy decides', w => {
    expect(st({ status: 'waiting', waitingOn: w, dueBy: '2026-11-28T16:00:00+01:00' })).toBe('scheduled');
    expect(st({ status: 'waiting', waitingOn: w })).toBe('in_progress');
  });
  it('on_the_way when latest guest-visible event starts with [on_the_way]', () => {
    const ev = (text: string, guestVisible = true) => ({ at: '2026-11-28T15:00:00+01:00', actor: 'system', kind: 'note' as const, text, guestVisible });
    const t = { status: 'waiting' as const, waitingOn: 'vendor' as const, dueBy: '2026-11-28T16:00:00+01:00' };
    expect(st({ ...t, timeline: [...base.timeline, ev('[on_the_way] Technician is coming')] })).toBe('on_the_way');
    expect(st({ ...t, timeline: [...base.timeline, ev('[on_the_way] a'), ev('Delayed')] })).toBe('scheduled');
    expect(st({ ...t, timeline: [...base.timeline, ev('[on_the_way] internal', false)] })).toBe('scheduled');
  });
  it.each(['assigned', 'in-progress', 'triaged'] as const)('on_the_way applies for status %s, not for resolved/closed', status => {
    const timeline = [...base.timeline, { at: '2026-11-28T15:00:00+01:00', actor: 'system', kind: 'note' as const, text: '[on_the_way] Coming', guestVisible: true }];
    expect(st({ status, timeline })).toBe('on_the_way');
    expect(st({ status: 'resolved', timeline })).toBe('fixed_pending_confirmation');
    expect(st({ status: 'closed', timeline })).toBe('resolved');
  });
  it('orders stages', () => { expect(STAGE_ORDER).toHaveLength(7); expect(STAGE_ORDER).not.toContain('waiting_on_you'); });
});
