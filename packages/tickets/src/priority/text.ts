import type { Category } from '../domain/enums.js';
import type { Reason, SourceRef } from '../domain/priority.js';
import { type TimeZone, toLocal } from '../shared/time.js';

/** Small helpers for human-readable, deterministic reasons. Never put guest names in here. */

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Sun 29 Nov 15:00" in the unit's zone. */
export const formatLocal = (at: Date, tz: TimeZone, withTime = true): string => {
  const local = toLocal(at, tz);
  const [, month, day] = local.date.split('-').map(Number);
  const date = `${WEEKDAYS[local.weekday - 1] ?? ''} ${day ?? ''} ${MONTHS[(month ?? 1) - 1] ?? ''}`;
  return withTime ? `${date} ${local.time}` : date;
};

/** "29 Nov" from a local date (YYYY-MM-DD). */
export const formatLocalDate = (date: string): string => {
  const [, month, day] = date.split('-').map(Number);
  return `${day ?? ''} ${MONTHS[(month ?? 1) - 1] ?? ''}`;
};

export const source = (
  file: SourceRef['file'],
  id: string,
  note: string | null = null,
): SourceRef => ({
  file,
  id,
  note,
});

export const reason = (code: string, text: string, sources: readonly SourceRef[] = []): Reason => ({
  code,
  text,
  sources: [...sources],
});

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Why a problem matters to a guest, one sentence (used by the priority reasons). */
export const SEVERITY_SENTENCE: Readonly<Record<Category, string>> = {
  heating_hot_water: 'No heating or hot water',
  water: 'No water',
  power: 'No power',
  access: 'Not getting into the flat',
  cleaning: 'A flat that is not clean',
  equipment: 'Broken equipment',
  internet: 'No wifi',
  safety: 'A safety problem',
  pests: 'Pests in the flat',
  mould_damp: 'Mould or damp',
  noise: 'Noise',
  double_booking: 'A double booking',
  stay_change: 'A booking change',
  compensation: 'A compensation request',
  relocation: 'A move',
  parking: 'A parking problem',
  item_request: 'A missing item',
  other: 'This problem',
};

const SEVERITY_WORD = { minor: 'a small', major: 'a real', severe: 'a severe' } as const;

/** "No heating or hot water is a severe problem for a guest." */
export const severitySentence = (
  category: Category,
  severity: 'minor' | 'major' | 'severe',
  asReported: boolean,
): string =>
  `${SEVERITY_SENTENCE[category]} is ${SEVERITY_WORD[severity]} problem for a guest${
    asReported ? ', as the guest described it' : ''
  }.`;

