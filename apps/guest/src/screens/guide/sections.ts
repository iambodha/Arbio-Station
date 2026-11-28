import type { GuestStayView } from '../../domain/types';
import type { GuideSection } from './search';

type T = (key: string, vars?: Record<string, string | number>) => string;
type Amenity = GuestStayView['amenities'][number];

export const TECH_KEYS = ['heating', 'boiler', 'water', 'electrical'] as const;

export function amenityLabel(a: Amenity, t: T): string {
  const base = t(`guide.status.${a.status}`);
  return a.statusNote && a.status !== 'operational' ? `${base} — ${a.statusNote}` : base;
}

/** Plain paragraphs and "- " list items; no markdown library. */
export function parseTip(md: string): { kind: 'p' | 'li'; text: string }[] {
  return md.split(/\n\s*\n/).flatMap((block): { kind: 'p' | 'li'; text: string }[] => {
    return block.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l) => (l.startsWith('- ') ? { kind: 'li' as const, text: l.slice(2) } : { kind: 'p' as const, text: l }));
  });
}

/** Sections that exist for this stay, in display order; the screen renders richer markup per id. */
export const RULE_KEYS = ['quietHours', 'smoking', 'pets', 'parties', 'garbage'] as const;

export function buildSections(stay: GuestStayView, t: T): GuideSection[] {
  const r = stay.houseRules;
  const rules = RULE_KEYS.flatMap((k) => (r[k] ? [`${t(`guide.rule.${k}`)}: ${r[k]}`] : []));
  const out: GuideSection[] = [];
  const add = (id: string, body: string[]) => body.length && out.push({ id, title: t(`guide.section.${id}`), body });
  add('rules', rules);
  add('wifi', stay.wifi ? [stay.wifi.ssid, stay.wifi.routerLocation ?? ''].filter(Boolean) : []);
  add('technical', TECH_KEYS.flatMap((k) => (stay.technical[k] ? [`${t(`guide.tech.${k}`)}: ${stay.technical[k]}`] : [])));
  add('amenities', stay.amenities.map((a) => `${a.name} ${a.location ?? ''} ${amenityLabel(a, t)}`.trim()));
  add('checkout', stay.houseRules.checkOutInstructions.map((c) => `${c.name} ${c.description}`));
  add('tips', stay.guideTips.map((g) => `${g.title} ${g.bodyMarkdown}`));
  return out;
}
