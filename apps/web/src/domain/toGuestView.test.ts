import { describe, expect, it } from 'vitest';
import { raw } from '../test/legacy/data';
import { toGuestView } from '../test/legacy/toGuestView';
import people from '../../../../arbio_data/data/people.json';

const DEMO = ['rsv-3eeb36b503f1', 'rsv-4008fed7aa7f', 'rsv-198d6c3f0eda', 'rsv-7d4f21c4d58c', 'rsv-42e3c5922f83', 'rsv-0a334b7e3d49'];
const studio11 = raw.units.find(u => u.resourceId === 'unt-04d1cfc2733a') as unknown as { operationalInfo: { notes: string } };
const backupCode = studio11.operationalInfo.notes.match(/\b\d{4,6}\b/)?.[0];

describe('toGuestView', () => {
  it('returns null for unknown reservation', () => {
    expect(toGuestView('rsv-nope')).toBeNull();
  });

  it('finds the backup code to guard against', () => {
    expect(backupCode).toBe('2580');
  });

  it.each(DEMO)('leaks nothing internal for %s', id => {
    const json = JSON.stringify(toGuestView(id));
    expect(json).not.toContain('"notes"');
    for (const s of ['operationalInfo', 'pointOfContacts', 'customFieldValues', 'notes']) expect(json).not.toContain(s);
    expect(json).not.toContain(backupCode!);
    for (const p of people as { name: string }[]) expect(json).not.toContain(p.name);
    for (const o of raw.reservations.filter(x => x.resourceId !== id)) {
      const g = o.guest as unknown as { fullName: string; email: string; lastName: string };
      expect(json).not.toContain(g.fullName);
      expect(json).not.toContain(g.email);
      expect(json).not.toContain(g.lastName);
    }
  });

  it('hides the backup key step unless unlocked', () => {
    const hasBox = (v: ReturnType<typeof toGuestView>) => v!.checkInSteps.some(s => s.name === 'Backup key');
    expect(hasBox(toGuestView('rsv-198d6c3f0eda'))).toBe(false);
    expect(hasBox(toGuestView('rsv-198d6c3f0eda', { unlockBackupKey: true }))).toBe(true);
  });

  it('gives Anna her access code and unit id', () => {
    const v = toGuestView('rsv-3eeb36b503f1')!;
    expect(v.unitId).toBe('unt-a80ad179fd0b');
    const c = v.accessCodes.find(a => a.code === '446749');
    expect(c?.validUntil).toBe('2026-12-01T11:00:00+01:00');
    expect(v.lifecycle).toBe('during_stay');
    expect(v.night).toEqual({ current: 3, total: 5 });
  });

  it('gives Carlos his invented house-door codes (the data pack has none)', () => {
    const v = toGuestView('rsv-7d4f21c4d58c')!;
    expect(v.accessCodes.map(c => [c.code, c.accessPoint])).toEqual([['2611', 'Kanalblick house door'], ['0112', 'Kanalblick house door']]);
  });

  it('only exposes published, ai-eligible guest-faq tips', () => {
    const v = toGuestView('rsv-3eeb36b503f1')!;
    expect(v.guideTips.length).toBeGreaterThan(0);
    const ids = new Set(raw.knowledge.filter(k => k.latestRevision.tags.includes('guest-faq') && k.aiEligible).map(k => k.resourceId));
    expect(v.guideTips.every(t => ids.has(t.id))).toBe(true);
  });
});
