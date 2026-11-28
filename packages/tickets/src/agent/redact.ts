import type { ArbioDataSource } from '../data/source.js';

/**
 * Free text shown to staff in read models (cards, building views) comes partly from outside
 * (extraction titles, proposal reasons, LLM output later). Before it is shown we remove what
 * must never appear there: guest names of the reservations involved, e-mail addresses, phone
 * numbers and anything that looks like an access code (4 to 8 digits, optionally with #).
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+|\b00)\d[\d ()/-]{6,}\d|\b0\d{2,5}[ /-]\d[\d -]{4,}\d/g;
const CODE = /(?<![\w.:-])\d{4,8}#?(?![\w.:-])/g;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const guestNamesOf = (
  data: ArbioDataSource,
  reservationIds: readonly string[],
): string[] => {
  const names = new Set<string>();
  for (const id of reservationIds) {
    const g = data.reservation(id)?.guest;
    if (!g) continue;
    for (const n of [g.fullName, g.firstName, g.lastName])
      if (n.trim().length > 1) names.add(n.trim());
  }
  // Longest first, so "Arjun Mehta" goes before "Arjun".
  return [...names].sort((a, b) => b.length - a.length);
};

export const redactText = (text: string, names: readonly string[] = []): string => {
  let out = text.replace(EMAIL, '[email]').replace(PHONE, '[phone]').replace(CODE, '[code]');
  for (const name of names)
    out = out.replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g'), 'the guest');
  return out;
};
