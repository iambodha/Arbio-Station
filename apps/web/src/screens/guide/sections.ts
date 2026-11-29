import type { GuestStay } from '@arbio-station/contracts';

type T = (key: string, vars?: Record<string, string | number>) => string;

export type GuideItem = { id: string; title: string | null; body: string };
export type GuideSection = { id: string; title: string; items: GuideItem[] };

const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['wifi', 'wlan', 'internet'],
  ['trash', 'rubbish', 'garbage', 'waste', 'mull', 'muell', 'abfall'],
];

const stripDiacritics = (s: string): string =>
  s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Normalizes text for search: strips diacritics, Markdown asterisks and word-internal hyphens ("Wi-Fi" → "wifi"). */
export function normalizeGuideText(text: string): { compact: string; spaced: string } {
  const base = stripDiacritics(text).replace(/\*/g, '').replace(/\bwi[\s-]+fi\b/g, 'wifi');
  return {
    compact: base.replace(/[-‐‑‒–—'_]/g, '').replace(/\s+/g, ' ').trim(),
    spaced: base.replace(/[-‐‑‒–—_/]+/g, ' ').replace(/\s+/g, ' ').trim(),
  };
}

function synonymsOf(token: string): readonly string[] {
  for (const group of SYNONYM_GROUPS) {
    if (group.includes(token)) return group;
  }
  return [token];
}

/** Case/diacritic/hyphen-insensitive match with common guest synonyms (Wi-Fi/WLAN/internet, trash/rubbish/garbage/waste/Müll). */
export function matchesGuideQuery(haystack: string, rawQuery: string): boolean {
  const q = normalizeGuideText(rawQuery);
  if (!q.compact) return true;
  const h = normalizeGuideText(haystack);
  if (h.compact.includes(q.compact) || (q.spaced.length > 0 && h.spaced.includes(q.spaced))) return true;
  const tokens = q.compact.split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((token) => synonymsOf(token).some((alt) => h.compact.includes(alt) || h.spaced.includes(alt)));
}

/** Sections for the guide, all from GuestStay: house rules, then the guide summaries. */
export function buildSections(stay: Pick<GuestStay, 'houseRules' | 'guide'>, t: T): GuideSection[] {
  const out: GuideSection[] = [];
  if (stay.houseRules.length)
    out.push({ id: 'rules', title: t('guide.section.rules'), items: stay.houseRules.map((r, i) => ({ id: `rule-${i}`, title: r.title, body: r.text })) });
  if (stay.guide.length)
    out.push({ id: 'guide', title: t('guide.section.guide'), items: stay.guide.map((g) => ({ id: g.sourceId, title: g.title, body: g.summary })) });
  return out;
}

/** Normalized match on section title, item titles and bodies. Empty query returns everything. */
export function searchGuide(sections: GuideSection[], q: string): GuideSection[] {
  if (!q.trim()) return sections;
  return sections.flatMap((s) => {
    if (matchesGuideQuery(s.title, q)) return [s];
    const items = s.items.filter((i) => matchesGuideQuery(`${i.title ?? ''} ${i.body}`, q));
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
