import type { GuestGuide, GuestStay, GuideEntry } from '@arbio-station/api-client';

type T = (key: string, vars?: Record<string, string | number>) => string;

export type GuideItem = { id: string; title: string | null; body: string; status?: GuestStay['unit']['amenities'][number]['status'] };
export type GuideSection = { id: string; title: string; items: GuideItem[] };

const ORDER: readonly GuideEntry['category'][] = ['arrival', 'apartment', 'house_rules', 'facilities', 'technical', 'local', 'departure', 'other'];

/** Sections for the guide, all from the server: the stay's house rules and amenities, then /guest/guide by category. */
export function buildSections(stay: GuestStay, guide: GuestGuide, t: T): GuideSection[] {
  const out: GuideSection[] = [];
  if (stay.unit.houseRules.length)
    out.push({ id: 'rules', title: t('guide.section.rules'), items: stay.unit.houseRules.map((r, i) => ({ id: `rule-${i}`, ...splitLabel(r) })) });
  if (stay.unit.amenities.length)
    out.push({
      id: 'amenities',
      title: t('guide.section.amenities'),
      items: stay.unit.amenities.map((a, i) => ({ id: `amenity-${i}`, title: a.name, body: t(`guide.status.${a.status}`), status: a.status })),
    });
  for (const cat of ORDER) {
    const entries = guide.entries.filter((e) => e.category === cat);
    if (entries.length) out.push({ id: cat, title: t(`guide.category.${cat}`), items: entries.map((e) => ({ id: e.id, title: e.title, body: e.body })) });
  }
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

/** "Keys: Nothing to return…" → title "Keys", body "Nothing to return…"; text without a short label stays as is. */
export function splitLabel(text: string): { title: string | null; body: string } {
  const m = /^([^:.\n]{2,32}):\s+(.+)$/s.exec(text.trim());
  // "Yellow: packaging. Blue: paper." is a list of labels, not one: keep it whole.
  if (!m?.[1] || !m[2] || /[.;]\s*[^\s:.][^:.]{0,20}:\s/.test(m[2])) return { title: null, body: text };
  return { title: m[1].trim(), body: m[2].trim() };
}
