import type { Team } from '@arbio-station/voice-contracts';
import { DEFAULT_SNAPSHOT_AT } from './loader.js';
import type { ArbioDataset, PersonRecord, RosterAssignee, ShiftStatus } from './types.js';

interface BerlinLocalClock {
  dayIndex: number; // 0 = Sun, 1 = Mon, ..., 6 = Sat
  weekday: string;
  dayOfMonth: number;
  month: number;
  hour: number;
  minute: number;
  minutesSinceMidnight: number;
}

const WEEKDAY_TO_INDEX: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
};

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  italian: 'it',
  italiano: 'it',
  german: 'de',
  deutsch: 'de',
  english: 'en',
  french: 'fr',
  français: 'fr',
  spanish: 'es',
  español: 'es',
  portuguese: 'pt',
  polish: 'pl',
  turkish: 'tr',
  croatian: 'hr',
  ukrainian: 'uk',
  russian: 'ru',
  romanian: 'ro'
};

export function getBerlinLocalClock(atIso: string = DEFAULT_SNAPSHOT_AT): BerlinLocalClock {
  const date = new Date(atIso);
  const safeDate = Number.isNaN(date.getTime()) ? new Date(DEFAULT_SNAPSHOT_AT) : date;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(safeDate);

  const getPart = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const weekdayRaw = getPart('weekday').slice(0, 3).toLowerCase();
  const dayIndex = WEEKDAY_TO_INDEX[weekdayRaw] ?? 6;
  const dayOfMonth = Number(getPart('day')) || 28;
  const month = Number(getPart('month')) || 11;
  const rawHour = Number(getPart('hour'));
  const hour = Number.isFinite(rawHour) ? (rawHour === 24 ? 0 : rawHour) : 10;
  const minute = Number(getPart('minute')) || 0;

  return {
    dayIndex,
    weekday: weekdayRaw,
    dayOfMonth,
    month,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute
  };
}

export function normalizeCityName(city: string): string {
  const lower = city.trim().toLowerCase();
  if (lower === 'vienna' || lower === 'wien' || lower === 'vie' || lower === 'at') {
    return 'Wien';
  }
  if (lower === 'berlin' || lower === 'ber' || lower === 'de') {
    return 'Berlin';
  }
  return city.trim();
}

export function normalizeLanguageCode(language: string): string {
  const lower = language.trim().toLowerCase();
  return LANGUAGE_ALIASES[lower] ?? lower.slice(0, 2);
}

function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr ?? '0');
  return h * 60 + m;
}

function parseTimeRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const regex = /(\d{1,2}:\d{2})\s*(?:to|-|–)\s*(\d{1,2}:\d{2})/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match[1] && match[2]) {
      ranges.push({
        start: parseTimeToMinutes(match[1]),
        end: parseTimeToMinutes(match[2])
      });
    }
  }
  return ranges;
}

function isInTimeRange(minutes: number, range: { start: number; end: number }): boolean {
  if (range.start < range.end) {
    return minutes >= range.start && minutes < range.end;
  }
  // Overnight shift (e.g. 23:00 to 07:00)
  return minutes >= range.start || minutes < range.end;
}

function expandDayRange(startDay: number, endDay: number): Set<number> {
  const set = new Set<number>();
  let cur = startDay;
  for (let i = 0; i < 7; i += 1) {
    set.add(cur);
    if (cur === endDay) break;
    cur = (cur + 1) % 7;
  }
  return set;
}

function isWeekend(dayIndex: number): boolean {
  return dayIndex === 0 || dayIndex === 6;
}

/**
 * Evaluates a person's shift status (`on-duty` | `on-call` | `off-shift` | `unknown`)
 * from their `people.json` availability description and parent team availability,
 * using Europe/Berlin local time.
 */
export function evaluatePersonShiftStatus(
  person: PersonRecord,
  teamRecord: PersonRecord | undefined,
  clock: BerlinLocalClock
): ShiftStatus {
  const avail = (person.attributes.availability ?? '').trim();
  const availLower = avail.toLowerCase();
  const teamAvail = (teamRecord?.attributes.availability ?? '').trim();
  const teamAvailLower = teamAvail.toLowerCase();

  if (!avail && !teamAvail) return 'unknown';

  const weekend = isWeekend(clock.dayIndex);

  // 1. Night phone / overnight on-call (e.g. "Night phone 23:00 to 07:00, Fri to Sun")
  const personRanges = parseTimeRanges(avail);
  const overnightRange = personRanges.find((r) => r.start > r.end);
  if (overnightRange) {
    const dayRangeMatch = availLower.match(/\b(mon|tue|wed|thu|fri|sat|sun)\s+to\s+(mon|tue|wed|thu|fri|sat|sun)\b/);
    let allowedStartDays = new Set<number>([0, 1, 2, 3, 4, 5, 6]);
    if (dayRangeMatch?.[1] && dayRangeMatch[2]) {
      const s = WEEKDAY_TO_INDEX[dayRangeMatch[1]];
      const e = WEEKDAY_TO_INDEX[dayRangeMatch[2]];
      if (s !== undefined && e !== undefined) {
        allowedStartDays = expandDayRange(s, e);
      }
    }
    const prevDay = (clock.dayIndex + 6) % 7;
    const activeTonight = clock.minutesSinceMidnight >= overnightRange.start && allowedStartDays.has(clock.dayIndex);
    const activeFromLastNight = clock.minutesSinceMidnight < overnightRange.end && allowedStartDays.has(prevDay);
    if (activeTonight || activeFromLastNight) {
      return /\b(on\s*call|night\s*phone)\b/i.test(`${avail} ${person.description}`) ? 'on-call' : 'on-duty';
    }
    return 'off-shift';
  }

  // 2. Explicit weekend exclusions ("not reachable on weekends" or delegating "On call this weekend: Sophie")
  if (weekend) {
    if (/not\s+reachable\s+on\s+weekends?/i.test(availLower)) {
      return 'off-shift';
    }
    const delegatedWeekendMatch = availLower.match(/on\s*call\s+this\s+weekend\s*:\s*([a-zäöüß]+)/i);
    if (delegatedWeekendMatch?.[1] && !person.name.toLowerCase().includes(delegatedWeekendMatch[1])) {
      return 'off-shift';
    }
  }

  // 3. Explicit Saturday-specific hours (e.g. "Sat 09:00 to 17:00 this week" or "Mon to Fri 07:30 to 16:30, Sat 08:00 to 12:00")
  if (clock.dayIndex === 6) {
    const satRangeMatch = availLower.match(/\bsat(?:\s+and\s+sun)?[^.,;]*?(\d{1,2}:\d{2})\s*(?:to|-|–)\s*(\d{1,2}:\d{2})/i);
    if (satRangeMatch?.[1] && satRangeMatch[2]) {
      const range = { start: parseTimeToMinutes(satRangeMatch[1]), end: parseTimeToMinutes(satRangeMatch[2]) };
      return isInTimeRange(clock.minutesSinceMidnight, range) ? 'on-duty' : 'off-shift';
    }
  }
  if (clock.dayIndex === 0) {
    const sunRangeMatch = availLower.match(/\b(?:sat\s+and\s+)?sun[^.,;]*?(\d{1,2}:\d{2})\s*(?:to|-|–)\s*(\d{1,2}:\d{2})/i);
    if (sunRangeMatch?.[1] && sunRangeMatch[2]) {
      const range = { start: parseTimeToMinutes(sunRangeMatch[1]), end: parseTimeToMinutes(sunRangeMatch[2]) };
      return isInTimeRange(clock.minutesSinceMidnight, range) ? 'on-duty' : 'off-shift';
    }
  }

  // 4. Weekend on-call / weekend emergency service
  if (weekend) {
    if (
      /\bon\s*call\b[^.]*(?:\bsat\b|\bsun\b|\bweekend\b)/i.test(availLower) ||
      /\bweekend\s+emergency\s+service\b/i.test(availLower)
    ) {
      return 'on-call';
    }
    if (/\bweekends?\b/i.test(availLower) && !/\bnot\b/i.test(availLower)) {
      const teamRanges = parseTimeRanges(teamAvail);
      const firstRange = teamRanges[0];
      if (!firstRange || isInTimeRange(clock.minutesSinceMidnight, firstRange)) {
        return 'on-duty';
      }
      return 'off-shift';
    }
  }

  // 5. "Every day except <Day>" (e.g. cleaners)
  const exceptMatch = availLower.match(/every\s+day\s+except\s+(mon|tue|wed|thu|fri|sat|sun)/i);
  if (exceptMatch?.[1]) {
    const excluded = WEEKDAY_TO_INDEX[exceptMatch[1]];
    if (clock.dayIndex === excluded) return 'off-shift';
    const teamRanges = parseTimeRanges(teamAvail);
    const firstRange = teamRanges[0];
    if (!firstRange || isInTimeRange(clock.minutesSinceMidnight, firstRange)) {
      return 'on-duty';
    }
    return 'off-shift';
  }

  // 6. Explicit day range without weekend-specific exception (e.g. "Thu to Mon", "Mon to Fri", "Weekdays")
  if (/\bweekdays?\b/i.test(availLower) || /\bmon\s+to\s+fri\b/i.test(availLower)) {
    if (weekend) return 'off-shift';
    const ranges = personRanges.length > 0 ? personRanges : parseTimeRanges(teamAvail);
    const firstRange = ranges[0];
    if (!firstRange || isInTimeRange(clock.minutesSinceMidnight, firstRange)) {
      return 'on-duty';
    }
    return 'off-shift';
  }

  const genericDayRange = availLower.match(/\b(mon|tue|wed|thu|fri|sat|sun)\s+to\s+(mon|tue|wed|thu|fri|sat|sun)\b/);
  if (genericDayRange?.[1] && genericDayRange[2]) {
    const s = WEEKDAY_TO_INDEX[genericDayRange[1]];
    const e = WEEKDAY_TO_INDEX[genericDayRange[2]];
    if (s !== undefined && e !== undefined) {
      const days = expandDayRange(s, e);
      if (!days.has(clock.dayIndex)) return 'off-shift';
      const ranges = personRanges.length > 0 ? personRanges : parseTimeRanges(teamAvail);
      const firstRange = ranges[0];
      if (!firstRange || isInTimeRange(clock.minutesSinceMidnight, firstRange)) {
        return 'on-duty';
      }
      return 'off-shift';
    }
  }

  // 7. Shift with explicit time range and no day restriction (e.g. "Late shift 15:00 to 23:00")
  if (personRanges.length > 0) {
    // If availability explicitly mentions Sat/Sun only (like "Sat and Sun early shift 07:00 to 15:00")
    if (/\bsat\b/.test(availLower) && /\bsun\b/.test(availLower) && !weekend) {
      return 'off-shift';
    }
    if (/\bsat\b/.test(availLower) && !/\bsun\b/.test(availLower) && clock.dayIndex === 0) {
      return 'off-shift';
    }
    const matchesAnyRange = personRanges.some((r) => isInTimeRange(clock.minutesSinceMidnight, r));
    if (matchesAnyRange) {
      return /\bon\s*call\b/i.test(availLower) ? 'on-call' : 'on-duty';
    }
    return 'off-shift';
  }

  // 8. On-call on weekend, regular hours on weekdays (e.g. Sophie Wendt on a weekday)
  if (!weekend && /\bon\s*call\b/i.test(availLower) && teamAvailLower.includes('mon to fri')) {
    const teamRanges = parseTimeRanges(teamAvail);
    const firstRange = teamRanges[0];
    if (!firstRange || isInTimeRange(clock.minutesSinceMidnight, firstRange)) {
      return 'on-duty';
    }
    return 'off-shift';
  }

  // 9. Fallback to team availability
  if (teamAvail) {
    if (weekend && /mon\s+to\s+fri/i.test(teamAvailLower) && !/weekend|sat|sun|every day/i.test(teamAvailLower)) {
      return 'off-shift';
    }
    const teamRanges = parseTimeRanges(teamAvail);
    const firstRange = teamRanges[0];
    if (firstRange) {
      return isInTimeRange(clock.minutesSinceMidnight, firstRange) ? 'on-duty' : 'off-shift';
    }
  }

  return 'unknown';
}

const SHIFT_PRIORITY: Readonly<Record<ShiftStatus, number>> = {
  'on-duty': 0,
  'on-call': 1,
  'off-shift': 2,
  unknown: 3
};

function mapTeamRecordToContractTeam(teamRecord: PersonRecord | undefined, person: PersonRecord): Team {
  const teamName = (teamRecord?.name ?? '').toLowerCase();
  if (teamName.includes('guest_comm')) return 'guest-support';
  if (teamName.includes('property_management')) {
    return /field\s*ops/i.test(person.description) ? 'local-ops' : 'property-management';
  }
  if (teamName.includes('guest_experience')) return 'guest-experience';
  if (teamName.includes('central_ops')) return 'central-ops';
  if (teamName.includes('finops')) return 'finops';
  if (teamName.includes('clean') || teamName.includes('sauber')) return 'cleaning';
  if (person.type === 'Technician') return 'maintenance';
  return 'guest-support';
}

function buildContactNote(person: PersonRecord, shiftStatus: ShiftStatus, teamRecord?: PersonRecord): string {
  const parts: string[] = [];
  if (person.attributes.availability) {
    parts.push(person.attributes.availability);
  } else if (teamRecord?.attributes.availability) {
    parts.push(teamRecord.attributes.availability);
  }
  const phone = person.contacts.find((c) => c.type === 'phone')?.value;
  const email = person.contacts.find((c) => c.type === 'email')?.value;
  if (phone) parts.push(`Phone: ${phone}`);
  if (email) parts.push(`Email: ${email}`);
  if (shiftStatus === 'off-shift') {
    parts.push('(currently off-shift)');
  }
  return parts.join(' · ') || 'See internal roster';
}

function toRosterAssignee(
  person: PersonRecord,
  team: Team,
  teamRecord: PersonRecord | undefined,
  clock: BerlinLocalClock
): RosterAssignee {
  const shiftStatus = evaluatePersonShiftStatus(person, teamRecord, clock);
  const email = person.contacts.find((c) => c.type === 'email')?.value;
  const phone = person.contacts.find((c) => c.type === 'phone')?.value;

  return {
    personId: person._id,
    name: person.name,
    team,
    role: person.description || person.type,
    city: person.attributes.city,
    shiftStatus,
    contactNote: buildContactNote(person, shiftStatus, teamRecord),
    languages: Array.isArray(person.attributes.languages) ? [...person.attributes.languages] : [],
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {})
  };
}

function findTeamRecord(dataset: ArbioDataset, predicate: (p: PersonRecord) => boolean): PersonRecord | undefined {
  return dataset.people.find((p) => p.type === 'Team' && p.status === 'active' && predicate(p));
}

function getMembersOfTeam(dataset: ArbioDataset, teamId: string): PersonRecord[] {
  return dataset.people.filter(
    (p) => p.status === 'active' && p.parent === teamId && (p.type === 'Employee' || p.type === 'Cleaner')
  );
}

/**
 * Resolves the shift-aware assignee for a contract `Team` and `city` at a given Europe/Berlin timestamp.
 */
export function resolveOnCallAssignee(
  dataset: ArbioDataset,
  team: Team,
  city: string,
  atIso?: string
): RosterAssignee {
  const clock = getBerlinLocalClock(atIso ?? dataset.meta.snapshotAt);
  const normalizedCity = normalizeCityName(city);
  const cityLower = normalizedCity.toLowerCase();

  let teamRecord: PersonRecord | undefined;
  let candidates: PersonRecord[] = [];

  if (team === 'guest-support') {
    teamRecord = findTeamRecord(dataset, (t) => t.name === 'guest_comm_de_at');
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
  } else if (
    team === 'property-management' ||
    team === 'local-ops' ||
    team === 'owner-relations' ||
    team === 'building-management'
  ) {
    teamRecord = findTeamRecord(
      dataset,
      (t) =>
        t.name.startsWith('property_management') &&
        normalizeCityName(t.attributes.city ?? '').toLowerCase() === cityLower
    );
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
  } else if (team === 'central-ops') {
    teamRecord = findTeamRecord(dataset, (t) => t.name === 'central_ops');
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
  } else if (team === 'finops' || team === 'finance') {
    teamRecord = findTeamRecord(dataset, (t) => t.name === 'finops');
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
  } else if (team === 'guest-experience') {
    teamRecord = findTeamRecord(dataset, (t) => t.name === 'guest_experience');
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
  } else if (team === 'cleaning') {
    teamRecord = findTeamRecord(
      dataset,
      (t) =>
        /clean|sauber/i.test(`${t.name} ${t.description}`) &&
        normalizeCityName(t.attributes.city ?? '').toLowerCase() === cityLower
    );
    candidates = teamRecord ? getMembersOfTeam(dataset, teamRecord._id) : [];
    if (candidates.length === 0 && teamRecord) {
      candidates = [teamRecord];
    }
  } else if (team === 'maintenance' || team === 'vendor') {
    candidates = dataset.people.filter(
      (p) =>
        p.status === 'active' &&
        p.type === 'Technician' &&
        normalizeCityName(p.attributes.city ?? '').toLowerCase() === cityLower
    );
  }

  if (candidates.length === 0) {
    return {
      name: teamRecord?.name ?? `${team} (${normalizedCity})`,
      team,
      role: teamRecord?.description ?? team,
      city: normalizedCity,
      shiftStatus: 'unknown',
      contactNote: teamRecord?.attributes.availability ?? 'No active assignee found in roster',
      languages: []
    };
  }

  const scored = candidates.map((person) => {
    const assignee = toRosterAssignee(person, team, teamRecord, clock);
    // Role tie-breaker when multiple candidates share the same shift status
    let rolePreference = 1;
    if (team === 'local-ops' && /field\s*ops/i.test(person.description)) {
      rolePreference = 0;
    } else if (
      (team === 'property-management' || team === 'owner-relations') &&
      /property\s*manager/i.test(person.description)
    ) {
      rolePreference = 0;
    } else if (team === 'guest-support' && isWeekend(clock.dayIndex) && /sat|sun/i.test(person.attributes.availability ?? '')) {
      rolePreference = 0;
    }
    return { assignee, priority: SHIFT_PRIORITY[assignee.shiftStatus], rolePreference };
  });

  scored.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.rolePreference - b.rolePreference;
  });

  return scored[0]!.assignee;
}

/**
 * Finds all active internal employees who speak the requested language, ordered by shift availability.
 */
export function findLanguageSpeakers(
  dataset: ArbioDataset,
  language: string,
  atIso?: string
): RosterAssignee[] {
  const targetLang = normalizeLanguageCode(language);
  const clock = getBerlinLocalClock(atIso ?? dataset.meta.snapshotAt);
  const teamsById = new Map<string, PersonRecord>(
    dataset.people.filter((p) => p.type === 'Team').map((t) => [t._id, t])
  );

  const employees = dataset.people.filter(
    (p) =>
      p.status === 'active' &&
      p.type === 'Employee' &&
      Array.isArray(p.attributes.languages) &&
      p.attributes.languages.some((l) => normalizeLanguageCode(l) === targetLang)
  );

  const assignees = employees.map((emp) => {
    const teamRecord = emp.parent ? teamsById.get(emp.parent) : undefined;
    const contractTeam = mapTeamRecordToContractTeam(teamRecord, emp);
    return toRosterAssignee(emp, contractTeam, teamRecord, clock);
  });

  assignees.sort((a, b) => SHIFT_PRIORITY[a.shiftStatus] - SHIFT_PRIORITY[b.shiftStatus]);
  return assignees;
}

/**
 * Finds the best available active internal employee who speaks the requested language (e.g. `'it'` -> Nadia Rossi).
 */
export function findLanguageSpeaker(
  dataset: ArbioDataset,
  language: string,
  atIso?: string
): RosterAssignee | null {
  return findLanguageSpeakers(dataset, language, atIso)[0] ?? null;
}
