import { describe, expect, it } from 'vitest';
import { buildSections, searchGuide } from './sections';

const sections = buildSections({ houseRules: [], guide: [{ sourceId: 'src_guide00001', title: 'Electrical', summary: 'The fuse box is in the hallway.' }] }, (k) => k);

describe('searchGuide', () => {
  it('finds the server-provided guide section for "fuse"', () => {
    expect(searchGuide(sections, 'fuse').map((s) => s.id)).toEqual(['guide']);
  });
  it('is case-insensitive', () => {
    expect(searchGuide(sections, 'FUSE').map((s) => s.id)).toEqual(['guide']);
  });
  it('empty query returns all', () => {
    expect(searchGuide(sections, '  ')).toEqual(sections);
  });
  it('no match returns []', () => {
    expect(searchGuide(sections, 'zzzqqq')).toEqual([]);
  });
});
