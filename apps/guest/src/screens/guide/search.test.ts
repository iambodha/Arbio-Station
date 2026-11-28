import { describe, expect, it } from 'vitest';
import { searchGuide } from './search';
import { toGuestView } from '../../domain/toGuestView';
import { buildSections } from './sections';

const sections = buildSections(toGuestView('rsv-3eeb36b503f1')!, (k) => k);

describe('searchGuide', () => {
  it('finds the technical section for "fuse"', () => {
    expect(searchGuide(sections, 'fuse').map((s) => s.id)).toEqual(['technical']);
  });
  it('is case-insensitive', () => {
    expect(searchGuide(sections, 'FUSE').map((s) => s.id)).toEqual(['technical']);
  });
  it('empty query returns all', () => {
    expect(searchGuide(sections, '  ')).toEqual(sections);
  });
  it('no match returns []', () => {
    expect(searchGuide(sections, 'zzzqqq')).toEqual([]);
  });
});
