/**
 * S06 · Stay longer, come earlier (Hofgarten Top 7, Vienna). Hand mapping.
 * Hoffmann (rsv-20f03ee86992) leaves today and asks for 13:00; Berger (rsv-a461f8854adb)
 * arrives today and asks for 09:00; the smoke detector in the kids room beeps (end of life).
 */
import type { Case } from '../../src/domain/case.js';
import type { GuestCaseInputDraft } from '../../src/domain/guest-case.js';
import { type GuestView, toGuestView } from '../../src/guest-view/project.js';
import type { SituationHandler } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, katharina, lena, must, system, type TestWorld } from '../fixtures.js';

export const HOFFMANN = 'rsv-20f03ee86992';
export const BERGER = 'rsv-a461f8854adb';
export const CLEANING_JOB = 31961140;
const SAUBER = { kind: 'cleaning_partner', name: 'Sauber & Co Wien' } as const;

const gc = (
  patch: Partial<GuestCaseInputDraft> & Pick<GuestCaseInputDraft, 'extractionId'>,
): GuestCaseInputDraft => ({
  schemaVersion: 1,
  conversationId: 'be5d2c5a-1e5b-41fc-acc8-6c0e6b1fb948',
  reservationId: HOFFMANN,
  reportedAt: '2026-11-28T08:40:00+01:00',
  language: 'de',
  category: 'stay_change',
  title: 'Late check-out until 13:00',
  summary: 'Train at 14:30; asks to stay until 13:00.',
  suggestedPriority: 'high',
  confidence: 0.9,
  ...patch,
});

export interface S06State {
  lateId: string;
  smokeId: string;
  bergerId: string;
  botLateDenialReason: string | null;
  views: Record<string, GuestView | null>;
  snapshots: Record<string, Case>;
}

export const setupS06 = async (world: TestWorld): Promise<S06State> => {
  const { service } = world;
  const late = must(
    await service.openFromGuestCase(
      gc({
        extractionId: 'S06-late-0840',
        guestRequests: [{ kind: 'late_checkout', requestedTime: '13:00' }],
      }),
      bot,
    ),
  ).case;
  const smoke = must(
    await service.openFromGuestCase(
      gc({
        extractionId: 'S06-smoke-0312',
        reportedAt: '2026-11-28T03:12:00+01:00',
        category: 'safety',
        title: 'Smoke detector in kids room beeps every few seconds',
        summary: 'Children cannot sleep; wrapped it in a towel.',
        suggestedPriority: 'medium',
        vulnerableGuests: true,
      }),
      bot,
    ),
  ).case;
  const berger = must(
    await service.openFromGuestCase(
      gc({
        extractionId: 'S06-berger-0755',
        conversationId: 'a9cd0cd9-ad52-468d-ae9d-03079cafa8b3',
        reservationId: BERGER,
        reportedAt: '2026-11-28T07:55:00+01:00',
        title: 'Early check-in at 09:00',
        summary: 'Night train with a 4-year-old and a dog; waiting in a café at the main station.',
        guestRequests: [{ kind: 'early_checkin', requestedTime: '09:00' }],
        vulnerableGuests: true,
      }),
      bot,
    ),
  ).case;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input));
  // The smoke detector is a safety case for this flat: the next guest (a child) sleeps there tonight.
  await exec({
    type: 'LinkReservation',
    caseId: smoke.id,
    actor: bot,
    reservationId: BERGER,
    relation: 'arriving',
    reason: 'Next guest sleeps in the same room tonight',
  });
  await exec({
    type: 'OpenSubticket',
    caseId: smoke.id,
    actor: lena,
    subticket: {
      kind: 'replace_equipment',
      owningTeam: 'property_management_at',
      description:
        'End-of-life smoke detector in the kids room: bring a spare from the Vienna office and replace it before the 15:00 arrival (knowledge kne-43feb2ed2cf0).',
      dueAt: new Date('2026-11-28T15:00:00+01:00').toISOString(),
    },
  });
  for (const id of [late.id, smoke.id, berger.id]) {
    await exec({
      type: 'ChangeStatus',
      caseId: id,
      actor: lena,
      to: 'in_progress',
      reason: 'Checking with the cleaning partner',
    });
  }
  return {
    lateId: late.id,
    smokeId: smoke.id,
    bergerId: berger.id,
    botLateDenialReason: null,
    views: {},
    snapshots: {},
  };
};

export const handlersS06 = (world: TestWorld, s: S06State): Record<string, SituationHandler> => {
  const { service } = world;
  const exec = async (input: Parameters<typeof service.execute>[0]) =>
    must(await service.execute(input));
  const readinessCase = async () =>
    (await service.list())
      .filter(
        (c) =>
          c.origin.detector === 'cleaning_conflict' &&
          c.refs.reservationIds.includes(BERGER) &&
          c.expectedResolutionAt,
      )
      .sort((a, b) =>
        (b.expectedResolutionAt ?? '').localeCompare(a.expectedResolutionAt ?? ''),
      )[0];
  const snapshot = async (name: string) => {
    for (const [key, id, rsv] of [
      ['berger', s.bergerId, BERGER],
      ['hoffmann', s.smokeId, HOFFMANN],
    ] as const) {
      const c = (
        key === 'berger'
          ? ((await readinessCase()) ?? (await service.get(id)))
          : await service.get(id)
      ) as Case;
      s.snapshots[`${key}@${name}`] = c;
      s.views[`${key}@${name}`] = toGuestView(c, rsv, { data: service.data });
    }
  };
  return {
    'S06 2026-11-28T10:15': async () => {
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.lateId,
        actor: lena,
        reservationId: HOFFMANN,
        kind: 'update',
        channel: 'chat',
      });
    },
    'S06 2026-11-28T10:20': async () => {
      // Sauber & Co: Dario can start Top 7 only at 12:00 instead of 11:00.
      must(
        await service.rescheduleJob(
          CLEANING_JOB,
          { scheduledDate: '2026-11-28', scheduledTime: '12:00' },
          'Sauber & Co: Dario can start only at 12:00',
        ),
      );
      // The bot tries the requested 13:00: it does not fit the same-day arrival → human_only → bot denied.
      const tried = await exec({
        type: 'ProposeAction',
        caseId: s.lateId,
        actor: bot,
        actionType: 'approve_late_checkout',
        params: { reservationId: HOFFMANN, newCheckOutTime: '13:00' },
        reason: 'Guest asks for 13:00',
      });
      const denial = tried.events.find((e) => e.type === 'PolicyEvaluated');
      s.botLateDenialReason = denial?.type === 'PolicyEvaluated' ? denial.payload.reason : null;
      // It proposes the latest check-out that still fits instead: 12:00, one tap.
      const proposed = await exec({
        type: 'ProposeAction',
        caseId: s.lateId,
        actor: bot,
        actionType: 'approve_late_checkout',
        params: { reservationId: HOFFMANN, newCheckOutTime: '12:00' },
        reason: '13:00 does not fit the next arrival; 12:00 adds no delay',
      });
      const action = proposed.case.actions.at(-1);
      s.snapshots['late@10:20'] = proposed.case;
      await exec({
        type: 'ApproveAction',
        caseId: s.lateId,
        actor: lena,
        actionId: action?.id ?? '',
      });
      await exec({
        type: 'ExecuteAction',
        proof: executionProof(lena),
        caseId: s.lateId,
        actor: lena,
        actionId: action?.id ?? '',
        result: 'Payment link sent',
      });
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.lateId,
        actor: lena,
        reservationId: HOFFMANN,
        kind: 'offer',
        channel: 'chat',
      });
      await snapshot('10:20');
    },
    'S06 2026-11-28T10:45': async () => {
      const readiness = await readinessCase();
      if (!readiness) throw new Error('Expected separate cleaning-readiness problem');
      await exec({
        type: 'RecordGuestNotified',
        caseId: readiness.id,
        actor: lena,
        reservationId: BERGER,
        kind: 'update',
        channel: 'chat',
      });
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.bergerId,
        actor: lena,
        reservationId: BERGER,
        kind: 'update',
        channel: 'chat',
      });
      await snapshot('10:45');
    },
    'S06 2026-11-28T11:20': async () => {
      const tip = await exec({
        type: 'ProposeAction',
        caseId: s.smokeId,
        actor: bot,
        actionType: 'share_self_help_tip',
        params: { tip: 'smoke_detector_hofgarten' },
        reason: 'Battery cannot be removed; twist off the mount',
      });
      await exec({
        type: 'ExecuteAction',
        proof: executionProof(system),
        caseId: s.smokeId,
        actor: system,
        actionId: tip.case.actions.at(-1)?.id ?? '',
      });
      await exec({
        type: 'RecordGuestNotified',
        caseId: s.smokeId,
        actor: bot,
        reservationId: HOFFMANN,
        kind: 'update',
        channel: 'chat',
      });
      await snapshot('11:20');
    },
    'S06 2026-11-28T12:05': async () => {
      await exec({
        type: 'RecordExternalReport',
        caseId: s.smokeId,
        actor: system,
        party: { kind: 'cleaning_partner', name: 'Dario Lukić' },
        outcome: { kind: 'no_fix_possible' },
        text: 'Cleaner reports the smoke detector in the kids room is beeping. He has no spare one.',
      });
    },
  };
};

/** Katharina (PM Vienna lead, on call) replaces the detector before the arrival. */
export const checkpointsS06 = (
  world: TestWorld,
  s: S06State,
): Record<string, () => Promise<void>> => ({
  '2026-11-28T14:30:00+01:00': async () => {
    const { service } = world;
    const exec = async (input: Parameters<typeof service.execute>[0]) =>
      must(await service.execute(input));
    const smoke = (await service.get(s.smokeId)) as Case;
    const task = smoke.subtickets.find((t) => t.kind === 'replace_equipment');
    await exec({
      type: 'CompleteSubticket',
      caseId: s.smokeId,
      actor: katharina,
      subticketId: task?.id ?? '',
      outcome: 'New detector fitted',
    });
    await exec({
      type: 'ConfirmFix',
      caseId: s.smokeId,
      actor: katharina,
      note: 'Spare Ei Electronics detector fitted and tested.',
    });
    await exec({
      type: 'RecordGuestNotified',
      caseId: s.smokeId,
      actor: lena,
      reservationId: HOFFMANN,
      kind: 'resolution',
      channel: 'email',
    });
    s.snapshots['smoke@14:30'] = (await service.get(s.smokeId)) as Case;
  },
});

export const ENABLED_S06 = ['S06 2026-11-28T12:05'];
export { SAUBER };
