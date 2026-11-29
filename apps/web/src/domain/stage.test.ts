import { describe, expect, it } from 'vitest';
import { caseFixture } from '../test/fixtures';
import { byUpdated, isOpen, needsAnswer, toneOf } from './stage';

describe('case list helpers (server status only)', () => {
  it('open = not resolved/closed; tone follows the server flags', () => {
    expect(isOpen({ status: 'working_on_it' })).toBe(true);
    expect(isOpen({ status: 'resolved' })).toBe(false);
    expect(isOpen({ status: 'closed' })).toBe(false);
    expect(toneOf({ status: 'waiting_for_you', needsGuestAction: true })).toBe('lime');
    expect(toneOf({ status: 'working_on_it', needsGuestAction: false })).toBe('amber');
    expect(toneOf({ status: 'resolved', needsGuestAction: false })).toBe('ink');
  });

  it('the newest open case needing the guest comes first; no case is invented', () => {
    const a = caseFixture({ caseId: 'cas_aaaaaaaa01', needsGuestAction: true, updatedAt: '2026-11-28T08:00:00.000Z' });
    const b = caseFixture({ caseId: 'cas_bbbbbbbb02', needsGuestAction: true, updatedAt: '2026-11-28T09:00:00.000Z' });
    const c = caseFixture({ caseId: 'cas_cccccccc03', status: 'resolved', needsGuestAction: true, updatedAt: '2026-11-28T10:00:00.000Z' });
    expect(needsAnswer([a, b, c])?.caseId).toBe('cas_bbbbbbbb02');
    expect(needsAnswer([])).toBeUndefined();
    expect(byUpdated([a, b, c]).map((x) => x.caseId)).toEqual(['cas_cccccccc03', 'cas_bbbbbbbb02', 'cas_aaaaaaaa01']);
  });
});
