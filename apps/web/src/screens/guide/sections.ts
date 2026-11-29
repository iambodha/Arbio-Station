import type { GuestStay } from '@arbio-station/contracts';

type T = (key: string, vars?: Record<string, string | number>) => string;

export type GuideItem = { id: string; title: string | null; body: string };
export type GuideSection = { id: string; title: string; items: GuideItem[] };

/** Sections for the guide, all from GuestStay: house rules, then the guide summaries. */
export function buildSections(stay: Pick<GuestStay, 'houseRules' | 'guide'>, t: T): GuideSection[] {
  const out: GuideSection[] = [];
  if (stay.houseRules.length)
    out.push({ id: 'rules', title: t('guide.section.rules'), items: stay.houseRules.map((r, i) => ({ id: `rule-${i}`, title: r.title, body: r.text })) });
  if (stay.guide.length)
    out.push({ id: 'guide', title: t('guide.section.guide'), items: stay.guide.map((g) => ({ id: g.sourceId, title: g.title, body: g.summary })) });
  return out;
}

/** Case-insensitive match on section title, item titles and bodies. Empty query returns everything. */
export function searchGuide(sections: GuideSection[], q: string): GuideSection[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return sections;
  return sections.flatMap((s) => {
    if (s.title.toLowerCase().includes(needle)) return [s];
    const items = s.items.filter((i) => `${i.title ?? ''} ${i.body}`.toLowerCase().includes(needle));
    return items.length ? [{ ...s, items }] : [];
  });
}

/** Plain paragraphs and "- " list items; no markdown library. */
export function paragraphs(text: string): { kind: 'p' | 'li'; text: string }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^[-*] /.test(l) ? { kind: 'li' as const, text: l.slice(2) } : { kind: 'p' as const, text: l }));
}
