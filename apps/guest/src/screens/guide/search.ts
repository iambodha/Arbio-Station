export type GuideSection = { id: string; title: string; body: string[] };

/** Case-insensitive substring match on title and body. Empty query returns everything. */
export function searchGuide(sections: GuideSection[], q: string): GuideSection[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return sections;
  return sections.filter((s) => [s.title, ...s.body].some((x) => x.toLowerCase().includes(needle)));
}
