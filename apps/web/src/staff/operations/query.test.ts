import { describe, expect, it } from 'vitest';
import type { CaseQuery, OperationsRow } from '../types';
import { DEFAULT_QUERY, applyQuery, matchesView, parseQuery, serializeQuery, viewCounts } from './query';

const now = new Date('2026-11-28T09:30:00+01:00');
const min = (m: number) => new Date(now.getTime() + m * 60_000).toISOString();
const row = (o: Partial<OperationsRow> = {}): OperationsRow => ({
  caseId: 'c', ref: 'C-1', title: 'T', property: 'Mitte 4B', guestInitials: 'A. B.', priority: 'P2', caseState: 'investigating',
  aiState: 'investigating', needsHumanReason: null, nextAction: 'Do', waitingOn: null, dueAt: null, assignee: null,
  confidence: 0.5, channel: 'chat', updatedAt: min(-5), pendingApprovals: 0, runtimeMode: 'simulation', ...o,
});
const other = { id: 'stf-x', name: 'X', initials: 'XX' };

describe('matchesView', () => {
  it('needs_me respects assignee', () => {
    expect(matchesView(row({ aiState: 'needs_human', assignee: other }), 'needs_me', 'stf-ys', now)).toBe(false);
    expect(matchesView(row({ aiState: 'needs_human', assignee: null }), 'needs_me', 'stf-ys', now)).toBe(true);
    expect(matchesView(row({ aiState: 'acting', pendingApprovals: 1 }), 'needs_me', 'stf-ys', now)).toBe(true);
  });
  it('includes new guest reports, assist cases, and canonical staff decision states in Needs me', () => {
    for (const patch of [
      { caseState: 'new' },
      { caseState: 'needs_human' },
      { aiState: 'awaiting_approval' },
      { agentMode: 'assist' },
      { nextActionActor: 'staff' },
      { waitingOn: 'staff' },
      { waitingOn: 'internal_team' },
    ] as const) {
      expect(matchesView(row({ aiState: 'idle', ...patch }), 'needs_me', 'stf-ys', now)).toBe(true);
    }
    expect(matchesView(row({ caseState: 'resolved', aiState: 'idle', waitingOn: 'staff' }), 'needs_me', 'stf-ys', now)).toBe(false);
  });
  it('ai_managing excludes rows with pending approvals and counts canonical AI states', () => {
    expect(matchesView(row({ aiState: 'acting' }), 'ai_managing', 'stf-ys', now)).toBe(true);
    expect(matchesView(row({ aiState: 'acting', pendingApprovals: 1 }), 'ai_managing', 'stf-ys', now)).toBe(false);
    expect(matchesView(row({ aiState: 'waiting_external' }), 'waiting', 'stf-ys', now)).toBe(true);
    const rows = [row({ aiState: 'working' }), row({ aiState: 'waiting_on_tool' })];
    expect(viewCounts(rows, DEFAULT_QUERY, 'stf-ys', now).ai_managing).toBe(2);
    expect(matchesView(rows[1]!, 'waiting', 'stf-ys', now)).toBe(true);
  });
  it('sla_risk is within 30 min or past, never for terminal or out-of-epoch on_track demo rows', () => {
    expect(matchesView(row({ dueAt: min(29) }), 'sla_risk', 'stf-ys', now)).toBe(true);
    expect(matchesView(row({ dueAt: min(31) }), 'sla_risk', 'stf-ys', now)).toBe(false);
    expect(matchesView(row({ dueAt: min(-10) }), 'sla_risk', 'stf-ys', now)).toBe(true);
    expect(matchesView(row({ dueAt: min(-10), caseState: 'resolved' }), 'sla_risk', 'stf-ys', now)).toBe(false);
    expect(matchesView(row({ dueAt: '2026-06-12T10:30:00Z', slaRisk: 'on_track' }), 'sla_risk', 'stf-ys', now)).toBe(false);
    expect(matchesView(row({ dueAt: '2026-06-12T10:30:00Z', slaRisk: 'breached' }), 'sla_risk', 'stf-ys', now)).toBe(true);
  });
});

describe('applyQuery', () => {
  const q = (o: Partial<CaseQuery> = {}): CaseQuery => ({ ...DEFAULT_QUERY, view: 'all', ...o });
  it('shows every open state by default, including new idle and unknown agent states', () => {
    const rows = ['new', 'investigating', 'executing', 'waiting', 'needs_human', 'verifying', 'provider_pending'].map(
      (caseState, i) => row({ caseId: String(i), caseState: caseState as OperationsRow['caseState'], aiState: 'unknown' }));
    expect(applyQuery(rows, DEFAULT_QUERY, 'stf-ys', now)).toHaveLength(rows.length);
  });
  it('filters live properties by id', () => {
    expect(applyQuery([row({ propertyId: 'prp-000001' })], q({ filters: { ...DEFAULT_QUERY.filters, property: ['prp-000001'] } }), 'stf-ys', now)).toHaveLength(1);
  });
  it('sorts priority asc, ties by dueAt (null last) then updatedAt desc', () => {
    const rows = [
      row({ caseId: 'a', priority: 'P2' }),
      row({ caseId: 'b', priority: 'P1', dueAt: null }),
      row({ caseId: 'c', priority: 'P1', dueAt: min(50) }),
      row({ caseId: 'd', priority: 'P1', dueAt: min(10) }),
    ];
    expect(applyQuery(rows, q(), 'stf-ys', now).map(r => r.caseId)).toEqual(['d', 'c', 'b', 'a']);
  });
  it('searches case-insensitively across fields', () => {
    const rows = [row({ caseId: 'a', property: 'Kanalblick 1.2' }), row({ caseId: 'b' })];
    expect(applyQuery(rows, q({ search: 'kanal' }), 'stf-ys', now).map(r => r.caseId)).toEqual(['a']);
  });
  it('hides terminal cases in open views unless aiState asks for done, and surfaces them in resolved view', () => {
    const rows = [
      row({ caseId: 'a' }),
      row({ caseId: 'z1', caseState: 'resolved', aiState: 'done' }),
      row({ caseId: 'z2', caseState: 'cancelled', aiState: 'idle' }),
      row({ caseId: 'z3', caseState: 'failed', aiState: 'idle' }),
    ];
    expect(applyQuery(rows, q(), 'stf-ys', now).map(r => r.caseId)).toEqual(['a']);
    expect(applyQuery(rows, q({ view: 'resolved' }), 'stf-ys', now).map(r => r.caseId).sort()).toEqual(['z1', 'z2', 'z3']);
    const counts = viewCounts(rows, DEFAULT_QUERY, 'stf-ys', now);
    expect(counts.all).toBe(1);
    expect(counts.resolved).toBe(3);
    const f = { property: [], priority: [], assignee: [], aiState: ['done' as const] };
    expect(applyQuery(rows, q({ filters: f }), 'stf-ys', now).map(r => r.caseId)).toEqual(['z1']);
  });
  it('viewCounts ignores the view but respects search', () => {
    const rows = [row({ caseId: 'a', aiState: 'waiting_external', title: 'boiler' }), row({ caseId: 'b', title: 'lock' })];
    const c = viewCounts(rows, q({ view: 'waiting', search: 'boiler' }), 'stf-ys', now);
    expect(c.all).toBe(1);
    expect(c.waiting).toBe(1);
    expect(c.ai_managing).toBe(0);
  });
});

describe('url params', () => {
  it('invalid values fall back to defaults (view=all)', () => {
    const p = parseQuery(new URLSearchParams('view=nope&sort=xyz&pri=P9,P1'));
    expect(p.view).toBe('all');
    expect(p.sort).toBe('priority');
    expect(p.filters.priority).toEqual(['P1']);
  });
  it('round-trips and omits defaults', () => {
    const q: CaseQuery = { view: 'sla_risk', search: 'lock', sort: 'dueAt', dir: 'desc', cursor: null,
      filters: { property: ['Mitte 4B', 'Kanalblick 1.2'], priority: ['P1', 'P2'], aiState: ['needs_human'], assignee: ['unassigned', 'stf-ys'] } };
    expect(parseQuery(serializeQuery(q))).toEqual(q);
    expect(serializeQuery(DEFAULT_QUERY).toString()).toBe('');
  });
});
