import { describe, expect, it } from 'vitest';
import type { StreamNotice } from '@arbio-station/api-client';
import { planConversationRefresh, planRowRefresh, touchesBuildings, touchesInbox, touchesTicket } from './targeting';

const n = (o: Partial<StreamNotice>): StreamNotice => ({
  streamId: 's',
  seq: 1,
  type: 'StatusChanged',
  occurredAt: '2026-11-28T09:00:00Z',
  resource: 'ticket',
  ticketId: null,
  conversationId: null,
  ...o,
});

describe('SSE targeting', () => {
  it('a notice for a row on screen refetches that row only', () => {
    expect(planRowRefresh(n({ ticketId: 'a' }), new Set(['a', 'b']))).toEqual({ kind: 'row', ticketId: 'a' });
  });

  it('a notice for another ticket refetches the first page (it may be new)', () => {
    expect(planRowRefresh(n({ ticketId: 'z' }), new Set(['a']))).toEqual({ kind: 'page' });
  });

  it('conversation and station notices leave the ticket list alone', () => {
    expect(planRowRefresh(n({ resource: 'conversation', conversationId: 'c1' }), new Set(['a']))).toEqual({ kind: 'none' });
    expect(planRowRefresh(n({ resource: 'station' }), new Set())).toEqual({ kind: 'none' });
  });

  it('the open ticket refetches for itself, its children and its conversations', () => {
    const rel = { childIds: ['sub-1'], conversationIds: ['c1'] };
    expect(touchesTicket(n({ ticketId: 't1' }), 't1', rel)).toBe(true);
    expect(touchesTicket(n({ ticketId: 'sub-1' }), 't1', rel)).toBe(true);
    expect(touchesTicket(n({ resource: 'conversation', conversationId: 'c1' }), 't1', rel)).toBe(true);
    expect(touchesTicket(n({ ticketId: 'other' }), 't1', rel)).toBe(false);
  });

  it('the inbox refetches on proposals, decisions, actions, policy, or a ticket it shows', () => {
    expect(touchesInbox(n({ type: 'ProposalRecorded', ticketId: 'x' }), new Set())).toBe(true);
    expect(touchesInbox(n({ type: 'DecisionRecorded', ticketId: 'x' }), new Set())).toBe(true);
    expect(touchesInbox(n({ resource: 'policy', type: 'PolicyVersionPublished' }), new Set())).toBe(true);
    expect(touchesInbox(n({ type: 'InternalNoteAdded', ticketId: 'x' }), new Set(['x']))).toBe(true);
    expect(touchesInbox(n({ type: 'InternalNoteAdded', ticketId: 'y' }), new Set(['x']))).toBe(false);
    expect(touchesInbox(n({ resource: 'conversation', type: 'ConversationUpdated' }), new Set())).toBe(false);
  });

  it('live list: refetch one conversation, or the list for a new one', () => {
    const shown = new Set(['c1']);
    expect(planConversationRefresh(n({ resource: 'conversation', conversationId: 'c1' }), shown)).toEqual({ kind: 'one', conversationId: 'c1' });
    expect(planConversationRefresh(n({ resource: 'conversation', conversationId: 'c2' }), shown)).toEqual({ kind: 'list' });
    expect(planConversationRefresh(n({ ticketId: 't' }), shown)).toEqual({ kind: 'none' });
  });

  it('buildings follow ticket and station changes', () => {
    expect(touchesBuildings(n({ ticketId: 't' }))).toBe(true);
    expect(touchesBuildings(n({ resource: 'conversation' }))).toBe(false);
  });
});
