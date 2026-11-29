import { describe, expect, it } from 'vitest';
import { buildSections, searchGuide } from './sections';

const sections = buildSections(
  {
    houseRules: [{ title: 'Mülltrennung', text: 'Restmüll und Papier stehen im Hof.' }],
    guide: [
      { sourceId: 'src_guide00001', title: 'Electrical', summary: 'The fuse box is in the hallway.' },
      { sourceId: 'src_guide00002', title: '**Wi-Fi**', summary: 'Connect to the router in the living room.' },
      { sourceId: 'src_guide00003', title: 'Rubbish', summary: 'Courtyard containers near the gate.' },
    ],
  },
  (k) => k,
);

describe('searchGuide', () => {
  it('finds the server-provided guide section for "fuse"', () => {
    expect(searchGuide(sections, 'fuse').map((s) => s.id)).toEqual(['guide']);
  });
  it('is case-insensitive', () => {
    expect(searchGuide(sections, 'FUSE').map((s) => s.id)).toEqual(['guide']);
  });
  it('matches "wifi", "wi-fi", "wlan", and "internet" across hyphens and synonyms', () => {
    for (const q of ['wifi', 'Wi-Fi', 'wi fi', 'wlan', 'internet']) {
      const res = searchGuide(sections, q);
      expect(res.flatMap((s) => s.items.map((i) => i.id)), q).toContain('src_guide00002');
    }
  });
  it('matches trash/rubbish/garbage/waste/müll synonyms and strips diacritics', () => {
    for (const q of ['trash', 'rubbish', 'garbage', 'waste', 'müll', 'mull', 'muell', 'abfall']) {
      const res = searchGuide(sections, q);
      const ids = res.flatMap((s) => s.items.map((i) => i.id));
      expect(ids, q).toContain('rule-0');
      expect(ids, q).toContain('src_guide00003');
    }
  });
  it('empty query returns all', () => {
    expect(searchGuide(sections, '  ')).toEqual(sections);
  });
  it('no match returns []', () => {
    expect(searchGuide(sections, 'zzzqqq')).toEqual([]);
  });
});
