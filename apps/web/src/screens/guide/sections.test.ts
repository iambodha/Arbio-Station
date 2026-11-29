import { describe, expect, it } from 'vitest';
import { buildSections, paragraphs, searchGuide } from './sections';

const t = (k: string) => k;
const stay = {
  houseRules: [{ title: 'Quiet hours', text: 'Please keep it quiet from 22:00.' }],
  guide: [{ sourceId: 'src_guide00001', title: 'Rubbish', summary: 'Bins are in the courtyard.\n- Paper: blue bin' }],
};

describe('guide sections (from GuestStay only)', () => {
  it('builds rules then guide, and searches titles and bodies', () => {
    const s = buildSections(stay, t);
    expect(s.map((x) => x.id)).toEqual(['rules', 'guide']);
    expect(searchGuide(s, 'courtyard').map((x) => x.id)).toEqual(['guide']);
    expect(searchGuide(s, 'QUIET')[0]?.items[0]?.title).toBe('Quiet hours');
    expect(searchGuide(s, 'nothing-like-this')).toEqual([]);
    expect(buildSections({ houseRules: [], guide: [] }, t)).toEqual([]);
  });
  it('paragraphs and list items', () => {
    expect(paragraphs('A\n- b\n\nC')).toEqual([
      { kind: 'p', text: 'A' },
      { kind: 'li', text: 'b' },
      { kind: 'p', text: 'C' },
    ]);
  });
});
