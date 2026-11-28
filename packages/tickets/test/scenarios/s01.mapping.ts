/**
 * S01 · The heating stops on a cold Saturday (Lindenhof Loft 31, back building, own boiler).
 * Hand mapping of situations.json events to domain commands.
 *
 * Assumption (not in the pack): "180 EUR call-out plus hours" is estimated as 180 + 2 h × 80
 * = 340 EUR; Monday at the normal rate as 2 h × 80 = 160 EUR. Owner budget: 300 EUR.
 */
import type { Case } from '../../src/domain/case.js';
import type { GuestCaseInputDraft } from '../../src/domain/guest-case.js';
import { type GuestView, toGuestView } from '../../src/guest-view/project.js';
import { chooseTonightOption } from '../../src/relocation/replacement.js';
import type { SituationHandler } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, lena, must, pmLeadBerlin, sophie, system, type TestWorld } from '../fixtures.js';

export const ANNA = 'rsv-3eeb36b503f1';
const CONVERSATION = 'fe0122b6-b3de-4b19-aa88-2d79eaf3f62f';
const KOWALCZYK = { kind: 'technician', name: 'Haustechnik Kowalczyk' } as const;
const OWNER = { kind: 'owner', name: 'Lindenhof Grundbesitz GmbH' } as const;
const berlin = (local: string) => new Date(`${local}+01:00`).toISOString();

const report = (
  extractionId: string,
  patch: Partial<GuestCaseInputDraft>,
): GuestCaseInputDraft => ({
  schemaVersion: 1,
  extractionId,
  conversationId: CONVERSATION,
  reservationId: ANNA,
  reportedAt: '2026-11-28T07:48:00+01:00',
  language: 'en',
  category: 'heating_hot_water',
  title: 'No heating, no hot water, boiler F.28',
  summary:
    'Gas boiler shows F.28 since the night; reset helped briefly. 15 degrees; 2-year-old son.',
  suggestedPriority: 'high',
  symptoms: ['F.28', 'no heating', 'no hot water', '15 degrees'],
  selfHelpTried: ['boiler reset', 'electric heater'],
  vulnerableGuests: true,
  confidence: 0.95,
  ...patch,
});

export interface S01State {
  caseId: string;
  todayActionId: string;
  mondayActionId: string;
  consentId: string;
  hotelActionId: string;
  boilerActionId: string;
  boilerConsentId: string;
  tonightOption: ReturnType<typeof chooseTonightOption> | null;
  snapshots: Record<string, Case>;
  views: Record<string, GuestView | null>;
}

export const setupS01 = async (world: TestWorld): Promise<S01State> => {
  const { service } = world;
  const c = must(await service.openFromGuestCase(report('S01-0831', {}), bot)).case;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input));
  // 09:04 Lena answered and pointed to the heater; recorded at snapshot time.
  await exec({
    type: 'RecordGuestNotified',
    caseId: c.id,
    actor: lena,
    reservationId: ANNA,
    kind: 'first_response',
    channel: 'chat',
  });
  await exec({
    type: 'ChangeStatus',
    caseId: c.id,
    actor: lena,
    to: 'in_progress',
    reason: 'Organising a technician',
  });
  const tip = await exec({
    type: 'ProposeAction',
    caseId: c.id,
    actor: bot,
    actionType: 'share_self_help_tip',
    params: { tip: 'electric_heater' },
    reason: 'Heater in the hallway cupboard',
  });
  await exec({
    type: 'ExecuteAction',
    proof: executionProof(system),
    caseId: c.id,
    actor: system,
    actionId: tip.case.actions[0]?.id ?? '',
  });
  // Fix first, then hand over to a team (not a person): technicians are Property Management.
  await exec({
    type: 'OpenSubticket',
    caseId: c.id,
    actor: lena,
    subticket: {
      kind: 'organise_technician',
      owningTeam: 'property_management_de',
      description:
        'Boiler F.28 again after reset: get Haustechnik Kowalczyk (weekend emergency service).',
      externalParty: KOWALCZYK,
    },
  });
  return {
    caseId: c.id,
    todayActionId: '',
    mondayActionId: '',
    consentId: '',
    hotelActionId: '',
    boilerActionId: '',
    boilerConsentId: '',
    tonightOption: null,
    snapshots: {},
    views: {},
  };
};

export const handlersS01 = (world: TestWorld, s: S01State): Record<string, SituationHandler> => {
  const { service } = world;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input)).case;
  const snapshot = async (name: string) => {
    const c = (await service.get(s.caseId)) as Case;
    s.snapshots[name] = c;
    s.views[name] = toGuestView(c, ANNA, { data: service.data });
  };
  return {
    'S01 2026-11-28T10:20': async () => {
      await exec({
        type: 'UpdateFacts',
        caseId: s.caseId,
        actor: bot,
        guestCase: report('S01-1020', {
          summary: 'Getting colder; the heater only warms the living room.',
        }),
      });
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.caseId,
        actor: bot,
        reservationId: ANNA,
        kind: 'update',
        channel: 'chat',
      });
    },
    'S01 2026-11-28T11:40': async () => {
      await exec({
        type: 'RecordExternalReport',
        caseId: s.caseId,
        actor: sophie,
        party: KOWALCZYK,
        outcome: {
          kind: 'visit_options',
          options: [
            {
              at: berlin('2026-11-28T16:00:00'),
              label: 'today, weekend surcharge',
              estimatedCostEur: 340,
            },
            {
              at: berlin('2026-11-30T08:00:00'),
              label: 'Monday, normal rate',
              estimatedCostEur: 160,
            },
          ],
        },
        text: 'Today 16:00 with weekend surcharge (180 EUR call-out plus hours) or Monday 08:00 at the normal rate.',
      });
      const today = await exec({
        type: 'ProposeAction',
        caseId: s.caseId,
        actor: bot,
        actionType: 'book_technician',
        amountEur: 340,
        params: { visitAt: berlin('2026-11-28T16:00:00'), option: 'today_weekend_surcharge' },
        reason: 'Today 16:00, weekend surcharge',
      });
      s.todayActionId = today.actions.at(-1)?.id ?? '';
      const monday = await exec({
        type: 'ProposeAction',
        caseId: s.caseId,
        actor: bot,
        actionType: 'book_technician',
        amountEur: 160,
        params: { visitAt: berlin('2026-11-30T08:00:00'), option: 'monday_normal_rate' },
        reason: 'Monday 08:00, normal rate',
      });
      s.mondayActionId = monday.actions.at(-1)?.id ?? '';
      const withConsent = await exec({
        type: 'RequestOwnerConsent',
        caseId: s.caseId,
        actor: sophie,
        actionId: s.todayActionId,
        purpose: 'Weekend technician visit, ~340 EUR (budget 300 EUR)',
        channel: 'email',
      });
      s.consentId = withConsent.ownerConsents.at(-1)?.id ?? '';
      await snapshot('11:40');
    },
    'S01 2026-11-28T12:10': async () => {
      await exec({
        type: 'RecordOwnerReply',
        caseId: s.caseId,
        actor: system,
        consentId: s.consentId,
        reply: 'out_of_office',
        channel: 'email',
        text: 'Automatic reply: out of office until Monday 30 November.',
        unavailableUntil: berlin('2026-11-30T09:00:00'),
      });
      await snapshot('12:10');
    },
    'S01 2026-11-28T13:30': async () => {
      await exec({
        type: 'UpdateFacts',
        caseId: s.caseId,
        actor: bot,
        guestCase: report('S01-1330', {
          summary: 'Son has a runny nose now. Asks to book a hotel for tonight.',
          guestRequests: [{ kind: 'hotel', detail: 'tonight' }],
        }),
      });
      s.tonightOption = chooseTonightOption(service.data, ANNA, world.clock.now());
      const proposed = await exec({
        type: 'ProposeAction',
        caseId: s.caseId,
        actor: bot,
        actionType: s.tonightOption.actionType,
        params:
          s.tonightOption.actionType === 'relocate_guest'
            ? { unitId: s.tonightOption.unitId }
            : { nights: 1, guests: 3 },
        reason: s.tonightOption.reason,
      });
      s.hotelActionId = proposed.actions.at(-1)?.id ?? '';
      await snapshot('13:30');
    },
    'S01 2026-11-28T16:45': async () => {
      await exec({
        type: 'RecordExternalReport',
        caseId: s.caseId,
        actor: { source: 'external_party', party: KOWALCZYK },
        party: KOWALCZYK,
        outcome: {
          kind: 'needs_part',
          eta: berlin('2026-11-30T08:00:00'),
          etaPrecision: 'day',
          safeTemporaryFix: false,
        },
        text: 'Ignition electrode broken this time, the part arrives on Monday. No safe temporary fix.',
      });
      await exec({
        type: 'OpenSubticket',
        caseId: s.caseId,
        actor: sophie,
        subticket: {
          kind: 'repair',
          owningTeam: 'property_management_de',
          description: 'Fit the ignition electrode when the part arrives Monday.',
          externalParty: KOWALCZYK,
          dueAt: berlin('2026-11-30T12:00:00'),
        },
      });
      // The owner asked for a boiler offer in November (units.json notes; emails.json 26.11: 4,380 EUR).
      const boiler = await exec({
        type: 'ProposeAction',
        caseId: s.caseId,
        actor: sophie,
        actionType: 'change_to_flat',
        amountEur: 4380,
        params: {
          what: 'Replace Vaillant ecoTEC (2009) with ecoTEC plus',
          quote: 'Angebot 2026-1187',
        },
        reason: 'Boiler from 2009 keeps failing',
      });
      s.boilerActionId = boiler.actions.at(-1)?.id ?? '';
      const asked = await exec({
        type: 'RequestOwnerConsent',
        caseId: s.caseId,
        actor: sophie,
        actionId: s.boilerActionId,
        purpose: 'New boiler, offer 4,380 EUR',
        channel: 'email',
      });
      s.boilerConsentId = asked.ownerConsents.at(-1)?.id ?? '';
      await snapshot('16:45');
    },
    'S01 2026-11-28T17:10': async () => {
      await exec({
        type: 'UpdateFacts',
        caseId: s.caseId,
        actor: bot,
        guestCase: report('S01-1710', {
          summary: 'Cold until Monday? Wants to move to another apartment or get money back.',
          guestRequests: [{ kind: 'relocation' }, { kind: 'compensation' }],
        }),
      });
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.caseId,
        actor: lena,
        reservationId: ANNA,
        kind: 'update',
        channel: 'chat',
      });
    },
    'S01 2026-11-30T09:15': async () => {
      await exec({
        type: 'RecordOwnerReply',
        caseId: s.caseId,
        actor: { source: 'external_party', party: OWNER },
        consentId: s.boilerConsentId,
        reply: 'wants_call',
        channel: 'email',
        text: 'Frau Weiß wants to talk about the boiler offer by phone first.',
      });
      await snapshot('Mon 09:15');
    },
  };
};

/** 60 min after the consent request the PM lead on duty decides (checkpoint, not a pack event). */
export const checkpointsS01 = (
  world: TestWorld,
  s: S01State,
): Record<string, () => Promise<void>> => {
  const { service } = world;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input)).case;
  return {
    '2026-11-28T12:45:00+01:00': async () => {
      s.snapshots['12:45 before lead'] = (await service.get(s.caseId)) as Case;
      await exec({
        type: 'OverrideOwnerConsent',
        caseId: s.caseId,
        actor: pmLeadBerlin,
        consentId: s.consentId,
        reason: 'Child of 2, 15 degrees, owner away until Monday: go ahead today.',
      });
      await exec({
        type: 'ApproveAction',
        caseId: s.caseId,
        actor: pmLeadBerlin,
        actionId: s.todayActionId,
      });
      await exec({
        type: 'RejectAction',
        caseId: s.caseId,
        actor: pmLeadBerlin,
        actionId: s.mondayActionId,
        reason: 'Today chosen',
      });
      await exec({
        type: 'ExecuteAction',
        proof: executionProof(system),
        caseId: s.caseId,
        actor: system,
        actionId: s.todayActionId,
        result: 'Kowalczyk confirmed 16:00',
      });
      const c = (await service.get(s.caseId)) as Case;
      const leadTask = c.subtickets.find(
        (t) => t.kind === 'pm_lead_decision' && t.status === 'open',
      );
      if (leadTask)
        await exec({
          type: 'CompleteSubticket',
          caseId: s.caseId,
          actor: pmLeadBerlin,
          subticketId: leadTask.id,
          outcome: 'Go ahead without owner (urgent heating, child)',
        });
      s.snapshots['12:45'] = (await service.get(s.caseId)) as Case;
    },
  };
};

export const ENABLED_S01 = [
  'S01 2026-11-28T11:40',
  'S01 2026-11-28T12:10',
  'S01 2026-11-28T16:45',
  'S01 2026-11-30T09:15',
];
