import { describe, expect, it } from 'vitest';
import { upcomingCodeChanges } from './codes';
import { toGuestView } from '../test/legacy/toGuestView';

const CARLOS_CODES = toGuestView('rsv-7d4f21c4d58c')!.accessCodes;

describe('upcomingCodeChanges', () => {
  it('Carlos: house code changes at midnight, 4 h ahead', () => {
    const r = upcomingCodeChanges(CARLOS_CODES, new Date('2026-11-30T20:00:00+01:00'));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'changes', at: '2026-12-01T00:00:00+01:00', newCode: '0112' });
  });
  it('nothing near on 28 Nov 15:50', () => {
    expect(upcomingCodeChanges(CARLOS_CODES, new Date('2026-11-28T15:50:00+01:00'))).toEqual([]);
  });
  it('starts / ends without a successor', () => {
    const c = [{ code: '1', lockId: 'l', accessPoint: 'Door', validFrom: '2026-11-28T18:00:00+01:00', validUntil: '2026-11-28T22:00:00+01:00', status: 'active' }];
    const r = upcomingCodeChanges(c, new Date('2026-11-28T10:00:00+01:00'), 24);
    expect(r.map(x => [x.kind, x.newCode])).toEqual([['starts', '1'], ['ends', null]]);
  });
});
