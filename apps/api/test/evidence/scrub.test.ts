import { describe, expect, it } from 'vitest';
import {
  type DictionaryEntry,
  detectSecretsInText,
  SecretDictionary,
} from '../../src/data/import/scrub.js';
import { placeholderPattern } from '../../src/db/access-secrets.js';

/**
 * Every secret shape S5 found in the data pack (§1.3 "six distinct secret locations"), with
 * invented values in the same sentence shapes. The DB-level test (import.test.ts) checks the
 * real pack values never survive the import.
 */
const S5_SHAPES: readonly {
  readonly where: string;
  readonly text: string;
  readonly value: string;
  readonly kind: string;
  readonly hint?: string;
}[] = [
  {
    where: 'units.json operationalInfo.notes (backup keybox)',
    text: 'Backup keybox in bike room, code 7391 (changed 10/2026?).',
    value: '7391',
    kind: 'keybox_code',
  },
  {
    where: 'knowledge bodyMarkdown (keybox)',
    text: 'Backup key: keybox in the bike room, code 6604.',
    value: '6604',
    kind: 'keybox_code',
  },
  {
    where: 'knowledge bodyMarkdown (monthly building code)',
    text: '**Code November 2026: 5517#**\nThe code changes on the 1st of every month.',
    value: '5517',
    kind: 'door_code',
    hint: 'Kanalblick: building door code',
  },
  {
    where: 'knowledge bodyMarkdown (stale wifi password)',
    text: 'WLAN: **Kanalblick-12**\nPasswort: **Wasser1999**',
    value: 'Wasser1999',
    kind: 'wifi_password',
  },
  {
    where: 'automated check-in message (personal smart-lock PIN)',
    text: 'Your personal code for all doors: 482913\n1. Courtyard gate: Enter your personal code on the keypad.',
    value: '482913',
    kind: 'access_code',
  },
  {
    where: 'automated check-in message (building keypad)',
    text: 'Building door code: 5517#',
    value: '5517',
    kind: 'door_code',
  },
  {
    where: 'automated check-in message (bike-room keybox)',
    text: 'Key box in the bike room (ground floor, right of the elevator), box 1.2, code 6604.',
    value: '6604',
    kind: 'keybox_code',
  },
  {
    where: 'automated check-in message (wifi)',
    text: 'Wifi: Lindenhof-02 / Hof-8842-Garten\nIf you need anything, just reply.',
    value: 'Hof-8842-Garten',
    kind: 'wifi_password',
  },
  {
    where: 'automated check-in message (Trafik KeyPoint pickup code)',
    text: 'Keys: KeyPoint locker in the Trafik (kiosk) at the corner Stadtbahngasse / Felberstraße, pickup code 71234. Open Mon to Sat 6:00 to 19:00, Sunday closed.',
    value: '71234',
    kind: 'locker_code',
  },
  {
    where: 'ops email (December building code)',
    text: 'Guten Tag,\n\nab dem 01.12.2026, 00:00 Uhr gilt für die Haustür Am Kanalbogen 7 der neue Code: 9032#\nDer alte Code ist ab dann ungültig.',
    value: '9032',
    kind: 'door_code',
  },
];

const NOT_SECRETS: readonly string[] = [
  'Address: Lindenhofer Straße 38, 10437 Berlin. Back building, ground floor.',
  'Hi Lisa, your stay at Lindenhof Garden Flat 02 starts on 2026-10-14. Check-in from 15:00.',
  'Neuer Türcode Am Kanalbogen 7 ab 01.12.2026',
  'Angebot für den Austausch der Gastherme (Vaillant ecoTEC, Bj. 2009): 4.380,00 EUR brutto.',
  'Gastherme Vaillant ecoTEC: reset and error codes. Error code F.28 means no ignition.',
  'Fiber outage in postcode 12047, ETA 13:00.',
  'Remote workers love this one, wifi is important. Speed test at check: 480 Mbit (15.11.).',
  'Network and password are in the check-in guide and on the card on the fridge.',
  'Your code and the steps are in your check-in message.',
  'Code changes on the 1st of each month (since 2024).',
];

describe('detectSecretsInText', () => {
  for (const shape of S5_SHAPES) {
    it(`finds the ${shape.kind} in ${shape.where}`, () => {
      const found = detectSecretsInText(shape.text, {
        timeZone: 'Europe/Berlin',
        ...(shape.hint ? { contextHint: shape.hint } : {}),
      });
      expect(found.map((f) => f.value)).toContain(shape.value);
      const hit = found.find((f) => f.value === shape.value);
      expect(hit?.kind).toBe(shape.kind);
      expect(shape.text.slice(hit?.start, hit?.end)).toBe(shape.value);
    });
  }

  it('reads the validity of a rotating building code', () => {
    const email = S5_SHAPES.find((s) => s.where.startsWith('ops email'));
    const [hit] = detectSecretsInText(email?.text ?? '');
    expect(hit?.validFrom?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    const monthly = S5_SHAPES.find((s) => s.where.includes('monthly'));
    const [m] = detectSecretsInText(monthly?.text ?? '');
    expect(m?.validFrom?.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(m?.validUntil?.toISOString()).toBe('2026-11-30T23:00:00.000Z');
  });

  for (const text of NOT_SECRETS) {
    it(`leaves non-secrets alone: "${text.slice(0, 50)}…"`, () => {
      expect(detectSecretsInText(text)).toEqual([]);
    });
  }
});

const entry = (
  value: string,
  id: string,
  extra: Partial<DictionaryEntry> = {},
): DictionaryEntry => ({
  id,
  kind: 'access_code',
  value,
  origin: 'structured',
  reservationId: null,
  unitId: null,
  nodeId: null,
  ...extra,
});

describe('SecretDictionary', () => {
  const A = `sec_${'a'.repeat(32)}`;
  const B = `sec_${'b'.repeat(32)}`;
  const C = `sec_${'c'.repeat(32)}`;

  it('replaces every occurrence on token boundaries and keeps the trailing #', () => {
    const dict = new SecretDictionary();
    dict.add(entry('482913', A));
    dict.add(entry('5517', B, { kind: 'door_code' }));
    const { text, replaced } = dict.replace('I typed 482913, then 482913 again. Door: 5517# ok');
    expect(text).toBe(
      `I typed ⟦secret:access_code:${A}⟧, then ⟦secret:access_code:${A}⟧ again. Door: ⟦secret:door_code:${B}⟧# ok`,
    );
    expect(replaced).toEqual([
      { secretId: A, count: 2 },
      { secretId: B, count: 1 },
    ]);
  });

  it('never touches longer numbers, dates, times, decimals or postal codes', () => {
    const dict = new SecretDictionary();
    dict.add(entry('2047', A));
    dict.add(entry('2026', B));
    const text =
      'Postcode 12047, job 31920471, on 2026-11-20T16:02 and 20.11.2026, price 2047.50 EUR.';
    expect(dict.replace(text).text).toBe(text);
  });

  it('prefers the vault entry of the same reservation, then structured over detected', () => {
    const dict = new SecretDictionary();
    dict.add(entry('111222', A, { reservationId: 'rsv-aaaaaaaaaaaa' }));
    dict.add(entry('111222', B, { reservationId: 'rsv-bbbbbbbbbbbb' }));
    dict.add(entry('111222', C, { origin: 'detected' }));
    expect(dict.replace('code 111222', { reservationIds: ['rsv-bbbbbbbbbbbb'] }).text).toContain(B);
    expect(dict.replace('code 111222').text).toContain(A);
  });

  it('does not match inside existing placeholders', () => {
    const dict = new SecretDictionary();
    dict.add(entry('aaaa', B));
    const text = `x ⟦secret:access_code:${A}⟧ y`;
    expect(dict.replace(text).text).toBe(text);
    expect([...text.matchAll(placeholderPattern())]).toHaveLength(1);
  });
});
