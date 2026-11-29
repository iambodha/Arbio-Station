import { describe, expect, it } from 'vitest';
import { row } from '../test/fakeApi';
import { mergeFirstPage, removeRow, replaceRow, stillMatches } from './listState';
import { DEFAULT_QUERY } from './query';

const me = { staffId: 'stf-anna', team: 'guest_comm_de_at' };

describe('targeted row refresh', () => {
  it('replaces one row in place, keeping the order', () => {
    const rows = [row({ ticketId: 'a' }), row({ ticketId: 'b' }), row({ ticketId: 'c' })];
    const next = replaceRow(rows, row({ ticketId: 'b', title: 'Changed' }));
    expect(next.map((r) => r.ticketId)).toEqual(['a', 'b', 'c']);
    expect(next[1]?.title).toBe('Changed');
    expect(removeRow(rows, 'b').map((r) => r.ticketId)).toEqual(['a', 'c']);
  });

  it('a closed row leaves the default sheet', () => {
    expect(stillMatches(row({ status: 'closed' }), DEFAULT_QUERY, me)).toBe(false);
    expect(stillMatches(row({ status: 'closed' }), { ...DEFAULT_QUERY, includeClosed: true }, me)).toBe(true);
  });

  it('views and filters are re-checked for the refreshed row', () => {
    expect(stillMatches(row({ assignee: { staffId: 'stf-max', name: 'Max' } }), { ...DEFAULT_QUERY, view: 'mine' }, me)).toBe(false);
    expect(stillMatches(row({ assignee: { staffId: 'stf-anna', name: 'Anna' } }), { ...DEFAULT_QUERY, view: 'mine' }, me)).toBe(true);
    expect(stillMatches(row({ priority: 'high' }), { ...DEFAULT_QUERY, view: 'urgent' }, me)).toBe(false);
    expect(stillMatches(row({ overdue: true }), { ...DEFAULT_QUERY, view: 'overdue' }, me)).toBe(true);
    expect(stillMatches(row({ owningTeam: 'finops' }), { ...DEFAULT_QUERY, view: 'my_team' }, me)).toBe(false);
    expect(stillMatches(row({ priority: 'low' }), { ...DEFAULT_QUERY, priority: ['urgent'] }, me)).toBe(false);
    expect(stillMatches(row({ assignee: null }), { ...DEFAULT_QUERY, assignee: ['unassigned'] }, me)).toBe(true);
  });

  it('a fresh first page replaces the top and keeps rows paged in below', () => {
    const prev = [row({ ticketId: 'a' }), row({ ticketId: 'b' }), row({ ticketId: 'c' }), row({ ticketId: 'd' })];
    const fresh = [row({ ticketId: 'new' }), row({ ticketId: 'a' })];
    expect(mergeFirstPage(prev, 2, fresh).map((r) => r.ticketId)).toEqual(['new', 'a', 'c', 'd']);
    expect(mergeFirstPage(prev, 2, [row({ ticketId: 'c' })]).map((r) => r.ticketId)).toEqual(['c', 'd']);
  });
});
