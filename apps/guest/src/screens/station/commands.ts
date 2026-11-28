import type { Locale } from '../../domain/types';

const LANGS: [Locale, RegExp][] = [
  ['it', /\b(italian|italiano|italienisch|italien|italienne)\b/],
  ['de', /\b(german|deutsch|allemand|tedesco)\b/],
  ['fr', /(\bfrench\b|\bfran[cç]ais\b|franz[öo]sisch|\bfrancese\b)/],
  ['en', /\b(english|englisch|anglais|inglese)\b/],
];
// A language name alone is not a command ("the French window is stuck"); it needs a switch cue.
const CUE = /\b(switch|change|speak|talk|answer|reply|auf|sprich|wechsel\w*|bitte|passe[rz]?|parle[rz]?|parla|passa|please|per favore)\b/;

/** "Station, switch to Italian" → 'it'. Anything that is not a language-switch command → null. */
export function parseLocaleCommand(text: string): Locale | null {
  const s = text.toLowerCase();
  if (!CUE.test(s)) return null;
  return LANGS.find(([, re]) => re.test(s))?.[0] ?? null;
}
