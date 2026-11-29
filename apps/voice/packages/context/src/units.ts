/**
 * Canonical unit resolution and strictly public neighborhood metadata for voice context lookups
 * and companion web search. Maps Station unit resource IDs (`unt-...`), E2E slugs (`unit-vie-hof-12`),
 * and human-readable slugs (`hofgarten-top-12`, `kastanienhof-3b`) to their indexed house-guide unit ID.
 * Unknown unit IDs pass through unchanged and NEVER fall back to another apartment's unit ID.
 */

export interface UnitPublicProfile {
  readonly canonicalUnitId: string;
  readonly unitName: string;
  readonly propertyName: string;
  readonly neighborhood: string;
  readonly zipCode: string;
  readonly city: string;
  readonly countryCode: 'DE' | 'AT';
  readonly tavilyCountry: 'germany' | 'austria';
  readonly checkInTime: string;
  readonly checkOutTime: string;
}

const UNIT_PROFILES: Readonly<Record<string, UnitPublicProfile>> = {
  'kastanienhof-3b': {
    canonicalUnitId: 'kastanienhof-3b',
    unitName: 'Kastanienhof Apartment 3B',
    propertyName: 'Kastanienhof Apartments',
    neighborhood: 'Prenzlauer Berg',
    zipCode: '10435',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'demo-unit-01': {
    canonicalUnitId: 'demo-unit-01',
    unitName: 'Demo Unit 01',
    propertyName: 'Arbio Demo Apartments',
    neighborhood: 'Mitte',
    zipCode: '10115',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-04d1cfc2733a': {
    canonicalUnitId: 'unt-04d1cfc2733a',
    unitName: 'Lindenhof Studio 11',
    propertyName: 'Lindenhof',
    neighborhood: 'Prenzlauer Berg',
    zipCode: '10437',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-6afae923ccc8': {
    canonicalUnitId: 'unt-6afae923ccc8',
    unitName: 'Lindenhof Balcony 21',
    propertyName: 'Lindenhof',
    neighborhood: 'Prenzlauer Berg',
    zipCode: '10437',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-f781c5368a2e': {
    canonicalUnitId: 'unt-f781c5368a2e',
    unitName: 'Lindenhof Garden Flat 02',
    propertyName: 'Lindenhof',
    neighborhood: 'Prenzlauer Berg',
    zipCode: '10437',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-a80ad179fd0b': {
    canonicalUnitId: 'unt-a80ad179fd0b',
    unitName: 'Lindenhof Loft 31',
    propertyName: 'Lindenhof',
    neighborhood: 'Prenzlauer Berg',
    zipCode: '10437',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-01c572fed84c': {
    canonicalUnitId: 'unt-01c572fed84c',
    unitName: 'Kanalblick Loft 4.1',
    propertyName: 'Kanalblick',
    neighborhood: 'Neukölln',
    zipCode: '12047',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-467bd4d4d64f': {
    canonicalUnitId: 'unt-467bd4d4d64f',
    unitName: 'Kanalblick Work and Stay 1.2',
    propertyName: 'Kanalblick',
    neighborhood: 'Neukölln',
    zipCode: '12047',
    city: 'Berlin',
    countryCode: 'DE',
    tavilyCountry: 'germany',
    checkInTime: '15:00',
    checkOutTime: '11:00',
  },
  'unt-a3bd2dc97b50': {
    canonicalUnitId: 'unt-a3bd2dc97b50',
    unitName: 'Hofgarten Classic 3',
    propertyName: 'Hofgarten Residenz',
    neighborhood: 'Margareten',
    zipCode: '1050',
    city: 'Wien',
    countryCode: 'AT',
    tavilyCountry: 'austria',
    checkInTime: '15:00',
    checkOutTime: '10:00',
  },
  'unt-7c8c5824772c': {
    canonicalUnitId: 'unt-7c8c5824772c',
    unitName: 'Hofgarten Family 7',
    propertyName: 'Hofgarten Residenz',
    neighborhood: 'Margareten',
    zipCode: '1050',
    city: 'Wien',
    countryCode: 'AT',
    tavilyCountry: 'austria',
    checkInTime: '15:00',
    checkOutTime: '10:00',
  },
  'unt-f7264edf7620': {
    canonicalUnitId: 'unt-f7264edf7620',
    unitName: 'Hofgarten Penthouse Top 12',
    propertyName: 'Hofgarten Residenz',
    neighborhood: 'Margareten',
    zipCode: '1050',
    city: 'Wien',
    countryCode: 'AT',
    tavilyCountry: 'austria',
    checkInTime: '15:00',
    checkOutTime: '10:00',
  },
  'unt-cab3955b7c25': {
    canonicalUnitId: 'unt-cab3955b7c25',
    unitName: 'Stadtbahn Studio Top 14',
    propertyName: 'Stadtbahnbogen',
    neighborhood: 'Westbahnhof',
    zipCode: '1150',
    city: 'Wien',
    countryCode: 'AT',
    tavilyCountry: 'austria',
    checkInTime: '15:00',
    checkOutTime: '10:00',
  },
};

const ALIAS_TO_CANONICAL: Readonly<Record<string, string>> = {
  // Kastanienhof 3B (Berlin)
  'kastanienhof-3b': 'kastanienhof-3b',
  'unit-ber-kas-3b': 'kastanienhof-3b',
  'unt-kastanienhof-3b': 'kastanienhof-3b',
  'kastanienhof-apartment-3b': 'kastanienhof-3b',
  // Demo unit
  'demo-unit-01': 'demo-unit-01',
  'unit-demo-01': 'demo-unit-01',
  // Lindenhof Studio 11 (Berlin)
  'unt-04d1cfc2733a': 'unt-04d1cfc2733a',
  'lindenhof-studio-11': 'unt-04d1cfc2733a',
  'lindenhof-11': 'unt-04d1cfc2733a',
  'unit-ber-lin-11': 'unt-04d1cfc2733a',
  // Lindenhof Balcony 21 (Berlin)
  'unt-6afae923ccc8': 'unt-6afae923ccc8',
  'lindenhof-balcony-21': 'unt-6afae923ccc8',
  'lindenhof-21': 'unt-6afae923ccc8',
  'unit-ber-lin-21': 'unt-6afae923ccc8',
  // Lindenhof Garden Flat 02 (Berlin)
  'unt-f781c5368a2e': 'unt-f781c5368a2e',
  'lindenhof-garden-02': 'unt-f781c5368a2e',
  'lindenhof-garden-flat-02': 'unt-f781c5368a2e',
  'lindenhof-02': 'unt-f781c5368a2e',
  'unit-ber-lin-02': 'unt-f781c5368a2e',
  'unit-ber-lin-2': 'unt-f781c5368a2e',
  // Lindenhof Loft 31 (Berlin)
  'unt-a80ad179fd0b': 'unt-a80ad179fd0b',
  'lindenhof-loft-31': 'unt-a80ad179fd0b',
  'lindenhof-31': 'unt-a80ad179fd0b',
  'unit-ber-lin-31': 'unt-a80ad179fd0b',
  // Kanalblick Loft 4.1 (Berlin)
  'unt-01c572fed84c': 'unt-01c572fed84c',
  'kanalblick-loft': 'unt-01c572fed84c',
  'kanalblick-loft-41': 'unt-01c572fed84c',
  'kanalblick-41': 'unt-01c572fed84c',
  'kanalblick-4-1': 'unt-01c572fed84c',
  'kanalblick-4.1': 'unt-01c572fed84c',
  'unit-ber-kan-41': 'unt-01c572fed84c',
  // Kanalblick Work and Stay 1.2 (Berlin)
  'unt-467bd4d4d64f': 'unt-467bd4d4d64f',
  'kanalblick-work-and-stay': 'unt-467bd4d4d64f',
  'kanalblick-12': 'unt-467bd4d4d64f',
  'kanalblick-1-2': 'unt-467bd4d4d64f',
  'kanalblick-1.2': 'unt-467bd4d4d64f',
  'unit-ber-kan-12': 'unt-467bd4d4d64f',
  // Hofgarten Classic 3 (Vienna)
  'unt-a3bd2dc97b50': 'unt-a3bd2dc97b50',
  'hofgarten-classic-3': 'unt-a3bd2dc97b50',
  'hofgarten-top-3': 'unt-a3bd2dc97b50',
  'hofgarten-top-03': 'unt-a3bd2dc97b50',
  'hofgarten-3': 'unt-a3bd2dc97b50',
  'unit-vie-hof-3': 'unt-a3bd2dc97b50',
  'unit-vie-hof-03': 'unt-a3bd2dc97b50',
  // Hofgarten Family 7 (Vienna)
  'unt-7c8c5824772c': 'unt-7c8c5824772c',
  'hofgarten-family-7': 'unt-7c8c5824772c',
  'hofgarten-top-7': 'unt-7c8c5824772c',
  'hofgarten-top-07': 'unt-7c8c5824772c',
  'hofgarten-7': 'unt-7c8c5824772c',
  'unit-vie-hof-7': 'unt-7c8c5824772c',
  'unit-vie-hof-07': 'unt-7c8c5824772c',
  // Hofgarten Penthouse Top 12 (Vienna)
  'unt-f7264edf7620': 'unt-f7264edf7620',
  'hofgarten-penthouse': 'unt-f7264edf7620',
  'hofgarten-penthouse-12': 'unt-f7264edf7620',
  'hofgarten-top-12': 'unt-f7264edf7620',
  'hofgarten-12': 'unt-f7264edf7620',
  'hofgarten-ph': 'unt-f7264edf7620',
  'unit-vie-hof-12': 'unt-f7264edf7620',
  // Stadtbahn Studio Top 14 (Vienna)
  'unt-cab3955b7c25': 'unt-cab3955b7c25',
  'stadtbahn-studio': 'unt-cab3955b7c25',
  'stadtbahn-studio-14': 'unt-cab3955b7c25',
  'stadtbahn-top-14': 'unt-cab3955b7c25',
  'stadtbahn-14': 'unt-cab3955b7c25',
  'unit-vie-sta-14': 'unt-cab3955b7c25',
};

export function resolveCanonicalUnitId(unitId: string): string {
  const trimmed = unitId.trim();
  const normalized = trimmed.toLowerCase();
  return ALIAS_TO_CANONICAL[normalized] ?? trimmed;
}

export function getUnitPublicProfile(unitId: string): UnitPublicProfile | undefined {
  const canonical = resolveCanonicalUnitId(unitId);
  return UNIT_PROFILES[canonical];
}

export function resolveUnitIdFromGuestStay(stay: Record<string, unknown> | null | undefined): string | undefined {
  if (!stay || typeof stay !== 'object') return undefined;
  if (typeof stay['unitId'] === 'string' && stay['unitId'].trim()) {
    return stay['unitId'].trim();
  }
  const unitObj = typeof stay['unit'] === 'object' && stay['unit'] !== null ? (stay['unit'] as Record<string, unknown>) : null;
  const propObj = typeof stay['property'] === 'object' && stay['property'] !== null ? (stay['property'] as Record<string, unknown>) : null;
  const unitName = typeof unitObj?.['name'] === 'string' ? unitObj['name'].trim() : '';
  const floorInfo = typeof unitObj?.['floorInfo'] === 'string' ? unitObj['floorInfo'].trim() : '';
  const propName = typeof propObj?.['name'] === 'string' ? propObj['name'].trim() : '';
  const combined = `${propName} ${unitName} ${floorInfo}`.toLowerCase();
  if (!combined.trim()) return undefined;
  if (combined.includes('hofgarten')) {
    if (/\b(?:top\s*12|penthouse)\b/.test(combined)) return 'unt-f7264edf7620';
    if (/\b(?:top\s*0?7|family\s*7)\b/.test(combined)) return 'unt-7c8c5824772c';
    if (/\b(?:top\s*0?3|classic\s*3)\b/.test(combined)) return 'unt-a3bd2dc97b50';
  }
  if (combined.includes('stadtbahn')) return 'unt-cab3955b7c25';
  if (combined.includes('lindenhof')) {
    if (/\b(?:loft\s*31|31)\b/.test(combined)) return 'unt-a80ad179fd0b';
    if (/\b(?:balcony\s*21|21)\b/.test(combined)) return 'unt-6afae923ccc8';
    if (/\b(?:studio\s*11|11)\b/.test(combined)) return 'unt-04d1cfc2733a';
    if (/\b(?:garden|02)\b/.test(combined)) return 'unt-f781c5368a2e';
  }
  if (combined.includes('kanalblick')) {
    if (/\b(?:loft|4\.1)\b/.test(combined)) return 'unt-01c572fed84c';
    if (/\b(?:work|1\.2)\b/.test(combined)) return 'unt-467bd4d4d64f';
  }
  if (combined.includes('kastanienhof') && /\b3b\b/.test(combined)) return 'kastanienhof-3b';
  const slug = unitName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? ALIAS_TO_CANONICAL[slug] : undefined;
}
