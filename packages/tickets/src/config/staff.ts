import type { StaffRole, TeamId } from '../domain/enums.js';
import type { TimeZone, Weekday } from '../shared/time.js';
import type { TimeWindow } from './teams.js';

/**
 * People and their working hours, hand-encoded from people.json (type "Employee").
 * Used for nextActor and shift-end handover prompts. staffId is the login identity slug.
 * Where people.json is vague, the assumption is written next to the entry (see RULES.md).
 */
export interface StaffMember {
  readonly staffId: string;
  readonly name: string;
  readonly team: TeamId;
  readonly roles: readonly StaffRole[];
  readonly timeZone: TimeZone;
  /** Working hours: the person takes any work. */
  readonly regular: readonly TimeWindow[];
  /** On call: urgent and high only. */
  readonly onCall: readonly TimeWindow[];
  /** Verbatim availability text from people.json (or "demo account"). */
  readonly source: string;
  readonly assumption: string | null;
}

const EVERY_DAY: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];
const MON_FRI: readonly Weekday[] = [1, 2, 3, 4, 5];
const WEEKEND: readonly Weekday[] = [6, 7];

export const STAFF_DIRECTORY: readonly StaffMember[] = [
  {
    staffId: 'lena.hartmann',
    name: 'Lena Hartmann',
    team: 'guest_comm_de_at',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [{ days: WEEKEND, from: '07:00', to: '15:00' }],
    onCall: [],
    source: 'Sat and Sun early shift 07:00 to 15:00 this week',
    assumption: 'Weekday shifts not listed: none encoded.',
  },
  {
    staffId: 'tomas.ribeiro',
    name: 'Tomás Ribeiro',
    team: 'guest_comm_de_at',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [{ days: EVERY_DAY, from: '15:00', to: '23:00' }],
    onCall: [],
    source: 'Late shift 15:00 to 23:00',
    assumption: 'Days not listed: every day.',
  },
  {
    staffId: 'aylin.demir',
    name: 'Aylin Demir',
    team: 'guest_comm_de_at',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '07:00', to: '15:00' }],
    onCall: [],
    source: 'Weekdays',
    assumption: 'Hours not listed: early shift 07:00 to 15:00.',
  },
  {
    staffId: 'marek.nowak',
    name: 'Marek Nowak',
    team: 'guest_comm_de_at',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [],
    onCall: [
      { days: [5, 6, 7], from: '23:00', to: '24:00' },
      { days: [6, 7, 1], from: '00:00', to: '07:00' },
    ],
    source: 'Night phone 23:00 to 07:00, Fri to Sun',
    assumption: null,
  },
  {
    staffId: 'jonas.albrecht',
    name: 'Jonas Albrecht',
    team: 'property_management_de',
    roles: ['lead'],
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '08:00', to: '18:00' }],
    onCall: [],
    source: 'Mon to Fri. On call this weekend: Sophie',
    assumption: 'Lead role: "Property Manager Berlin". Hours: team hours.',
  },
  {
    staffId: 'sophie.wendt',
    name: 'Sophie Wendt',
    team: 'property_management_de',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [],
    onCall: [{ days: WEEKEND, from: '00:00', to: '24:00' }],
    source: 'On call Sat 28.11. and Sun 29.11. Has a car and the spare keys box.',
    assumption: 'Weekday hours not listed: none encoded.',
  },
  {
    staffId: 'katharina.gruber',
    name: 'Katharina Gruber',
    team: 'property_management_at',
    roles: ['lead'],
    timeZone: 'Europe/Vienna',
    regular: [{ days: MON_FRI, from: '08:00', to: '18:00' }],
    onCall: [{ days: WEEKEND, from: '00:00', to: '24:00' }],
    source: 'Mon to Fri, on call this weekend',
    assumption: 'Lead role: "Property Manager Vienna". Hours: team hours.',
  },
  {
    staffId: 'stefan.huber',
    name: 'Stefan Huber',
    team: 'property_management_at',
    roles: [],
    timeZone: 'Europe/Vienna',
    regular: [{ days: MON_FRI, from: '08:00', to: '18:00' }],
    onCall: [],
    source: 'Mon to Fri, not reachable on weekends',
    assumption: 'Hours: team hours.',
  },
  {
    staffId: 'priya.menon',
    name: 'Priya Menon',
    team: 'guest_experience',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '09:00', to: '18:00' }],
    onCall: [],
    source: 'Mon to Fri',
    assumption: 'Hours: team hours.',
  },
  {
    staffId: 'felix.brandt',
    name: 'Felix Brandt',
    team: 'central_ops',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [
      { days: MON_FRI, from: '08:00', to: '20:00' },
      { days: [6], from: '09:00', to: '17:00' },
    ],
    onCall: [],
    source: 'Sat 09:00 to 17:00 this week',
    assumption: 'Weekdays not listed: team hours Mon to Fri 08:00 to 20:00.',
  },
  {
    staffId: 'nadia.rossi',
    name: 'Nadia Rossi',
    team: 'finops',
    roles: [],
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '09:00', to: '17:00' }],
    onCall: [],
    source: 'Mon to Fri',
    assumption: 'Hours: team hours.',
  },
  {
    staffId: 'senior.manager',
    name: 'Senior Manager (demo)',
    team: 'guest_experience',
    roles: ['senior'],
    timeZone: 'Europe/Berlin',
    regular: [{ days: MON_FRI, from: '09:00', to: '18:00' }],
    onCall: [],
    source: 'demo account (people.json has no senior)',
    assumption: 'Needed for the finops + senior approval.',
  },
];
