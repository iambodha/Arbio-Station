import { beforeAll, describe, expect, it } from 'vitest';
import type { Case } from '../../src/domain/case.js';
import { replaySituations } from '../../src/simulation/harness.js';
import { executionProof } from '../execution-proof.js';
import { bot, lena, makeWorld, must, type TestWorld } from '../fixtures.js';
import {
  BERGER,
  CLEANING_JOB,
  checkpointsS06,
  ENABLED_S06,
  HOFFMANN,
  handlersS06,
  type S06State,
  setupS06,
} from './s06.mapping.js';

describe('Scenario S06: late check-out vs. same-day arrival, and a separate safety case', () => {
  let world: TestWorld;
  let s: S06State;
  let skipped: readonly string[];

  beforeAll(async () => {
    world = await makeWorld();
    s = await setupS06(world);
    const report = await replaySituations({
      data: world.service.data,
      situationIds: ['S06'],
      clock: world.clock,
      handlers: handlersS06(world, s),
      checkpoints: checkpointsS06(world, s),
      enable: ENABLED_S06,
      tick: () => world.service.tickAll(),
    });
    expect(report.unmapped).toEqual([]);
    skipped = report.skippedConditional.map((e) => e.key);
  });

  it('13:00 does not fit the same-day arrival: human_only, so the bot cannot even propose it, and 12:00 is suggested', () => {
    expect(s.botLateDenialReason).toContain('human_only');
    expect(s.botLateDenialReason).toContain('Latest check-out that adds no delay: 12:00');
    const late = s.snapshots['late@10:20'] as Case;
    const action = late.actions.at(-1);
    expect(action).toMatchObject({
      type: 'approve_late_checkout',
      tier: 'one_tap',
      requiredApprover: { kind: 'team', team: 'guest_comm_de_at' },
    });
  });

  it('the cleaner delay is recorded on the case and the check-out and cleaning stay together at 12:00', async () => {
    const late = (await world.service.get(s.lateId)) as Case;
    expect(late.reservationChanges).toEqual([
      { kind: 'late_checkout', reservationId: HOFFMANN, newCheckOutTime: '12:00' },
    ]);
    const job = await world.service.jobPlan.get(CLEANING_JOB);
    expect(job).toMatchObject({ scheduledDate: '2026-11-28', scheduledTime: '12:00' });
    const history = await world.service.history(s.lateId);
    expect(
      history.some(
        (e) =>
          e.type === 'JobChangeRecorded' &&
          e.payload.change === 'delayed' &&
          e.payload.jobId === CLEANING_JOB,
      ),
    ).toBe(true);
  });

  it('the delay and the same-day arrival create a visible conflict task on a separate cleaning-readiness case', () => {
    const berger = s.snapshots['berger@10:20'] as Case;
    const task = berger.subtickets.find((t) => t.kind === 'resolve_cleaning_conflict');
    expect(task?.owningTeam).toBe('guest_comm_de_at');
    expect(task?.externalParty).toEqual({ kind: 'cleaning_partner', name: 'Sauber & Co Wien' });
    expect(task?.description).toContain('~213 min (median_of_past_jobs, n=4)');
    // 12:00 + 213 min = 15:33 → honest ready time 15:45 (rounded up to the quarter hour)
    expect(berger.expectedResolutionAt).toBe('2026-11-28T14:45:00.000Z');
    expect(berger.waitingReason).toBe('cleaning');
  });

  it("the arriving guest's view gives an honest ready time plus the luggage tip, in German", () => {
    const view = s.views['berger@10:45'];
    expect(view?.language).toBe('de');
    expect(view?.headline).toBe(
      'Ihre Wohnung ist voraussichtlich am Samstag, 28. November um 15:45 fertig.',
    );
    expect(view?.tips).toEqual([
      'In unseren Wiener Häusern gibt es keine Gepäckaufbewahrung. Am Wiener Hauptbahnhof gibt es Schließfächer und eine Gepäckaufbewahrung, geöffnet von 6:00 bis 22:00 Uhr.',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/Hoffmann|Dario|Sauber|Mirela|EUR|213/);
  });

  it('the smoke detector is a separate unit-scope safety case and is fixed before the arrival', () => {
    const smoke = s.snapshots['smoke@14:30'] as Case;
    expect(smoke.id).not.toBe(s.lateId);
    expect(smoke).toMatchObject({ category: 'safety', scope: 'unit', priority: 'urgent' });
    expect(smoke.affectedReservations.map((r) => [r.reservationId, r.relation])).toEqual([
      [HOFFMANN, 'reporter'],
      [BERGER, 'arriving'],
    ]);
    expect(smoke.status).toBe('closed');
    expect(s.views['hoffmann@11:20']?.tips[0]).toContain('von der Deckenhalterung abdrehen');
    expect(skipped).toEqual(['S06 2026-11-28T15:30']);
  });

  it('alternative: a person approves 13:00 anyway; the cleaning moves with the check-out and the ready time moves too', async () => {
    const alt = await makeWorld();
    const st = await setupS06(alt);
    must(
      await alt.service.rescheduleJob(
        CLEANING_JOB,
        { scheduledDate: '2026-11-28', scheduledTime: '12:00' },
        'Dario 12:00',
      ),
    );
    const p = must(
      await alt.service.execute({
        type: 'ProposeAction',
        caseId: st.lateId,
        actor: lena,
        actionType: 'approve_late_checkout',
        params: { reservationId: HOFFMANN, newCheckOutTime: '13:00' },
        reason: 'Family with small kids, train 14:30',
      }),
    ).case;
    const action = p.actions.at(-1);
    expect(action?.tier).toBe('human_only');
    expect(action?.policyNotes.join(' ')).toContain('Suggested instead: check-out at 12:00');
    must(
      await alt.service.execute({
        type: 'ApproveAction',
        caseId: st.lateId,
        actor: lena,
        actionId: action?.id ?? '',
      }),
    );
    expect(
      must(
        await alt.service.execute({
          type: 'ExecuteAction',
          proof: executionProof(bot),
          caseId: st.lateId,
          actor: bot,
          actionId: action?.id ?? '',
        }),
      ).events[0],
    ).toMatchObject({
      type: 'PolicyEvaluated',
      payload: { allowed: false, rule: 'bot_cannot_execute_human_only' },
    });
    must(
      await alt.service.execute({
        type: 'ExecuteAction',
        proof: executionProof(lena),
        caseId: st.lateId,
        actor: lena,
        actionId: action?.id ?? '',
      }),
    );
    expect(await alt.service.jobPlan.get(CLEANING_JOB)).toMatchObject({ scheduledTime: '13:00' });
    const berger = (await alt.service.list())
      .filter(
        (c) => c.origin.detector === 'cleaning_conflict' && c.refs.reservationIds.includes(BERGER),
      )
      .sort((a, b) =>
        (b.expectedResolutionAt ?? '').localeCompare(a.expectedResolutionAt ?? ''),
      )[0] as Case;
    expect(berger.id).not.toBe(st.bergerId);
    expect(berger.expectedResolutionAt).toBe('2026-11-28T15:45:00.000Z'); // 13:00 + 213 min → 16:45
  });
});
