import type { CaseCategory, Ticket } from '@arbio-station/voice-contracts';
import type { AppNotification, GuestQuestion, HistoryEntry, Notice, StayRequest } from '../types';

export const RSV = {
  anna: 'rsv-3eeb36b503f1', daniel: 'rsv-198d6c3f0eda', carlos: 'rsv-7d4f21c4d58c',
  arjun: 'rsv-42e3c5922f83', laura: 'rsv-0a334b7e3d49', owen: 'rsv-4008fed7aa7f',
} as const;
const LOFT31 = 'unt-a80ad179fd0b', STUDIO11 = 'unt-04d1cfc2733a', KANALBLICK = 'unt-01c572fed84c', HOFGARTEN3 = 'unt-a3bd2dc97b50';

export const MOCK_UNITS: Record<string, { unitName: string; city: string; timeZone: 'Europe/Berlin' | 'Europe/Vienna' }> = {
  [LOFT31]: { unitName: 'Lindenhof Loft 31', city: 'Berlin', timeZone: 'Europe/Berlin' },
  [STUDIO11]: { unitName: 'Lindenhof Studio 11', city: 'Berlin', timeZone: 'Europe/Berlin' },
  [KANALBLICK]: { unitName: 'Kanalblick Loft', city: 'Berlin', timeZone: 'Europe/Berlin' },
  [HOFGARTEN3]: { unitName: 'Hofgarten Classic 3', city: 'Wien', timeZone: 'Europe/Vienna' },
};

export const MOCK_RESERVATION_UNITS: Record<string, string> = {
  [RSV.anna]: LOFT31, [RSV.daniel]: STUDIO11, [RSV.carlos]: KANALBLICK,
  [RSV.arjun]: HOFGARTEN3, [RSV.laura]: HOFGARTEN3, [RSV.owen]: LOFT31,
};

export const DEMO_PRESETS: { label: string; reservationId: string; now: string }[] = [
  { label: 'Anna, 28 Nov 10:00', reservationId: RSV.anna, now: '2026-11-28T10:00:00+01:00' },
  { label: 'Daniel, 28 Nov 18:30', reservationId: RSV.daniel, now: '2026-11-28T18:30:00+01:00' },
  { label: 'Carlos, 28 Nov 15:50', reservationId: RSV.carlos, now: '2026-11-28T15:50:00+01:00' },
  { label: 'Carlos, 30 Nov 20:00', reservationId: RSV.carlos, now: '2026-11-30T20:00:00+01:00' },
  { label: 'Arjun, 28 Nov 12:00', reservationId: RSV.arjun, now: '2026-11-28T12:00:00+01:00' },
  { label: 'Laura, 28 Nov 11:00 (IT)', reservationId: RSV.laura, now: '2026-11-28T11:00:00+01:00' },
  { label: 'Owen, 28 Nov 15:00', reservationId: RSV.owen, now: '2026-11-28T15:00:00+01:00' },
];

type Meta = { category: CaseCategory; photos: never[] };
const ev = (at: string, text: string, guestVisible = true, kind: Ticket['timeline'][number]['kind'] = 'guest-update'): Ticket['timeline'][number] =>
  ({ at, actor: guestVisible ? 'arbio-station' : 'system', kind, text, guestVisible });
const urg = (level: 'P0' | 'P1' | 'P2' | 'P3', reason: string): Ticket['urgency'] => ({ level, baseLevel: level, modifiers: [], reason });
const ticket = (t: Omit<Ticket, 'caseIds' | 'scope' | 'proposedActions' | 'linkedTicketIds' | 'city'> & { city?: string }): Ticket =>
  ({ caseIds: [`case-${t.id}`], scope: 'unit', proposedActions: [], linkedTicketIds: [], city: 'Berlin', ...t });
const q = (id: string, kind: GuestQuestion['kind'], prompt: string, options: GuestQuestion['options'], extra: Partial<GuestQuestion> = {}): GuestQuestion =>
  ({ id, kind, prompt, options, proposed: false, ...extra });

const tickets: Ticket[] = [
  // S01: Anna, boiler F.28
  ticket({
    id: 'tkt-anna-heating', title: 'Heating and hot water not working', unitId: LOFT31, reservationId: RSV.anna, team: 'maintenance',
    status: 'waiting', waitingOn: 'guest', urgency: urg('P1', 'No heating or hot water, 15 degrees, child aged two'),
    guestStatus: 'A technician can come today at 16:00 (weekend surcharge, we pay) or Monday 08:00.',
    timeline: [
      ev('2026-11-28T06:40:00+01:00', 'We received your report: the boiler shows F.28, no heating and no hot water.', true, 'created'),
      ev('2026-11-28T08:30:00+01:00', 'Our maintenance team has looked at it. This needs a technician.'),
      ev('2026-11-28T09:04:00+01:00', 'We are organising a technician. Until then, an electric heater is in the hallway cupboard.'),
    ],
  }),
  // S02: Daniel, lock battery
  ticket({
    id: 'tkt-daniel-lock', title: 'Door lock battery', unitId: STUDIO11, reservationId: RSV.daniel, team: 'maintenance',
    status: 'assigned', dueBy: '2026-11-28T22:00:00+01:00', urgency: urg('P2', 'Lock battery critical before a late arrival'),
    guestStatus: "We'll change the door lock battery before you arrive.",
    timeline: [ev('2026-11-28T18:30:00+01:00', "We'll change the door lock battery before you arrive (by 22:00 tonight).", true, 'created')],
  }),
  // S05: Carlos, three issues
  ticket({
    id: 'tkt-carlos-washer', title: 'Washing machine out of order', unitId: KANALBLICK, reservationId: RSV.carlos, team: 'maintenance',
    status: 'in-progress', urgency: urg('P2', 'Washer marked defekt, guests need clean kits Sunday'),
    guestStatus: 'The washing machine is broken. We are looking for a laundry solution before your match on Sunday 13:00.',
    timeline: [
      ev('2026-11-28T15:48:00+01:00', 'We received your report about the washing machine.', true, 'created'),
      ev('2026-11-28T15:49:00+01:00', 'Our maintenance team is checking. We will tell you by 18:00 how you can wash your kits.'),
    ],
  }),
  ticket({
    id: 'tkt-carlos-clean', title: 'Flat not ready on arrival', unitId: KANALBLICK, reservationId: RSV.carlos, team: 'cleaning',
    status: 'triaged', urgency: urg('P2', 'Trash, unmade beds, too few towels for 5 guests'),
    guestStatus: 'We are sending our cleaning partner to make the beds, bring towels and take the trash.',
    timeline: [
      ev('2026-11-28T15:30:00+01:00', 'We received your report: trash, unmade beds, too few towels.', true, 'created'),
      ev('2026-11-28T15:40:00+01:00', 'Our cleaning partner is being booked. We will confirm the time by 17:00.'),
    ],
  }),
  ticket({
    id: 'tkt-carlos-remote', title: 'Garage remote not found', unitId: KANALBLICK, reservationId: RSV.carlos, team: 'local-ops',
    status: 'assigned', urgency: urg('P3', 'Guests parked on the street'),
    guestStatus: "We are checking where the garage remote is. We'll update you by 17:00. Your garage space stays booked until 2 Dec.",
    timeline: [ev('2026-11-28T15:12:00+01:00', 'We received your message about the garage remote.', true, 'created'), ev('2026-11-28T15:20:00+01:00', 'Our local team is looking into it.')],
  }),
  // S12: Owen, compensation
  ticket({
    id: 'tkt-owen-comp', title: 'Compensation for a night without heating', unitId: LOFT31, reservationId: RSV.owen, team: 'guest-support',
    status: 'waiting', waitingOn: 'guest', urgency: urg('P3', 'Post-stay compensation request, review pending'),
    guestStatus: 'We propose a partial refund (proposed, amount not confirmed). Please answer by 29 Nov, 12:00.',
    timeline: [
      ev('2026-11-28T08:12:00+01:00', 'We received your message about the compensation we promised.', true, 'created'),
      ev('2026-11-28T14:30:00+01:00', 'We are sorry nobody got back to you. We propose a partial refund; the amount is not confirmed yet.'),
    ],
  }),
];

const meta: Record<string, Meta> = {
  'tkt-anna-heating': { category: 'heating-hot-water', photos: [] }, 'tkt-daniel-lock': { category: 'access', photos: [] },
  'tkt-carlos-washer': { category: 'appliance', photos: [] }, 'tkt-carlos-clean': { category: 'cleanliness', photos: [] },
  'tkt-carlos-remote': { category: 'access', photos: [] }, 'tkt-owen-comp': { category: 'billing', photos: [] },
};

const questions: Record<string, GuestQuestion> = {
  'tkt-anna-heating': q('q-anna-entry', 'allow_entry', 'When can the technician come in?', [
    { id: 'today-1600', label: 'Today 16:00 (proposed)', primary: true, kind: 'accept' },
    { id: 'monday-0800', label: 'Monday 08:00 (proposed)', kind: 'accept' },
    { id: 'home', label: "I'll be home", kind: 'accept' },
    { id: 'no-entry', label: "Don't enter", kind: 'decline' },
    { id: 'other-time', label: 'Other time', kind: 'other' },
  ], { detail: 'Today 16:00 has a weekend surcharge that we pay. Monday 08:00 is the normal rate. If you pick a time, we will confirm it by 12:00.' }),
  'tkt-owen-comp': q('q-owen-comp', 'accept_compensation', 'Do you accept a partial refund for the night without heating?', [
    { id: 'accept', label: 'Accept', primary: true, kind: 'accept' }, { id: 'decline', label: 'Decline', kind: 'decline' },
  ], { proposed: true, detail: 'The amount is proposed and not confirmed yet. Please answer by 29 Nov, 12:00.' }),
};

const requests: StayRequest[] = [
  { id: 'req-arjun-extend', reservationId: RSV.arjun, kind: 'extend', title: 'Stay until Mon 7 Dec', status: 'unavailable', price: null,
    detail: 'Hofgarten Classic 3 is booked from 2 Dec. Hofgarten Top 12 (desk + fibre) is free until 7 Dec. Invoice to Fennwick & Doyle.',
    payload: { to: '2026-12-07', invoiceTo: 'Fennwick & Doyle', alternative: 'Hofgarten Top 12' }, updatedAt: '2026-11-28T11:40:00+01:00' },
  { id: 'req-laura-item', reservationId: RSV.laura, kind: 'item', title: 'Travel cot and high chair', status: 'requested', price: null,
    detail: 'We are checking availability for 2 Dec. We will answer by tomorrow 12:00.', payload: { items: ['travel cot', 'high chair'] }, updatedAt: '2026-11-28T11:00:00+01:00' },
  // price invented for the mock, hence proposed
  { id: 'req-laura-parking', reservationId: RSV.laura, kind: 'parking', title: 'Parking for a rental car', status: 'awaiting_payment', price: { amount: 18, currency: 'EUR', proposed: true },
    detail: 'A space is available from 2 Dec. Please pay by 1 Dec, 18:00 to keep it.', payload: { holdUntil: '2026-12-01T18:00:00+01:00' }, updatedAt: '2026-11-28T11:05:00+01:00' },
];

const BUILDING_FRONT_UNITS = [STUDIO11, 'unt-6afae923ccc8'];
const KANALBLICK_UNITS = [KANALBLICK, 'unt-467bd4d4d64f'];
const notices: { unitIds: string[]; notice: Notice }[] = [
  { unitIds: BUILDING_FRONT_UNITS, notice: {
    id: 'ntc-lindenhof-heating', scope: 'building', severity: 'disruption', title: 'Central heating work in the front building',
    whatToDo: 'Heating and hot water are off until Monday 30 Nov, 08:00. Use the electric heater and ask us if you need anything.',
    startsAt: '2026-11-28T06:00:00+01:00', expectedEnd: '2026-11-30T08:00:00+01:00', updatedAt: '2026-11-28T09:30:00+01:00' } },
  { unitIds: KANALBLICK_UNITS, notice: {
    id: 'ntc-kanalblick-fiber', scope: 'city', severity: 'disruption', title: 'Fiber outage in 12047 Berlin',
    whatToDo: 'The internet is down. The provider expects a fix by 13:00 today. Use your phone hotspot until then.',
    startsAt: '2026-11-28T08:30:00+01:00', expectedEnd: '2026-11-28T13:00:00+01:00', updatedAt: '2026-11-28T10:50:00+01:00' } },
];

type Row<T> = T & { reservationId: string };
const history: Row<HistoryEntry>[] = [
  { reservationId: RSV.anna, id: 'h-anna-1', at: '2026-11-28T06:40:00+01:00', type: 'issue', title: 'Heating and hot water not working', link: '/issues/tkt-anna-heating' },
  { reservationId: RSV.anna, id: 'h-anna-2', at: '2026-11-28T09:04:00+01:00', type: 'conversation', title: 'Lena wrote to you', detail: 'A technician is being organised.' },
  { reservationId: RSV.carlos, id: 'h-carlos-1', at: '2026-11-28T15:30:00+01:00', type: 'issue', title: 'Flat not ready on arrival', link: '/issues/tkt-carlos-clean' },
  { reservationId: RSV.carlos, id: 'h-carlos-2', at: '2026-11-28T15:48:00+01:00', type: 'issue', title: 'Washing machine out of order', link: '/issues/tkt-carlos-washer' },
  { reservationId: RSV.owen, id: 'h-owen-1', at: '2026-11-28T08:12:00+01:00', type: 'issue', title: 'Compensation for a night without heating', link: '/issues/tkt-owen-comp' },
  { reservationId: RSV.arjun, id: 'h-arjun-1', at: '2026-11-28T08:10:00+01:00', type: 'request', title: 'Stay until Mon 7 Dec', link: '/requests' },
];
const notifications: Row<AppNotification>[] = [
  { reservationId: RSV.anna, id: 'n-anna-1', at: '2026-11-28T09:04:00+01:00', title: 'Choose a time for the technician', body: 'Today 16:00 or Monday 08:00. We need your answer to book.', link: '/issues/tkt-anna-heating', read: false, kind: 'action' },
  { reservationId: RSV.owen, id: 'n-owen-1', at: '2026-11-28T14:30:00+01:00', title: 'A proposal about your compensation', body: 'Please answer by 29 Nov, 12:00.', link: '/issues/tkt-owen-comp', read: false, kind: 'action' },
];

export const SEEDS = { tickets, meta, questions, requests, notices, history, notifications };
