/**
 * S04 (cold shower in flat 21) + S02 (late arrival at Studio 11), mapped by hand from
 * situations.json events to domain commands. No LLM: the GuestCase inputs below are what the
 * extraction step would produce from the conversations in conversations.json.
 *
 * Live tree: the building incident (front building, Property Management Berlin) has one live
 * child case per guest. Sarah's own report is her child case; Daniel, arriving tonight, gets a
 * proactive child case. Guest Communication owns both children and hands them over at shift
 * ends (HOW_WE_WORK §11.6); Property Management hands the building-management calls to Guest
 * Communication (HOW_WE_WORK §11.4: Guest Communication calls and logs every call).
 */

import { detectLowLockBatteries } from '../../src/detectors/lock-battery.js';
import type { Case } from '../../src/domain/case.js';
import type { Actor } from '../../src/domain/common.js';
import type { GuestCaseInputDraft } from '../../src/domain/guest-case.js';
import { type GuestView, toGuestView } from '../../src/guest-view/project.js';
import type { SituationHandler } from '../../src/simulation/harness.js';
import { tomas } from '../actors.js';
import { bot, lena, marek, must, sophie, system, type TestWorld } from '../fixtures.js';

export const SARAH = 'rsv-03585cf0370c';
export const DANIEL = 'rsv-198d6c3f0eda';
export const ANNA = 'rsv-3eeb36b503f1';
const HV_BRANDL = { kind: 'building_management', name: 'HV Brandl' } as const;

export const sarahReport = (): GuestCaseInputDraft => ({
  schemaVersion: 1,
  extractionId: 'S04-sarah-0910',
  conversationId: '290d5833-b129-460f-a3b2-d07888a8a188',
  reservationId: SARAH,
  reportedAt: '2026-11-28T08:15:00+01:00',
  language: 'en',
  category: 'heating_hot_water',
  title: 'Shower ice cold and radiators cold',
  summary: 'No hot water since the morning; let it run 5 minutes; radiators are cold too.',
  suggestedPriority: 'high',
  symptoms: ['no hot water', 'radiators cold'],
  selfHelpTried: ['let the water run for 5 minutes'],
  confidence: 0.92,
});

export const annaReport = (): GuestCaseInputDraft => ({
  schemaVersion: 1,
  extractionId: 'S01-anna-0831',
  conversationId: 'fe0122b6-b3de-4b19-aa88-2d79eaf3f62f',
  reservationId: ANNA,
  reportedAt: '2026-11-28T07:48:00+01:00',
  language: 'en',
  category: 'heating_hot_water',
  title: 'No heating, no hot water, boiler F.28',
  summary: 'Gas boiler shows F.28, reset helped briefly. 15 degrees, 2-year-old son.',
  suggestedPriority: 'high',
  vulnerableGuests: true,
  confidence: 0.95,
});

export interface S04S02State {
  sarahCaseId: string;
  incidentId: string;
  danielChildId: string;
  contactBmTaskId: string;
  lockCaseId: string;
  annaCaseId: string;
  escalateAnnaError: string | null;
  views: Record<string, GuestView | null>;
  snapshots: Record<string, Case>;
}

const at = (local: string) => `2026-11-28T${local}:00+01:00`;

export const setupS04S02 = async (world: TestWorld): Promise<S04S02State> => {
  const { service } = world;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input));
  const sarah = must(await service.openFromGuestCase(sarahReport(), bot)).case;
  // HOW_WE_WORK §11.2: Guest Communication works out it is the building (shared central heating).
  const link = must(await service.escalateToBuildingIncident(sarah.id, lena));
  const incident = link.incident;
  const danielChildId = link.proactiveChildIds[0];
  if (!danielChildId) throw new Error('expected a proactive child case for Daniel');
  // Ownership: the PM on call takes the incident, Guest Communication takes Sarah's case.
  await exec({ type: 'ClaimTicket', caseId: incident.id, actor: sophie, ticketId: incident.id });
  await exec({ type: 'ClaimTicket', caseId: sarah.id, actor: lena, ticketId: sarah.id });
  // The plan was in the mailbox all along (emails.json, 27.11 18:47, forwarded by the owner).
  await exec({
    type: 'RecordExternalReport',
    caseId: incident.id,
    actor: lena,
    party: HV_BRANDL,
    outcome: { kind: 'plan', eta: new Date(at('16:00')).toISOString(), etaPrecision: 'time' },
    text: 'Mailbox: circulation pump of the front building central heating replaced Sat 08:00 to about 16:00.',
  });
  // Each guest is told on their own child case.
  await exec({
    type: 'RecordGuestNotified',
    caseId: sarah.id,
    actor: bot,
    reservationId: SARAH,
    kind: 'first_response',
    channel: 'chat',
  });
  await exec({
    type: 'RecordGuestNotified',
    caseId: danielChildId,
    actor: bot,
    reservationId: DANIEL,
    kind: 'warning',
    channel: 'chat',
  });
  const danielChild = (await service.get(danielChildId)) as Case;
  const warnTask = danielChild.subtickets.find((t) => t.kind === 'contact_guest');
  await exec({
    type: 'CompleteSubticket',
    caseId: danielChildId,
    actor: lena,
    subticketId: warnTask?.id ?? '',
    outcome: 'Warned by chat before arrival',
  });
  const [lockProposal] = detectLowLockBatteries(service.data, world.clock.now(), service.config);
  if (!lockProposal) throw new Error('expected the lock battery detector to fire for Studio 11');
  const lockCase = must(await service.openProactive(lockProposal)).case;

  // S01 is the same property and also "no heating", but the back building has own boilers.
  const anna = must(await service.openFromGuestCase(annaReport(), bot)).case;
  const escalated = await service.escalateToBuildingIncident(anna.id, lena);
  const contactBm = incident.subtickets.find((t) => t.kind === 'contact_building_management');
  return {
    sarahCaseId: sarah.id,
    incidentId: incident.id,
    danielChildId,
    contactBmTaskId: contactBm?.id ?? '',
    lockCaseId: lockCase.id,
    annaCaseId: anna.id,
    escalateAnnaError: escalated.ok ? null : escalated.error.code,
    views: {},
    snapshots: {},
  };
};

export const viewsOf = async (
  world: TestWorld,
  s: S04S02State,
): Promise<Record<string, GuestView | null>> => {
  const sarahCase = (await world.service.get(s.sarahCaseId)) as Case;
  const danielChild = (await world.service.get(s.danielChildId)) as Case;
  return {
    sarah: toGuestView(sarahCase, SARAH, { data: world.service.data }),
    daniel: toGuestView(danielChild, DANIEL, { data: world.service.data }),
  };
};

/** The guest's own child case under the incident. */
const childFor = (s: S04S02State, reservationId: string): string =>
  reservationId === SARAH ? s.sarahCaseId : s.danielChildId;

/** Every ticket (Sarah's case, the building-management calls) a person hands over at shift end. */
const shiftTickets = (s: S04S02State) =>
  [
    { caseId: s.sarahCaseId, ticketId: s.sarahCaseId },
    { caseId: s.incidentId, ticketId: s.contactBmTaskId },
  ] as const;

export const handlersS04S02 = (
  world: TestWorld,
  s: S04S02State,
): Record<string, SituationHandler> => {
  const { service } = world;
  const note = async (caseId: string, text: string, actor = system): Promise<void> => {
    must(await service.execute({ type: 'AddInternalNote', caseId, actor, text }));
  };
  const notify = async (reservationId: string, kind: 'update' | 'warning'): Promise<void> => {
    must(
      await service.execute({
        type: 'RecordGuestNotified',
        caseId: childFor(s, reservationId),
        actor: bot,
        reservationId,
        kind,
        channel: 'chat',
      }),
    );
  };
  return {
    'S04 2026-11-28T10:40': async () => notify(SARAH, 'update'),
    'S04 2026-11-28T11:00': async () => {
      await note(
        s.incidentId,
        'Boiler room locked; staircase notice: work on the central heating today.',
        sophie,
      );
      must(
        await service.execute({
          type: 'RecordExternalReport',
          caseId: s.incidentId,
          actor: sophie,
          party: HV_BRANDL,
          outcome: { kind: 'info' },
          text: 'Notice in the staircase confirms planned central heating work.',
        }),
      );
      // HOW_WE_WORK §11.4: Guest Communication calls the emergency line and logs every call.
      must(
        await service.execute({
          type: 'HandOverTicket',
          caseId: s.incidentId,
          actor: sophie,
          ticketId: s.contactBmTaskId,
          toTeam: 'guest_comm_de_at',
          reason:
            'Nothing to do on site (boiler room locked). GC calls the emergency line and logs every call (HOW_WE_WORK §11.4).',
        }),
      );
      must(
        await service.execute({
          type: 'AcceptHandover',
          caseId: s.incidentId,
          actor: lena,
          ticketId: s.contactBmTaskId,
        }),
      );
    },
    'S04 2026-11-28T16:10': async () => {
      must(
        await service.execute({
          type: 'RecordExternalReport',
          caseId: s.incidentId,
          actor: tomas,
          party: HV_BRANDL,
          outcome: {
            kind: 'plan',
            eta: new Date('2026-11-30T08:00:00+01:00').toISOString(),
            etaPrecision: 'day',
          },
          text: 'New staircase notice (reported by guest): heating works again only on Monday.',
        }),
      );
      await notify(SARAH, 'update');
      Object.assign(
        s.views,
        Object.fromEntries(
          Object.entries(await viewsOf(world, s)).map(([k, v]) => [`${k}@16:10`, v]),
        ),
      );
    },
    'S04 2026-11-28T16:30': async () => {
      must(
        await service.execute({
          type: 'RecordExternalReport',
          caseId: s.incidentId,
          actor: tomas,
          party: HV_BRANDL,
          outcome: { kind: 'no_answer' },
          text: 'Weekend recording: call back Monday. Emergency number of a heating company given.',
        }),
      );
    },
    'S04 2026-11-28T23:40': async () =>
      note(s.danielChildId, 'Guest of Studio 11 arriving now (S02).'),
    'S02 2026-11-28T18:30': async () => {
      must(
        await service.execute({
          type: 'ChangePriority',
          caseId: s.lockCaseId,
          actor: system,
          priority: 'urgent',
          reason: 'Battery critical (5%) and arrival tonight',
        }),
      );
      await note(s.lockCaseId, 'Device event: battery critical (5%).');
    },
    'S02 2026-11-28T22:10': async () => {
      await note(s.lockCaseId, 'Guest: flight delayed, arriving around 23:40.', bot);
      await notify(DANIEL, 'warning');
    },
    'S02 2026-11-28T23:41': async () =>
      note(s.lockCaseId, 'Courtyard gate opened with the guest code.'),
    'S02 2026-11-28T23:44': async () =>
      note(s.lockCaseId, 'Front building door opened with the guest code.'),
    'S02 2026-11-28T23:46': async () =>
      note(s.lockCaseId, 'Keypad Lindenhof 11: code entered, lock not reachable.'),
    'S02 2026-11-28T23:47': async () => {
      must(
        await service.execute({
          type: 'ProposeAction',
          caseId: s.lockCaseId,
          actor: bot,
          actionType: 'send_backup_key_code',
          params: { reservationId: DANIEL },
          reason: 'Keypad blinks red: lock not reachable (battery). Guest in the staircase.',
        }),
      );
    },
    'S02 2026-11-28T23:52': async () => {
      const lock = (await service.get(s.lockCaseId)) as Case;
      const action = lock.actions.find((a) => a.type === 'send_backup_key_code');
      if (!action) throw new Error('backup code action missing');
      // The night phone (Marek) approves with one tap; the bot then sends it (approvedBy Marek).
      must(
        await service.execute({
          type: 'ApproveAction',
          caseId: s.lockCaseId,
          actor: marek,
          actionId: action.id,
        }),
      );
      must(
        await service.execute({
          type: 'ExecuteAction',
          caseId: s.lockCaseId,
          actor: bot,
          actionId: action.id,
          result: 'Backup key box location sent after checking the conflict note',
        }),
      );
    },
    'S02 2026-11-28T23:58': async () => note(s.lockCaseId, 'Guest phone at 8% battery.', bot),
    'S02 2026-11-29T00:15': async () =>
      note(s.lockCaseId, 'Guest found the key box in the bike room and asks for the code.', bot),
    'S02 2026-11-29T00:40': async () => {
      await note(
        s.lockCaseId,
        'Guest is inside via the backup key. Lock batteries still to be replaced.',
        bot,
      );
      await note(s.danielChildId, 'Guest inside: very cold, no hot water (as warned).', bot);
      await notify(DANIEL, 'update');
    },
  };
};

/** Shift ends (people.json): Lena 15:00 → Tomás; Tomás 23:00 → the night phone (Marek). */
export const checkpointsS04S02 = (
  world: TestWorld,
  s: S04S02State,
): Record<string, () => Promise<void>> => {
  const { service } = world;
  const handOver = async (from: Actor, toAssignee: string | undefined, reason: string) => {
    for (const t of shiftTickets(s)) {
      must(
        await service.execute({
          type: 'HandOverTicket',
          caseId: t.caseId,
          actor: from,
          ticketId: t.ticketId,
          toTeam: 'guest_comm_de_at',
          ...(toAssignee ? { toAssignee } : {}),
          reason,
        }),
      );
    }
  };
  const accept = async (by: Actor) => {
    for (const t of shiftTickets(s)) {
      must(
        await service.execute({
          type: 'AcceptHandover',
          caseId: t.caseId,
          actor: by,
          ticketId: t.ticketId,
        }),
      );
    }
  };
  const snap = async (label: string) => {
    s.snapshots[label] = (await service.get(s.sarahCaseId)) as Case;
  };
  return {
    '2026-11-28T14:35:00+01:00': async () => snap('sarah@14:35'),
    '2026-11-28T14:50:00+01:00': async () => {
      await handOver(
        lena,
        'tomas.ribeiro',
        'Early shift ends 15:00; contained, waiting for HV Brandl',
      );
      await snap('sarah@14:50');
    },
    '2026-11-28T15:00:00+01:00': async () => accept(tomas),
    '2026-11-28T22:45:00+01:00': async () =>
      handOver(tomas, undefined, 'Late shift ends 23:00; open, waiting for HV Brandl until Monday'),
    '2026-11-28T23:05:00+01:00': async () => {
      await snap('sarah@23:05');
      await accept(marek);
    },
  };
};

export const ENABLED_S04_S02 = [
  'S04 2026-11-28T11:00',
  'S04 2026-11-28T16:30',
  'S02 2026-11-29T00:15',
  'S02 2026-11-29T00:40',
];
