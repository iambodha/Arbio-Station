/**
 * Free text → a safe to_tsquery() argument: the query's words OR-ed (recall over precision; the
 * ranker orders by ts_rank_cd), stop words dropped, every token reduced to letters, digits, '.'
 * and '-' so no tsquery operator can be injected. Tokens like "F.28" and "KB12-5G" survive.
 */

const STOP_WORDS = new Set(
  `a an and are as at be but by can do does for from has have how i in is it its me my no not of on or our
  so that the their them there this to us was we were what when where which who why will with you your
  aber auch bei das der den des die ein eine einen er es für haben hat ich im in ist mit nicht noch
  oder sie sind und von was wie wir zu zum zur il la le les un une et est pas`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Small EN↔DE operations glossary (S5 §6.1: the pack mixes English and German). A query term
 * also searches its translations, so "heating" finds "Heizung" in a German building notice.
 * Deterministic and offline; semantic/vector recall (D-009) can replace it later.
 */
const GLOSSARY: readonly (readonly string[])[] = [
  ['heating', 'heizung', 'heat'],
  ['cold', 'kalt'],
  ['shower', 'dusche'],
  ['boiler', 'therme', 'gastherme', 'kessel'],
  ['hot water', 'warmwasser'],
  ['radiator', 'heizkörper'],
  ['pump', 'pumpe', 'umwälzpumpe'],
  ['maintenance', 'wartung', 'wartungsarbeiten'],
  ['lock', 'schloss'],
  ['key', 'schlüssel'],
  ['door', 'tür', 'haustür'],
  ['noise', 'lärm', 'lärmbeschwerde'],
  ['complaint', 'beschwerde'],
  ['mould', 'mold', 'schimmel'],
  ['wifi', 'wlan', 'internet'],
  ['router', 'fritz!box'],
  ['washing machine', 'waschmaschine'],
  ['smoke detector', 'rauchmelder'],
  ['bed bugs', 'bettwanzen'],
  ['pets', 'haustiere', 'dog', 'hund'],
  ['parking', 'garage', 'parkplatz'],
  ['luggage', 'gepäck'],
  ['cleaning', 'reinigung'],
  ['front building', 'vorderhaus'],
  ['back building', 'hinterhaus'],
  ['quote', 'angebot'],
];

const expansionOf = (term: string, text: string): string[] => {
  const out: string[] = [];
  for (const group of GLOSSARY) {
    const hit = group.some((g) =>
      g.includes(' ')
        ? text.includes(g)
        : g === term ||
          (g.length >= 5 && term.length >= 5 && (term.startsWith(g) || g.startsWith(term))),
    );
    if (!hit) continue;
    for (const g of group) for (const part of g.split(' ')) if (!out.includes(part)) out.push(part);
  }
  return out;
};

export const queryTerms = (text: string): string[] => {
  const terms: string[] = [];
  for (const raw of text.toLowerCase().matchAll(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu)) {
    const t = raw[0].replace(/[.-]+$/u, '');
    if (t.length < 2 || STOP_WORDS.has(t) || terms.includes(t)) continue;
    terms.push(t);
    if (terms.length >= 16) break;
  }
  return terms;
};

/** `term1 | term2 | …` (with glossary translations) or null when nothing searchable is left. */
export const tsQueryText = (text: string, ignore: readonly string[] = []): string | null => {
  const lower = text.toLowerCase();
  const terms: string[] = [];
  for (const t of queryTerms(text).filter(
    (x) => !ignore.some((w) => w.length >= 3 && (x === w || x.startsWith(w))),
  )) {
    for (const x of [t, ...expansionOf(t, lower)]) {
      const clean = x.replace(/[^\p{L}\p{N}.-]/gu, '');
      if (clean.length >= 2 && !STOP_WORDS.has(clean) && !terms.includes(clean)) terms.push(clean);
    }
  }
  return terms.length > 0 ? terms.slice(0, 40).join(' | ') : null;
};

/**
 * Terms of a tsQueryText() string (or of free text) that approximately (by stem prefix) occur in
 * a text; for relevance reasons.
 */
export const matchedTerms = (query: string, text: string): string[] => {
  const haystack = text.toLowerCase();
  const terms = query.includes(' | ') ? query.split(' | ') : queryTerms(query);
  return terms.filter((t) => haystack.includes(t.length > 5 ? t.slice(0, t.length - 2) : t));
};
