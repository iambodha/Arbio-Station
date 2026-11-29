import { matchesGuideQuery } from './sections';

export type GuideSection = { id: string; title: string; body: string[] };

/** Normalized substring + synonym match on title and body. Empty query returns everything. */
export function searchGuide(sections: GuideSection[], q: string): GuideSection[] {
  if (!q.trim()) return sections;
  return sections.filter((s) => [s.title, ...s.body].some((x) => matchesGuideQuery(x, q)));
}
