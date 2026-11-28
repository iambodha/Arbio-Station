import { describe, expect, it } from 'vitest';
import type { GuestCaseView, GuestQuestion, Notice } from '../../clients/types';
import { homeSlot } from './homeSlot';

const q: GuestQuestion = { id: 'q1', kind: 'allow_entry', prompt: 'Allow?', options: [], proposed: false };
const c = (id: string, p: Partial<GuestCaseView> = {}): GuestCaseView => ({
  id, reservationId: 'r', title: `Case ${id}`, category: 'other', stage: 'in_progress', ownerLabel: '', nextMoment: null,
  createdAt: '2026-11-28T08:00:00Z', updatedAt: '2026-11-28T08:00:00Z', updates: [], photos: [], question: null, urgent: false, ...p,
});
const n = (id: string, severity: Notice['severity']): Notice => ({ id, scope: 'building', severity, title: id, whatToDo: '', startsAt: '', expectedEnd: null, updatedAt: '' });

describe('homeSlot', () => {
  it('unanswered question wins over everything', () => {
    const s = homeSlot([c('a', { updatedAt: '2026-11-28T09:00:00Z' }), c('b', { question: q })], [n('x', 'safety')]);
    expect(s).toMatchObject({ kind: 'answer', caseId: 'b' });
  });
  it('answered question does not count', () => {
    expect(homeSlot([c('a', { question: { ...q, answeredOptionId: 'o' } })], [])?.kind).toBe('stage');
  });
  it('else most recently updated non-resolved case', () => {
    const s = homeSlot([c('a', { updatedAt: '2026-11-28T07:00:00Z' }), c('b', { updatedAt: '2026-11-28T09:00:00Z', nextMoment: { text: 'Tech 16:00' } }), c('r', { stage: 'resolved', updatedAt: '2026-11-28T10:00:00Z' })], []);
    expect(s).toEqual({ kind: 'stage', caseId: 'b', text: 'Case b · Tech 16:00' });
  });
  it('else most severe notice', () => {
    expect(homeSlot([c('r', { stage: 'resolved' })], [n('i', 'info'), n('s', 'safety'), n('d', 'disruption')])).toMatchObject({ kind: 'notice', notice: { id: 's' } });
  });
  it('else null', () => { expect(homeSlot([], [])).toBeNull(); });
});
