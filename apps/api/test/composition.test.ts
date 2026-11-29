import type { Case, RequestContext } from '@arbio-station/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TurnInterpretationOutput } from '../src/agent/index.js';
import { operationsOf } from '../src/composition/operations.js';
import {
  type Composition,
  composeCaseCore,
  type ProposalOutcome,
  workerContext,
} from '../src/composition.js';
import { reservations, units } from '../src/db/evidence-schema.js';
import { type FakeResponder, fakeError } from '../src/llm/index.js';
import { scopesFor } from '../src/policy/index.js';
import { dataOf, fakeGateway, planJson } from './agent/plans.js';
import { type ImportedDb, importedDatabase, TENANT, TEST_CIPHER } from './evidence/fixture.js';
import { createTestApp } from './helpers/app.js';

/**
 * End-to-end through the real services: W1 pack import → W2 interpretation (FakeProvider) →
 * W3a correlation → case writes → W2 central planner (FakeProvider) → proposals → W3a policy →
 * the operations table. Only the model is fake.
 */

const NOW = '2026-11-28T09:30:00.000Z';
const S01_RESERVATION = 'rsv-3eeb36b503f1';
const S09_RESERVATION = 'rsv-c3c3c18f9dec';

const TWO_PROBLEMS = 'the heating is broken and the front door lock is blinking red';
const GAS = 'I smell gas near the oven';
const WIFI = 'wifi is back';

const mention = (
  ref: string,
  m: Pick<
    TurnInterpretationOutput['problems'][number],
    'category' | 'object' | 'room' | 'symptom' | 'status' | 'safetyRisk' | 'quote'
  >,
): TurnInterpretationOutput['problems'][number] => ({
  ref,
  since: null,
  vulnerableGuests: false,
  ...m,
});

/** What the fake model "understands" of each guest turn. */
const INTERPRETATIONS: Readonly<Record<string, TurnInterpretationOutput>> = {
  [TWO_PROBLEMS]: {
    problems: [
      mention('p1', {
        category: 'heating_hot_water',
        object: { kind: 'building_system', label: 'heating' },
        room: null,
        symptom: 'not working',
        status: 'reported',
        safetyRisk: false,
        quote: 'the heating is broken',
      }),
      mention('p2', {
        category: 'access',
        object: { kind: 'device', label: 'front door lock' },
        room: 'entrance',
        symptom: 'blinking red',
        status: 'reported',
        safetyRisk: false,
        quote: 'the front door lock is blinking red',
      }),
    ],
    intents: [
      { kind: 'report_problem', problemRef: 'p1', text: 'the heating is broken' },
      { kind: 'report_problem', problemRef: 'p2', text: 'the front door lock is blinking red' },
    ],
    language: 'en',
    urgency: 'high',
  },
  [GAS]: {
    problems: [
      mention('p1', {
        category: 'safety',
        object: { kind: 'equipment', label: 'oven' },
        room: 'kitchen',
        symptom: 'gas smell',
        status: 'reported',
        safetyRisk: true,
        quote: GAS,
      }),
    ],
    intents: [{ kind: 'report_problem', problemRef: 'p1', text: GAS }],
    language: 'en',
    urgency: 'emergency',
  },
  [WIFI]: {
    problems: [
      mention('p1', {
        category: 'internet',
        object: { kind: 'service', label: 'wifi' },
        room: null,
        symptom: 'working again',
        status: 'resolved',
        safetyRisk: false,
        quote: WIFI,
      }),
    ],
    intents: [{ kind: 'report_fixed', problemRef: 'p1', text: WIFI }],
    language: 'en',
    urgency: 'low',
  },
};

/** Two intents per case, chosen to hit every policy verdict. Cites the snapshot's evidence. */
const PLANS: Readonly<Record<string, readonly [string, Record<string, unknown>][]>> = {
  heating_hot_water: [
    ['maintenance.create_work_order', { description: 'Repair the heating' }],
    ['maintenance.dispatch_field_ops', { description: 'Send field operations' }],
  ],
  access: [
    ['locks.resend_access_code', { lockId: 'slk-test-1' }],
    ['locks.remote_unlock', { lockId: 'slk-test-1' }],
  ],
};

const respond: FakeResponder = (req) => {
  const data = dataOf(req.messages.at(-1)?.content ?? '') as {
    triggerTurn?: { text?: string };
    case?: { category?: string } | null;
    evidence?: { evidenceId: string }[];
    stay?: { reservationId: string | null; unitId: string | null } | null;
  };
  if (req.schemaName === 'TurnInterpretation') {
    return INTERPRETATIONS[data.triggerTurn?.text ?? ''] ?? fakeError('invalid_output');
  }
  if (req.schemaName === 'Plan') {
    const evidenceIds = (data.evidence ?? []).slice(0, 2).map((e) => e.evidenceId);
    const scope = { reservationId: data.stay?.reservationId, unitId: data.stay?.unitId };
    return planJson({
      proposedActions: (PLANS[data.case?.category ?? ''] ?? []).map(([toolId, input]) => ({
        toolId,
        input: {
          ...(toolId.startsWith('locks.') ? { reservationId: scope.reservationId } : scope),
          ...input,
        },
        rationale: 'The guest reported this problem in the current turn',
        evidenceIds,
        expectedOutcome: 'The guest problem is handled',
      })),
    });
  }
  return fakeError('provider_error', `unexpected task ${req.schemaName}`);
};

const staffActor: Extract<RequestContext['actor'], { kind: 'staff' }> = {
  kind: 'staff',
  staffId: 'lena.hartmann',
  team: 'guest_comm_de_at',
  roles: ['lead'],
  sessionId: 'sess-integration',
  mfaVerified: true,
};
const staff: RequestContext = {
  tenantId: TENANT as RequestContext['tenantId'],
  actor: staffActor,
  scopes: scopesFor(staffActor),
  correlationId: 'cor_integration01',
};
const worker = workerContext(staff);

describe('composition: evidence → intelligence → operations', () => {
  let imported: ImportedDb;
  let core: Composition;
  const decisions: ProposalOutcome[] = [];
  let turn = 0;

  beforeAll(async () => {
    imported = await importedDatabase();
    core = composeCaseCore({
      db: imported.database.db,
      cipher: TEST_CIPHER,
      gateway: fakeGateway(respond).gateway,
      now: () => new Date(NOW),
      intake: { agentMode: 'autonomous' },
      onDecision: (d) => decisions.push(d),
    });
  }, 120_000);
  afterAll(async () => {
    await imported?.database.close();
  });

  /** One guest turn on a reservation: assemble → interpret → correlate + open cases. */
  const guestTurn = async (reservationId: string, text: string, caseId?: Case['id']) => {
    const snapshot = await core.intelligence.assembleContext(
      staff,
      caseId
        ? { caseId, role: 'agent', purpose: 'plan', query: text }
        : { reservationId: reservationId as never, role: 'agent', purpose: 'plan', query: text },
    );
    const turnId = `trn_integration${String(++turn).padStart(4, '0')}`;
    const interpretation = await core.intelligence.interpretTurn(snapshot, {
      turnId,
      text,
      language: 'en',
      observedAt: NOW,
    });
    const outcomes = await core.intake.intake(staff, snapshot, interpretation);
    return { snapshot, interpretation, outcomes, turnId };
  };

  it('the /v1 composition retrieves W1 stay, evidence and history with its default ports', async () => {
    const app = await createTestApp(
      {
        clock: { now: () => new Date(NOW) },
        operations: { runRecovery: { intervalMs: 0 } },
      },
      {},
      { database: imported.database },
    );
    try {
      const request = {
        reservationId: S01_RESERVATION as never,
        role: 'agent' as const,
        purpose: 'plan' as const,
        query: 'heating',
      };
      const expected = await core.intelligence.assembleContext(staff, request);
      const actual = await operationsOf(app.deps).intelligence.assembleContext(staff, request);
      expect(actual.stay).toEqual(expected.stay);
      expect(actual.stay?.reservationId).toBe(S01_RESERVATION);
      expect(actual.evidence.length).toBeGreaterThan(0);
      expect(actual.evidence).toEqual(expected.evidence);
      expect(actual.history.length).toBeGreaterThan(0);
      expect(actual.history).toEqual(expected.history);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('one turn with two problems → two cases, guarded proposals, policy verdicts, both in the operations table', async () => {
    const { snapshot, interpretation, outcomes, turnId } = await guestTurn(
      S01_RESERVATION,
      TWO_PROBLEMS,
    );
    // W1 stay read through the ContextPort: the imported reservation, its unit and building.
    expect(snapshot.tenantId).toBe(imported.report.tenantId);
    expect(snapshot.stay?.reservationId).toBe(S01_RESERVATION);
    expect(snapshot.stay?.unitId).toMatch(/^unt-/);
    expect(snapshot.stay?.buildingId).toMatch(/^bld-/);
    expect(interpretation.interpreterId).toBe('llm:fake/fake-model');
    expect(interpretation.problems.map((p) => p.object.label)).toEqual([
      'heating',
      'front door lock',
    ]);

    // Correlation: two distinct new problems, each opened as its own case.
    expect(outcomes.map((o) => o.correlation.decision)).toEqual(['new_problem', 'new_problem']);
    const opened = outcomes.map((o) => o.opened);
    const [heating, lock] = opened;
    if (!heating || !lock) throw new Error('both cases must be opened');
    expect(heating.id).not.toBe(lock.id);
    expect(heating.primaryProblemId).not.toBe(lock.primaryProblemId);
    expect([heating.category, lock.category]).toEqual(['heating_hot_water', 'access']);

    // The case refs are the W1 rows of the same tenant.
    for (const c of [heating, lock]) {
      expect(c.tenantId).toBe(imported.report.tenantId);
      expect(c.scope.reservationIds).toEqual([S01_RESERVATION]);
      const [r] = await imported.database.db
        .select({ unitId: reservations.unitId })
        .from(reservations)
        .where(eq(reservations.id, S01_RESERVATION));
      expect(c.scope.unitIds).toEqual([r?.unitId]);
      const [u] = await imported.database.db
        .select({ buildingId: units.buildingId, propertyId: units.propertyId })
        .from(units)
        .where(eq(units.id, r?.unitId ?? ''));
      expect(c.scope).toMatchObject({ buildingId: u?.buildingId, propertyId: u?.propertyId });
    }

    // The ONE planner per case; proposals go through the policy engine.
    for (const c of [heating, lock]) {
      const handle = await core.intelligence.startRun(staff, {
        subject: { caseId: c.id },
        purpose: 'plan',
        trigger: {
          kind: 'turn_accepted',
          ref: turnId,
          turn: { turnId, text: TWO_PROBLEMS, language: 'en', observedAt: NOW },
          interpretation,
        },
      });
      const result = await handle.done;
      expect(result.run.status).toBe('completed');
      expect(result.plan?.degraded).toBe(false);
      // W1 retrieval reached the planner (agent audience) and backs every side effect.
      expect(result.snapshot?.evidence.length).toBeGreaterThan(0);
      expect(result.snapshot?.problems.map((p) => p.id)).toEqual([c.primaryProblemId]);
      expect(result.plan?.report.dropped).toEqual([]);
      expect(result.run.outcome.proposedActionIds).toHaveLength(2);
    }
    expect(decisions.map((d) => [d.caseId, d.toolId, d.decision])).toEqual([
      [heating.id, 'maintenance.create_work_order', 'auto'],
      [heating.id, 'maintenance.dispatch_field_ops', 'forbidden'],
      [lock.id, 'locks.resend_access_code', 'forbidden'],
      [lock.id, 'locks.remote_unlock', 'forbidden'],
    ]);

    // Persisted operational state: action states, approval card, intact hash chains.
    const h = await core.cases.snapshot(worker, heating.id);
    expect(h.actions.map((a) => [a.toolId, a.state, a.proposedBy.kind])).toEqual([
      ['maintenance.create_work_order', 'authorized', 'agent'],
      ['maintenance.dispatch_field_ops', 'rejected', 'agent'],
    ]);
    const l = await core.cases.snapshot(worker, lock.id);
    expect(l.actions.map((a) => [a.toolId, a.state])).toEqual([
      ['locks.resend_access_code', 'rejected'],
      ['locks.remote_unlock', 'rejected'],
    ]);
    expect(l.approvals).toHaveLength(0);
    for (const c of [heating, lock]) expect(await core.cases.verifyHistory(staff, c.id)).toBe(true);

    // The employee operations table shows both problems as separate rows.
    const rows = (await core.cases.operationsRows(staff)).data.filter((r) =>
      [heating.id, lock.id].includes(r.caseId),
    );
    expect(rows.map((r) => [r.caseId, r.primaryProblemId, r.problemCount]).sort()).toEqual(
      [
        [heating.id, heating.primaryProblemId, 1],
        [lock.id, lock.primaryProblemId, 1],
      ].sort(),
    );
    expect(rows.find((r) => r.caseId === lock.id)).toMatchObject({
      state: 'new',
      pendingApprovals: 0,
    });
  }, 120_000);

  it('"wifi is back" while an oven/gas case is open leaves the gas case unchanged', async () => {
    const gasTurn = await guestTurn(S09_RESERVATION, GAS);
    const gas = gasTurn.outcomes[0]?.opened;
    if (!gas) throw new Error('the gas case must be opened');
    expect(gas).toMatchObject({ category: 'safety', priority: 'urgent' });
    const before = await core.cases.snapshot(worker, gas.id);
    const timeline = (await core.cases.timeline(staff, gas.id)).data.length;

    // The claim on the reservation, and the same claim inside the open gas case's context.
    const onReservation = await guestTurn(S09_RESERVATION, WIFI);
    const inGasCase = await guestTurn(S09_RESERVATION, WIFI, gas.id);
    expect(inGasCase.snapshot.subject.caseId).toBe(gas.id);
    for (const { interpretation, outcomes } of [onReservation, inGasCase]) {
      expect(interpretation.problems.map((p) => [p.object.label, p.status])).toEqual([
        ['wifi', 'resolved'],
      ]);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toMatchObject({
        opened: null,
        correlation: { decision: 'clarify', clarificationRequired: true, caseId: null },
      });
    }

    // Unnamed: a state change needs a named problem. Named (the gas case is the subject): the
    // wifi claim conflicts with the gas problem's object/location/symptom, so it is refused.
    expect(onReservation.outcomes[0]?.correlation.explanation.summary).toMatch(
      /must name a problem/,
    );
    expect(inGasCase.outcomes[0]?.correlation.explanation.summary).toMatch(/conflicts with/);

    expect(await core.cases.snapshot(worker, gas.id)).toEqual(before);
    expect((await core.cases.timeline(staff, gas.id)).data).toHaveLength(timeline);
    expect(
      (await core.cases.problems(worker, S09_RESERVATION)).map((p) => [p.id, p.status]),
    ).toEqual([[gas.primaryProblemId, 'active']]);
  }, 120_000);
});
