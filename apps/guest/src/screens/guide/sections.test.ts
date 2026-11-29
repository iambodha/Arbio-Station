import { describe, expect, it } from 'vitest';
import { stayFixture } from '../../test/fixtures';
import { buildSections, paragraphs, searchGuide } from './sections';

const guide = {
  entries: [
    { id: 'k1', category: 'technical' as const, title: 'Fuse box', body: 'In the hallway cupboard.', language: 'en' },
    { id: 'k2', category: 'arrival' as const, title: 'Parking', body: 'Street parking only.\n- Free on Sundays', language: 'en' },
  ],
};
const sections = buildSections(stayFixture(), guide, (k) => k);

describe('guide sections', () => {
  it('stay rules and amenities first, then server entries in category order', () => {
    expect(sections.map((s) => s.id)).toEqual(['rules', 'amenities', 'arrival', 'technical']);
  });
  it('search matches item text and keeps only matching items', () => {
    expect(searchGuide(sections, 'FUSE').map((s) => s.items.map((i) => i.id))).toEqual([['k1']]);
    expect(searchGuide(sections, '  ')).toEqual(sections);
    expect(searchGuide(sections, 'zzzqqq')).toEqual([]);
  });
  it('splits paragraphs and list items', () => {
    expect(paragraphs('Street parking only.\n- Free on Sundays')).toEqual([
      { kind: 'p', text: 'Street parking only.' },
      { kind: 'li', text: 'Free on Sundays' },
    ]);
  });
});
