/**
 * S05 · Five friends arrive by car (Kanalblick Loft). The broken washing machine is found
 * before arrival; a cleaning job set to "Finished" is not proof the flat is clean.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { detectOutOfOrderEquipment } from '../../src/detectors/out-of-order.js';
import type { Case } from '../../src/domain/case.js';
import { replaySituations } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, lena, makeWorld, must, system, type TestWorld } from '../fixtures.js';

const CARLOS = 'rsv-7d4f21c4d58c';
const LOFT = 'unt-01c572fed84c';
const DEPARTURE_CLEAN = 31295767;

describe('Scenario S05: detected ahead of time, and reopen when "finished" is not clean', () => {
  let world: TestWorld;
  let washerId: string;
  let cleaningId: string;
  let parkingId = '';
  const snap: Record<string, Case> = {};

  beforeAll(async () => {
    world = await makeWorld();
    const exec = async (input: Parameters<typeof world.service.execute>[0]) =>
      must(await world.service.execute(input)).case;
    const [washer] = detectOutOfOrderEquipment({
      data: world.service.data,
      jobs: world.plan.snapshot(),
      now: world.clock.now(),
      config: world.service.config,
    });
    washerId = must(await world.service.openProactive(washer as NonNullable<typeof washer>)).case
      .id;
    await exec({
      type: 'RecordGuestNotified',
      caseId: washerId,
      actor: lena,
      reservationId: CARLOS,
      kind: 'warning',
      channel: 'chat',
    });
    snap.washer = (await world.service.get(washerId)) as Case;

    await replaySituations({
      data: world.service.data,
      situationIds: ['S05'],
      clock: world.clock,
      tick: () => world.service.tickAll(),
      handlers: {
        'S05 2026-11-28T11:30': async () => {
          cleaningId = must(
            await world.service.openProactive({
              detector: 'partner_report',
              dedupeKey: 'S05-cleaner-1130',
              title: 'Kanalblick Loft: cleaner arrived, previous guests still inside',
              category: 'cleaning',
              priority: 'high',
              scope: 'unit',
              unitIds: [LOFT],
              buildingId: 'bld-51c890fc63a9',
              propertyId: 'prp-2907a8a99479',
              affectedReservations: [
                { reservationId: CARLOS, unitId: LOFT, relation: 'arriving', language: 'es' },
              ],
              owningTeam: 'guest_comm_de_at',
              guestVisibility: 'after_notice',
              isBuildingEmergency: false,
              subtickets: [
                {
                  kind: 'check_on_site',
                  owningTeam: 'guest_comm_de_at',
                  description: 'Make sure the loft is clean for 5 guests before the 15:00 arrival.',
                  jobId: DEPARTURE_CLEAN,
                },
              ],
              warnings: [],
              notes: [
                'Unit notes: 5 guests = 5 towel sets, sofa bed made only if more than 4 guests.',
              ],
              waitingReason: 'cleaning',
              expectedResolutionAt: null,
            }),
          ).case.id;
        },
        'S05 2026-11-28T12:30': async () =>
          void (await exec({
            type: 'AddInternalNote',
            caseId: cleaningId,
            actor: system,
            text: 'Previous guests left at 12:30 (check-out was 11:00).',
          })),
        'S05 2026-11-28T13:20': async () => {
          must(await world.service.markJobFinished(DEPARTURE_CLEAN, 'Checklist: all items ticked'));
          snap.finished = (await world.service.get(cleaningId)) as Case;
        },
        'S05 2026-11-28T15:12': async () => {
          parkingId = must(
            await world.service.openFromGuestCase(
              {
                schemaVersion: 1,
                extractionId: 'S05-1512',
                conversationId: '1e2de511-150a-400c-abf6-6657f77a0710',
                reservationId: CARLOS,
                reportedAt: '2026-11-28T15:12:00+01:00',
                language: 'es',
                category: 'parking',
                title: 'Garage remote is inside the flat',
                summary: 'At the garage on Kanalgasse; the remote is in the kitchen drawer.',
                suggestedPriority: 'high',
                confidence: 0.9,
              },
              bot,
            ),
          ).case.id;
        },
        'S05 2026-11-28T15:30': async () => {
          await exec({
            type: 'GuestReportsStillBroken',
            caseId: cleaningId,
            actor: { source: 'guest', reservationId: CARLOS },
            reservationId: CARLOS,
            text: 'Full trash bag, beds in room 2 not made, 3 towels for 5, sofa bed not made',
          });
          const p = await exec({
            type: 'ProposeAction',
            caseId: cleaningId,
            actor: bot,
            actionType: 'create_job',
            params: {
              jobType: 'extra_cleaning',
              name: 'Cleaner back: trash, beds, 5 towel sets, sofa bed',
              reservationId: CARLOS,
              scheduledDate: '2026-11-28',
              scheduledTime: '16:30',
              dueDate: '2026-11-28',
            },
            reason: 'Guests found the flat not ready after the job was set to finished',
          });
          await exec({
            type: 'ExecuteAction',
            proof: executionProof(system),
            caseId: cleaningId,
            actor: system,
            actionId: p.actions.at(-1)?.id ?? '',
          });
          snap.reopened = (await world.service.get(cleaningId)) as Case;
        },
        'S05 2026-11-28T15:48': async () =>
          void (await exec({
            type: 'AddInternalNote',
            caseId: washerId,
            actor: bot,
            text: 'Guest found the "defekt" note; was warned at 10:00.',
          })),
        'S05 2026-11-28T16:30': async () =>
          void (await exec({
            type: 'OpenSubticket',
            caseId: washerId,
            actor: lena,
            subticket: {
              kind: 'contact_guest',
              owningTeam: 'guest_comm_de_at',
              description: 'Match tomorrow 13:00: find a laundromat or service for the kits.',
            },
          })),
        'S05 2026-11-30T11:00': async () => {
          const p = await exec({
            type: 'ProposeAction',
            caseId: parkingId,
            actor: lena,
            actionType: 'refund',
            amountEur: 60,
            params: {},
            reason: 'Garage never used: 4 nights × 15 EUR',
          });
          const id = p.actions.at(-1)?.id ?? '';
          await exec({ type: 'ApproveAction', caseId: parkingId, actor: lena, actionId: id });
          await exec({
            type: 'ExecuteAction',
            proof: executionProof(lena),
            caseId: parkingId,
            actor: lena,
            actionId: id,
          });
        },
        'S05 2026-12-01T00:00': async () =>
          void (await exec({
            type: 'AddInternalNote',
            caseId: parkingId,
            actor: system,
            text: 'Building door code changed to the December code (emails.json 27.11).',
          })),
      },
    });
  });

  it('the out_of_order washing machine was detected ahead of time, before the guest found the note', () => {
    expect(snap.washer?.createdAt).toBe('2026-11-28T09:00:00.000Z');
    expect(snap.washer?.priority).toBe('high');
    expect(snap.washer?.linkedJobIds).toContain(31143390);
    expect(snap.washer?.affectedReservations.map((r) => r.reservationId)).toContain(CARLOS);
  });

  it('a cleaning job set to finished only reports the fix; the guest finding problems reopens the case', async () => {
    expect(snap.finished?.status).toBe('fix_reported');
    expect(snap.finished?.fix.confirmedAt).toBeNull();
    expect(snap.reopened?.status).toBe('in_progress');
    const history = await world.service.history(cleaningId);
    expect(history.map((e) => e.type)).toContain('CaseReopened');
    const created = (await world.plan.history()).find((e) => e.type === 'JobCreated');
    expect(created?.type === 'JobCreated' && created.job).toMatchObject({
      type: 'extra_cleaning',
      unitId: LOFT,
      reservationId: CARLOS,
    });
    expect(snap.reopened?.linkedJobIds).toContain(
      created?.type === 'JobCreated' ? created.job.jobId : -1,
    );
  });

  it('a refund alone does not close the parking case', async () => {
    const parking = (await world.service.get(parkingId)) as Case;
    expect(parking.actions[0]?.state).toBe('executed');
    expect(parking.status).not.toBe('closed');
  });
});
