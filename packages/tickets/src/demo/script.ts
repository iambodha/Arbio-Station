import type { z } from 'zod';
import type { GuestCaseInputDraft } from '../domain/guest-case.js';
import type { ExternalEventInputSchema, IntentDraft } from '../domain/intent.js';

/**
 * Demo script (Phase 3): what the outside world sends to the intake endpoints when the
 * situations of situations.json play out. Hand-written (no LLM), like the scenario mappings.
 *
 * - Payloads go through the REAL intake path (same Zod schemas, same handlers).
 * - No personal data and no access codes in any payload: roles instead of names, resource ids
 *   instead of codes. Texts that would copy names from situations.json are paraphrased.
 * - Events without a mapping become a neutral note that points to situations.json.
 */

export type ExternalEventDraft = z.input<typeof ExternalEventInputSchema>;

export type DemoIntake =
  | { readonly kind: 'guest_case'; readonly payload: GuestCaseInputDraft }
  | { readonly kind: 'intent'; readonly payload: IntentDraft; readonly ticketExtractionId?: string }
  | { readonly kind: 'external_event'; readonly payload: ExternalEventDraft }
  /** A cleaning partner moves a job (partner email, parsed upstream). */
  | {
      readonly kind: 'job_change';
      readonly jobId: number;
      readonly scheduledDate: string;
      readonly scheduledTime: string;
      readonly reason: string;
    }
  /** Run every detector (lock batteries, double bookings, out-of-order equipment, …). */
  | { readonly kind: 'detector_sweep' };

const berlin = (local: string): string => `${local}:00+01:00`;

const CONV = {
  anna: 'fe0122b6-b3de-4b19-aa88-2d79eaf3f62f',
  sarah: '290d5833-b129-460f-a3b2-d07888a8a188',
  daniel: 'd587d360-6b38-477e-abde-294f2156ba58',
  carlos: '1e2de511-150a-400c-abf6-6657f77a0710',
  hoffmann: 'be5d2c5a-1e5b-41fc-acc8-6c0e6b1fb948',
  berger: 'a9cd0cd9-ad52-468d-ae9d-03079cafa8b3',
  owen: 'fea2743b-3344-4fac-a236-d5e7261a718a',
  arjun: '02829b66-d285-44f2-a59c-bc7f8545e80f',
} as const;

const RSV = {
  anna: 'rsv-3eeb36b503f1',
  sarah: 'rsv-03585cf0370c',
  daniel: 'rsv-198d6c3f0eda',
  carlos: 'rsv-7d4f21c4d58c',
  tobias: 'rsv-844fbcc19919',
  hoffmann: 'rsv-20f03ee86992',
  berger: 'rsv-a461f8854adb',
  owen: 'rsv-4008fed7aa7f',
  arjun: 'rsv-42e3c5922f83',
  robert: 'rsv-e4c67947410e',
  mei: 'rsv-35d51096e409',
} as const;

const guestCase = (
  extractionId: string,
  payload: Omit<GuestCaseInputDraft, 'schemaVersion' | 'extractionId' | 'confidence'> & {
    readonly confidence?: number;
  },
): DemoIntake => ({
  kind: 'guest_case',
  payload: { schemaVersion: 1, extractionId, confidence: 0.9, ...payload },
});

const intent = (
  intentId: string,
  reservationId: string,
  kind: IntentDraft['kind'],
  occurredAt: string,
  details: IntentDraft['details'] = {},
  ticketExtractionId?: string,
): DemoIntake => ({
  kind: 'intent',
  ...(ticketExtractionId ? { ticketExtractionId } : {}),
  payload: {
    schemaVersion: 1,
    intentId,
    kind,
    channel: 'chat',
    botId: 'bipo',
    reservationId,
    occurredAt,
    details,
    confidence: 0.9,
  },
});

const external = (
  eventId: string,
  kind: ExternalEventDraft['kind'],
  occurredAt: string,
  text: string,
  extra: Partial<
    Omit<ExternalEventDraft, 'schemaVersion' | 'eventId' | 'kind' | 'occurredAt' | 'text'>
  > = {},
): DemoIntake => ({
  kind: 'external_event',
  payload: { schemaVersion: 1, eventId, kind, occurredAt, text, ...extra },
});

const KOWALCZYK = { kind: 'technician', name: 'Haustechnik Kowalczyk' } as const;
const HV_BRANDL = { kind: 'building_management', name: 'HV Brandl' } as const;
const LINDENHOF_OWNER = { kind: 'owner', name: 'Lindenhof Grundbesitz GmbH' } as const;
const SAUBER = { kind: 'cleaning_partner', name: 'Sauber & Co Wien' } as const;
const CLEANCREW = { kind: 'cleaning_partner', name: 'CleanCrew Berlin' } as const;

/** What our team sees at the snapshot (Sat 28.11. 10:00): open problems and a detector sweep. */
export const DEMO_BOOTSTRAP: readonly DemoIntake[] = [
  guestCase('demo-S01-0831', {
    conversationId: CONV.anna,
    reservationId: RSV.anna,
    reportedAt: berlin('2026-11-28T07:48'),
    language: 'en',
    category: 'heating_hot_water',
    title: 'No heating, no hot water, boiler F.28',
    summary:
      'Gas boiler shows F.28 since the night; reset helped briefly. 15 degrees; small child.',
    suggestedPriority: 'high',
    symptoms: ['F.28', 'no heating', 'no hot water'],
    selfHelpTried: ['boiler reset', 'electric heater'],
    vulnerableGuests: true,
  }),
  guestCase('demo-S04-0910', {
    conversationId: CONV.sarah,
    reservationId: RSV.sarah,
    reportedAt: berlin('2026-11-28T08:15'),
    language: 'en',
    category: 'heating_hot_water',
    title: 'Shower ice cold and radiators cold',
    summary: 'No hot water since the morning; let it run 5 minutes; radiators are cold too.',
    suggestedPriority: 'high',
    symptoms: ['no hot water', 'radiators cold'],
    selfHelpTried: ['let the water run for 5 minutes'],
  }),
  // The building management's notice was in the ops mailbox (emails.json, 27.11. 18:47).
  external(
    'demo-S04-mail-1847',
    'email',
    berlin('2026-11-28T10:00'),
    'Forwarded building management notice: circulation pump of the front building central heating replaced Sat 08:00 to about 16:00; no heating or hot water in that time.',
    {
      party: HV_BRANDL,
      reservationId: RSV.sarah,
      outcome: { kind: 'plan', eta: berlin('2026-11-28T16:00'), etaPrecision: 'time' },
    },
  ),
  guestCase('demo-S06-0312', {
    conversationId: CONV.hoffmann,
    reservationId: RSV.hoffmann,
    reportedAt: berlin('2026-11-28T03:12'),
    language: 'de',
    category: 'safety',
    title: 'Smoke detector in the kids room beeps every few seconds',
    summary: 'Children cannot sleep; wrapped it in a towel.',
    suggestedPriority: 'medium',
    vulnerableGuests: true,
  }),
  intent(
    'demo-S06-0840',
    RSV.hoffmann,
    'guest_requests_late_checkout',
    berlin('2026-11-28T08:40'),
    {
      requestedTime: '13:00',
    },
  ),
  intent('demo-S06-0755', RSV.berger, 'guest_requests_early_checkin', berlin('2026-11-28T07:55'), {
    requestedTime: '09:00',
  }),
  intent('demo-S07-0805', RSV.arjun, 'guest_requests_extension', berlin('2026-11-28T08:05'), {
    requestedDate: '2026-12-07',
  }),
  // Not in situations.json: the spec's S07 priority scenario needs an open repair in Hofgarten.
  // Before 14:20 a move to Top 12 makes it low; the 14:20 booking takes Top 12 → urgent.
  guestCase('demo-S07-shower-0930', {
    conversationId: 'conv-s07-shower',
    reservationId: RSV.arjun,
    reportedAt: berlin('2026-11-28T09:30'),
    language: 'en',
    category: 'equipment',
    title: 'Shower in the bathroom does not work',
    summary: 'No water from the shower head; the bath tap works.',
    suggestedPriority: 'medium',
    symptoms: ['no water from the shower'],
    impact: { nightsAffected: 2, severity: 'major' },
  }),
  guestCase('demo-S12-0812', {
    conversationId: CONV.owen,
    reservationId: RSV.owen,
    reportedAt: berlin('2026-11-28T08:12'),
    language: 'en',
    category: 'compensation',
    title: 'Promised compensation for a night without heating never came',
    summary:
      'Was told on 12 Nov someone would contact him about a gesture; nobody did. Asks 40% back; mentions the review.',
    suggestedPriority: 'high',
    reviewThreat: true,
    demandedCompensation: { percentOfStay: 40 },
    impact: { nightsAffected: 1, severity: 'severe' },
  }),
  { kind: 'detector_sweep' },
];

/** Mapping per situation event (key = eventKey(situationId, at), Berlin time). */
export const DEMO_EVENT_MAP: Readonly<Record<string, readonly DemoIntake[]>> = {
  // S01 · heating stops (Loft 31, back building, own boiler)
  'S01 2026-11-28T10:20': [
    guestCase('demo-S01-1020', {
      conversationId: CONV.anna,
      reservationId: RSV.anna,
      reportedAt: berlin('2026-11-28T07:48'),
      language: 'en',
      category: 'heating_hot_water',
      title: 'No heating, no hot water, boiler F.28',
      summary: 'Getting colder; the heater only warms the living room.',
      suggestedPriority: 'high',
      vulnerableGuests: true,
    }),
  ],
  'S01 2026-11-28T11:40': [
    external(
      'demo-S01-1140',
      'phone_call',
      berlin('2026-11-28T11:40'),
      'Technician: today 16:00 with weekend surcharge (call-out plus hours) or Monday 08:00 at the normal rate.',
      {
        party: KOWALCZYK,
        reservationId: RSV.anna,
        outcome: {
          kind: 'visit_options',
          options: [
            {
              at: berlin('2026-11-28T16:00'),
              label: 'today, weekend surcharge',
              estimatedCostEur: 340,
            },
            { at: berlin('2026-11-30T08:00'), label: 'Monday, normal rate', estimatedCostEur: 160 },
          ],
        },
      },
    ),
  ],
  'S01 2026-11-28T12:10': [
    external(
      'demo-S01-1210',
      'email',
      berlin('2026-11-28T12:10'),
      'Automatic reply from the owner: out of office until Monday 30 November.',
      {
        party: LINDENHOF_OWNER,
        reservationId: RSV.anna,
        outcome: { kind: 'no_answer' },
      },
    ),
  ],
  'S01 2026-11-28T13:30': [
    intent('demo-S01-1330', RSV.anna, 'guest_requests_hotel', berlin('2026-11-28T13:30'), {
      nights: 1,
    }),
  ],
  'S01 2026-11-28T16:45': [
    external(
      'demo-S01-1645',
      'technician_note',
      berlin('2026-11-28T16:45'),
      'Ignition electrode broken this time, the part arrives on Monday. No safe temporary fix.',
      {
        party: KOWALCZYK,
        reservationId: RSV.anna,
        outcome: {
          kind: 'needs_part',
          eta: berlin('2026-11-30T08:00'),
          etaPrecision: 'day',
          safeTemporaryFix: false,
        },
      },
    ),
  ],
  'S01 2026-11-28T17:10': [
    intent('demo-S01-1710', RSV.anna, 'guest_requests_relocation', berlin('2026-11-28T17:10')),
  ],
  'S01 2026-11-30T09:15': [
    external(
      'demo-S01-mon-0915',
      'email',
      berlin('2026-11-30T09:15'),
      'The owner wants to talk about the boiler offer by phone first.',
      {
        party: LINDENHOF_OWNER,
        reservationId: RSV.anna,
        outcome: { kind: 'info' },
      },
    ),
  ],

  // S02 · late arrival at Studio 11 (front building, lock battery)
  'S02 2026-11-28T18:30': [
    external(
      'demo-S02-1830',
      'device_event',
      berlin('2026-11-28T18:30'),
      'Apartment smart lock: battery critical.',
      {
        smartLockId: 'sml-a8eb8ee4c426',
        batteryLevel: 5,
      },
    ),
  ],
  'S02 2026-11-28T22:10': [
    intent('demo-S02-2210', RSV.daniel, 'guest_asks_question', berlin('2026-11-28T22:10'), {
      text: 'Flight delayed, arriving around 23:40.',
    }),
  ],
  'S02 2026-11-28T23:41': [
    external(
      'demo-S02-2341',
      'device_event',
      berlin('2026-11-28T23:41'),
      'Courtyard gate opened with the guest code.',
      {
        smartLockId: 'sml-66f47d830895',
        reservationId: RSV.daniel,
      },
    ),
  ],
  'S02 2026-11-28T23:44': [
    external(
      'demo-S02-2344',
      'device_event',
      berlin('2026-11-28T23:44'),
      'Front building door opened with the guest code.',
      {
        smartLockId: 'sml-32265bcdf9fd',
        reservationId: RSV.daniel,
      },
    ),
  ],
  'S02 2026-11-28T23:46': [
    external(
      'demo-S02-2346',
      'device_event',
      berlin('2026-11-28T23:46'),
      'Keypad: code entered, lock not reachable.',
      {
        smartLockId: 'sml-a8eb8ee4c426',
      },
    ),
  ],
  'S02 2026-11-28T23:47': [
    guestCase('demo-S02-2347', {
      conversationId: CONV.daniel,
      reservationId: RSV.daniel,
      reportedAt: berlin('2026-11-28T23:47'),
      language: 'en',
      category: 'access',
      title: 'Apartment door does not open, keypad blinks red',
      summary: 'Standing in the staircase with the suitcase at night.',
      suggestedPriority: 'urgent',
    }),
    intent(
      'demo-S02-2347-access',
      RSV.daniel,
      'guest_needs_backup_access',
      berlin('2026-11-28T23:47'),
      {},
      'demo-S02-2347',
    ),
  ],
  'S02 2026-11-28T23:52': [
    external(
      'demo-S02-2352',
      'phone_call',
      berlin('2026-11-28T23:52'),
      'Guest calls the guest line; forwarded to the night phone.',
      {
        reservationId: RSV.daniel,
      },
    ),
  ],
  'S02 2026-11-28T23:58': [
    intent('demo-S02-2358', RSV.daniel, 'guest_asks_question', berlin('2026-11-28T23:58'), {
      text: 'Phone battery almost empty.',
    }),
  ],
  'S02 2026-11-29T00:15': [
    intent(
      'demo-S02-0015',
      RSV.daniel,
      'guest_needs_backup_access',
      berlin('2026-11-29T00:15'),
      {
        text: 'Found the key box in the bike room, needs the code.',
      },
      'demo-S02-2347',
    ),
  ],
  'S02 2026-11-29T00:40': [
    guestCase('demo-S02-0040', {
      conversationId: CONV.daniel,
      reservationId: RSV.daniel,
      reportedAt: berlin('2026-11-29T00:40'),
      language: 'en',
      category: 'heating_hot_water',
      title: 'Very cold, shower has no hot water',
      summary: 'Inside the studio now; very cold and no hot water.',
      suggestedPriority: 'high',
    }),
  ],

  // S04 · cold shower in flat 21 (front building, central heating)
  'S04 2026-11-28T10:40': [
    guestCase('demo-S04-1040', {
      conversationId: CONV.sarah,
      reservationId: RSV.sarah,
      reportedAt: berlin('2026-11-28T08:15'),
      language: 'en',
      category: 'heating_hot_water',
      title: 'Shower ice cold and radiators cold',
      summary: 'Asks for an update; would like to shower before going out.',
      suggestedPriority: 'high',
    }),
  ],
  'S04 2026-11-28T11:00': [
    external(
      'demo-S04-1100',
      'technician_note',
      berlin('2026-11-28T11:00'),
      'Field visit: boiler room locked; staircase notice says there is work on the central heating today.',
      {
        party: HV_BRANDL,
        reservationId: RSV.sarah,
        outcome: { kind: 'info' },
      },
    ),
  ],
  'S04 2026-11-28T16:10': [
    external(
      'demo-S04-1610',
      'outside_world',
      berlin('2026-11-28T16:10'),
      'New staircase notice (reported by the guest): the heating will only work again on Monday.',
      {
        party: HV_BRANDL,
        reservationId: RSV.sarah,
        outcome: { kind: 'plan', eta: berlin('2026-11-30T08:00'), etaPrecision: 'day' },
      },
    ),
  ],
  'S04 2026-11-28T16:30': [
    external(
      'demo-S04-1630',
      'phone_call',
      berlin('2026-11-28T16:30'),
      'Building management: weekend recording, call back on Monday; an emergency heating company is named.',
      {
        party: HV_BRANDL,
        reservationId: RSV.sarah,
        outcome: { kind: 'no_answer' },
      },
    ),
  ],
  'S04 2026-11-28T23:40': [
    external(
      'demo-S04-2340',
      'device_event',
      berlin('2026-11-28T23:40'),
      'Guest arriving at Studio 11 in the same front building.',
      {
        reservationId: RSV.daniel,
      },
    ),
  ],

  // S05 · five friends arrive by car (Kanalblick Loft)
  'S05 2026-11-28T11:30': [
    external(
      'demo-S05-1130',
      'partner_update',
      berlin('2026-11-28T11:30'),
      'Cleaner arrived for the departure cleaning; the previous guests are still inside.',
      {
        party: CLEANCREW,
        jobId: 31295767,
        unitId: 'unt-01c572fed84c',
      },
    ),
  ],
  'S05 2026-11-28T12:30': [
    external(
      'demo-S05-1230',
      'partner_update',
      berlin('2026-11-28T12:30'),
      'The previous guests left (check-out time was 11:00).',
      {
        reservationId: RSV.tobias,
        unitId: 'unt-01c572fed84c',
      },
    ),
  ],
  'S05 2026-11-28T13:20': [
    external(
      'demo-S05-1320',
      'partner_update',
      berlin('2026-11-28T13:20'),
      'Cleaning job set to Finished; checklist all ticked.',
      {
        party: CLEANCREW,
        jobId: 31295767,
        unitId: 'unt-01c572fed84c',
        outcome: { kind: 'fixed' },
      },
    ),
  ],
  'S05 2026-11-28T15:12': [
    guestCase('demo-S05-1512', {
      conversationId: CONV.carlos,
      reservationId: RSV.carlos,
      reportedAt: berlin('2026-11-28T15:12'),
      language: 'es',
      category: 'parking',
      title: 'Garage remote is inside the flat',
      summary:
        'At the garage on the side street; the message says the remote is in the kitchen drawer.',
      suggestedPriority: 'high',
    }),
  ],
  'S05 2026-11-28T15:30': [
    guestCase('demo-S05-1530', {
      conversationId: CONV.carlos,
      reservationId: RSV.carlos,
      reportedAt: berlin('2026-11-28T15:30'),
      language: 'es',
      category: 'cleaning',
      title: 'Flat not ready: trash, beds not made, 3 towels for 5',
      summary:
        'Full trash bag, beds in the second room and the sofa bed not made, only 3 towels for 5 people.',
      suggestedPriority: 'high',
    }),
  ],
  'S05 2026-11-28T15:48': [
    intent('demo-S05-1548', RSV.carlos, 'guest_reports_problem', berlin('2026-11-28T15:48'), {
      text: 'The washing machine has a note saying it is broken; we were told there is one.',
    }),
  ],
  'S05 2026-11-28T16:30': [
    intent('demo-S05-1630', RSV.carlos, 'guest_asks_question', berlin('2026-11-28T16:30'), {
      text: 'Match tomorrow at 13:00, needs clean kits after.',
    }),
  ],
  'S05 2026-11-30T11:00': [
    intent(
      'demo-S05-mon-1100',
      RSV.carlos,
      'guest_requests_compensation',
      berlin('2026-11-30T11:00'),
      {
        text: 'Never used the garage because of the remote; asks for the parking money back.',
      },
    ),
  ],
  'S05 2026-12-01T00:00': [
    external(
      'demo-S05-dec-0000',
      'device_event',
      berlin('2026-12-01T00:00'),
      'Building door code changed to the December code (announced by the building management on 27.11.).',
      {
        unitId: 'unt-01c572fed84c',
      },
    ),
  ],

  // S06 · stay longer, come earlier (Hofgarten Top 7, Vienna)
  'S06 2026-11-28T10:15': [
    intent(
      'demo-S06-1015',
      RSV.hoffmann,
      'guest_requests_late_checkout',
      berlin('2026-11-28T10:15'),
      {
        requestedTime: '13:00',
      },
    ),
  ],
  'S06 2026-11-28T10:20': [
    {
      kind: 'job_change',
      jobId: 31961140,
      scheduledDate: '2026-11-28',
      scheduledTime: '12:00',
      reason: 'Cleaning partner: the cleaner can start only at 12:00 instead of 11:00.',
    },
    external(
      'demo-S06-1020',
      'partner_update',
      berlin('2026-11-28T10:20'),
      'Cleaning partner: the cleaner can start only at 12:00 instead of 11:00.',
      {
        party: SAUBER,
        jobId: 31961140,
        unitId: 'unt-7c8c5824772c',
      },
    ),
  ],
  'S06 2026-11-28T10:45': [
    intent(
      'demo-S06-1045',
      RSV.berger,
      'guest_requests_early_checkin',
      berlin('2026-11-28T10:45'),
      {
        requestedTime: '09:00',
      },
    ),
  ],
  'S06 2026-11-28T11:20': [
    guestCase('demo-S06-1120', {
      conversationId: CONV.hoffmann,
      reservationId: RSV.hoffmann,
      reportedAt: berlin('2026-11-28T03:12'),
      language: 'de',
      category: 'safety',
      title: 'Smoke detector in the kids room beeps every few seconds',
      summary: 'Still beeping; asks whether they may remove the battery.',
      suggestedPriority: 'medium',
      vulnerableGuests: true,
    }),
  ],
  'S06 2026-11-28T12:05': [
    external(
      'demo-S06-1205',
      'partner_update',
      berlin('2026-11-28T12:05'),
      'Cleaner reports the smoke detector in the kids room is beeping and has no spare one.',
      {
        party: SAUBER,
        reservationId: RSV.hoffmann,
        outcome: { kind: 'no_fix_possible' },
      },
    ),
  ],

  // S07 · stay one more week; a new booking takes the last free unit
  'S07 2026-11-28T12:00': [
    intent('demo-S07-1200', RSV.arjun, 'guest_asks_question', berlin('2026-11-28T12:00'), {
      text: 'Asks for a confirmation today; the company needs to approve the cost by Monday.',
    }),
  ],
  'S07 2026-11-28T14:20': [
    external(
      'demo-S07-1420',
      'new_booking',
      berlin('2026-11-28T14:20'),
      'New Airbnb booking for Hofgarten Penthouse (Top 12), 29 November to 2 December, 2 guests.',
      {
        unitId: 'unt-f7264edf7620',
        reservation: {
          resourceId: 'rsv-d07a00000001',
          unitId: 'unt-f7264edf7620',
          arrivalDate: '2026-11-29',
          departureDate: '2026-12-02',
          checkInTime: '15:00',
          checkOutTime: '10:00',
          numberOfGuests: 2,
          channelName: 'airbnbOfficial',
          paymentState: 'paid',
          preferredLanguage: 'en',
        },
      },
    ),
  ],
  'S07 2026-11-29T10:00': [
    intent('demo-S07-sun-1000', RSV.arjun, 'guest_asks_question', berlin('2026-11-29T10:00'), {
      text: 'Could the price per night stay the same?',
    }),
  ],

  // S08 · double booking at Kanalblick 1.2
  'S08 2026-11-30T09:00': [
    intent('demo-S08-mon-0900', RSV.robert, 'guest_asks_question', berlin('2026-11-30T09:00'), {
      text: 'Landing on 3 December at 18:00; how to get the keys?',
    }),
  ],
  'S08 2026-12-01T10:00': [
    external(
      'demo-S08-tue-1000',
      'outside_world',
      berlin('2026-12-01T10:00'),
      'Automatic check-in message sent to the Expedia guest.',
      {
        reservationId: RSV.robert,
      },
    ),
  ],
  'S08 2026-12-02T10:00': [
    external(
      'demo-S08-wed-1000',
      'outside_world',
      berlin('2026-12-02T10:00'),
      'Automatic check-in message sent to the guest arriving on 4 December.',
      {
        reservationId: RSV.mei,
      },
    ),
  ],
  'S08 2026-12-02T15:00': [
    intent('demo-S08-wed-1500', RSV.mei, 'guest_asks_question', berlin('2026-12-02T15:00'), {
      text: 'Can we leave our bags in the apartment before check-in?',
    }),
  ],

  // S12 · an old promise
  'S12 2026-11-28T15:00': [
    guestCase('demo-S12-1500', {
      conversationId: CONV.owen,
      reservationId: RSV.owen,
      reportedAt: berlin('2026-11-28T08:12'),
      language: 'en',
      category: 'compensation',
      title: 'Promised compensation for a night without heating never came',
      summary: 'No answer yet; writing the review tonight.',
      suggestedPriority: 'high',
      reviewThreat: true,
      demandedCompensation: { percentOfStay: 40 },
      impact: { nightsAffected: 1, severity: 'severe' },
    }),
  ],
};

/** "If …" events the demo plays because, in our flow, someone acted (or did not). */
export const DEMO_ENABLED_CONDITIONALS: readonly string[] = [
  'S01 2026-11-28T11:40',
  'S01 2026-11-28T12:10',
  'S01 2026-11-28T16:45',
  'S01 2026-11-30T09:15',
  'S02 2026-11-29T00:15',
  'S02 2026-11-29T00:40',
  'S04 2026-11-28T11:00',
  'S04 2026-11-28T16:30',
  'S06 2026-11-28T12:05',
];

/** Situations whose events the demo plays (others become notes). */
export const DEMO_SITUATIONS: readonly string[] = [
  'S01',
  'S02',
  'S04',
  'S05',
  'S06',
  'S07',
  'S08',
  'S12',
];
