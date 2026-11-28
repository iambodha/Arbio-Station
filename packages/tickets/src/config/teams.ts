import type { TeamId } from '../domain/enums.js';
import type { TimeZone, Weekday } from '../shared/time.js';

/**
 * Opening hours, hand-encoded from the "availability" prose in people.json.
 * We do not parse prose: when people.json changes, change this file (see RULES.md).
 */
export interface TimeWindow {
  readonly days: readonly Weekday[];
  /** HH:MM local time */
  readonly from: string;
  /** HH:MM local time, "24:00" means midnight at the end of the day */
  readonly to: string;
}

export interface TeamAvailabilityRule {
  readonly team: TeamId;
  readonly timeZone: TimeZone;
  /** Normal working hours: the team takes any work. */
  readonly regular: readonly TimeWindow[];
  /** On call: the team takes urgent and high priority work only. */
  readonly onCall: readonly TimeWindow[];
  /** Verbatim text from people.json, kept for traceability. */
  readonly source: string;
}

const EVERY_DAY: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];
const MON_FRI: readonly Weekday[] = [1, 2, 3, 4, 5];
const MON_SAT: readonly Weekday[] = [1, 2, 3, 4, 5, 6];
const WEEKEND: readonly Weekday[] = [6, 7];

export const TEAM_AVAILABILITY: Readonly<Record<TeamId, TeamAvailabilityRule>> = {
  guest_comm_de_at: {
    team: 'guest_comm_de_at',
    timeZone: 'Europe/Berlin',
    regular: [{ days: EVERY_DAY, from: '07:00', to: '23:00' }],
    onCall: [
      { days: EVERY_DAY, from: '00:00', to: '07:00' },
      { days: EVERY_DAY, from: '23:00', to: '24:00' },
    ],
    source:
      'Shifts 07:00 to 23:00 every day. 23:00 to 07:00 only one person on call by phone, messages wait until 07:00.',
  },
  property_management_de: {
    team: 'property_management_de',
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '08:00', to: '18:00' }],
    // people.json only names weekend on-call; HOW_WE_WORK ("Nights and weekends") also puts
    // Property Management on call for emergencies at night. We follow HOW_WE_WORK (RULES.md).
    onCall: [
      { days: MON_FRI, from: '00:00', to: '08:00' },
      { days: MON_FRI, from: '18:00', to: '24:00' },
      { days: WEEKEND, from: '00:00', to: '24:00' },
    ],
    source: 'Mon to Fri 08:00 to 18:00. Weekend: one person on call for emergencies.',
  },
  property_management_at: {
    team: 'property_management_at',
    timeZone: 'Europe/Vienna',
    regular: [{ days: MON_FRI, from: '08:00', to: '18:00' }],
    onCall: [
      { days: MON_FRI, from: '00:00', to: '08:00' },
      { days: MON_FRI, from: '18:00', to: '24:00' },
      { days: WEEKEND, from: '00:00', to: '24:00' },
    ],
    source: 'Mon to Fri 08:00 to 18:00. Weekend: on call.',
  },
  guest_experience: {
    team: 'guest_experience',
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '09:00', to: '18:00' }],
    onCall: [],
    source: 'Mon to Fri 09:00 to 18:00.',
  },
  central_ops: {
    team: 'central_ops',
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_SAT, from: '08:00', to: '20:00' }],
    onCall: [],
    source: 'Mon to Sat 08:00 to 20:00.',
  },
  finops: {
    team: 'finops',
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '09:00', to: '17:00' }],
    onCall: [],
    source: 'Mon to Fri 09:00 to 17:00.',
  },
};

/** Cleaners' working days, hand-encoded from people.json (type "Cleaner"). */
export interface CleanerAvailabilityRule {
  readonly name: string;
  readonly partner: string;
  readonly days: readonly Weekday[];
  readonly source: string;
}

export const CLEANER_AVAILABILITY: readonly CleanerAvailabilityRule[] = [
  {
    name: 'Olena Shevchenko',
    partner: 'CleanCrew Berlin',
    days: [1, 2, 4, 5, 6, 7],
    source: 'Every day except Wed',
  },
  { name: 'Ana Popescu', partner: 'CleanCrew Berlin', days: [1, 4, 5, 6, 7], source: 'Thu to Mon' },
  {
    name: 'Mirela Kovač',
    partner: 'Sauber & Co Wien',
    days: [1, 3, 4, 5, 6, 7],
    source: 'Every day except Tue',
  },
  { name: 'Dario Lukić', partner: 'Sauber & Co Wien', days: [6, 7], source: 'Weekends' },
];

/** Cities: time zone and which local teams cover them. Keyed by the city's country code. */
export interface RegionConfig {
  readonly country: 'DE' | 'AT';
  readonly timeZone: TimeZone;
  readonly propertyManagementTeam: TeamId;
  readonly cleaningPartner: string;
}

export const REGIONS: Readonly<Record<'DE' | 'AT', RegionConfig>> = {
  DE: {
    country: 'DE',
    timeZone: 'Europe/Berlin',
    propertyManagementTeam: 'property_management_de',
    cleaningPartner: 'CleanCrew Berlin',
  },
  AT: {
    country: 'AT',
    timeZone: 'Europe/Vienna',
    propertyManagementTeam: 'property_management_at',
    cleaningPartner: 'Sauber & Co Wien',
  },
};
