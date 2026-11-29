import type { Actor, RequestContext } from '@arbio-station/contracts';
import { and, eq } from 'drizzle-orm';
import type { CaseService } from '../../src/cases/index.js';
import { composeCaseCore } from '../../src/composition.js';
import type { Db } from '../../src/db/client.js';
import { reservations, units } from '../../src/db/evidence-schema.js';
import {
  createGuestServiceFromCore,
  type GuestConversationPort,
  type GuestTurnInput,
  resolveGuestContext,
  type TurnAck,
} from '../../src/guest/index.js';
import { scopesFor } from '../../src/policy/index.js';
import { action, fixture, problemOf } from '../cases/fixtures.js';
import { TENANT, TEST_CIPHER } from '../evidence/fixture.js';

/** Reservations of the data pack (tenant TENANT), with their stays around NOW. */
export const ANNA = 'rsv-3eeb36b503f1'; // 2026-11-26 → 2026-12-01, in stay at NOW
export const SARAH = 'rsv-03585cf0370c'; // 2026-11-25 → 2026-11-29, in stay at NOW
export const DANIEL = 'rsv-198d6c3f0eda'; // arrives 2026-11-28 (Studio 11, key box sources disagree)
export const LATER = 'rsv-ab1caa1e96cf'; // 2026-12-01 → 2026-12-04, pre-arrival at NOW
export const NOW = '2026-11-28T10:00:00.000Z';

const actorCtx = (actor: Actor): RequestContext => ({
  tenantId: TENANT as RequestContext['tenantId'],
  actor,
  scopes: scopesFor(actor),
  correlationId: 'cor_guesttest01',
});
export const workerCtx = () => actorCtx({ kind: 'system', component: 'job_runner' });
export const guestCommCtx = () =>
  actorCtx({
    kind: 'staff',
    staffId: 'lena.hartmann',
    team: 'guest_comm_de_at',
    roles: ['member'],
    sessionId: 'staff-session',
    mfaVerified: true,
  });

/** A fake conversations port that records turns and ACKs them (no planner, no network). */
export const fakeConversations = (caseIds: () => string[] = () => []) => {
  const turns: { ctx: RequestContext; turn: GuestTurnInput; key: string }[] = [];
  let n = 0;
  const port: GuestConversationPort = {
    async submitGuestTurn(ctx, turn, key): Promise<TurnAck> {
      turns.push({ ctx, turn, key });
      n += 1;
      return {
        accepted: true,
        conversationId: 'cnv_guesttest0001',
        turnId: `trn_guesttest${String(n).padStart(4, '0')}`,
        revision: 1,
        duplicate: false,
        acceptedAt: NOW,
        runId: null,
        caseIds: caseIds() as TurnAck['caseIds'],
        problemIds: [],
        nextCursor: `c${n}`,
        acknowledgement: null,
      };
    },
  };
  return { port, turns };
};

export const makeService = (
  db: Db,
  options: { now?: string; conversations?: GuestConversationPort | null } = {},
) => {
  const now = () => new Date(options.now ?? NOW);
  const core = composeCaseCore({ db, cipher: TEST_CIPHER, now });
  return {
    cases: core.cases,
    service: createGuestServiceFromCore(core, {
      db,
      cipher: TEST_CIPHER,
      now,
      conversations: options.conversations ?? null,
    }),
  };
};

export const guestCtx = (db: Db, reservationId: string, now = NOW) =>
  resolveGuestContext(
    db,
    { reservationId, sessionId: `link-${reservationId}` },
    { now: new Date(now) },
  );

let caseSeq = 100;
/** Opens a case for a reservation of the pack tenant (as the job runner). */
export const openCase = async (
  db: Db,
  cases: CaseService,
  reservationId: string,
  category: 'heating_hot_water' | 'access' = 'heating_hot_water',
) => {
  const [r] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.tenantId, TENANT), eq(reservations.id, reservationId)));
  if (!r) throw new Error('fixture reservation missing');
  const [u] = await db
    .select()
    .from(units)
    .where(and(eq(units.tenantId, TENANT), eq(units.id, r.unitId)));
  if (!u) throw new Error('fixture unit missing');
  const s = fixture(caseSeq++, category === 'access' ? 'front door' : 'radiator', category);
  const p = problemOf(s);
  const t = TENANT as typeof s.case.tenantId;
  s.case.tenantId = t;
  s.case.title = `INTERNAL-TITLE ${category} for ${reservationId}`;
  if (s.case.nextEvent) s.case.nextEvent.description = 'INTERNAL-NEXT-STEP call vendor X';
  s.case.scope = {
    reservationIds: [reservationId],
    unitIds: [u.id],
    buildingId: u.buildingId,
    propertyId: u.propertyId,
  } as typeof s.case.scope;
  s.case.owner = { team: 'guest_comm_de_at', assigneeStaffId: null } as typeof s.case.owner;
  p.tenantId = t;
  p.reservationId = reservationId as typeof p.reservationId;
  p.unitId = u.id as typeof p.unitId;
  p.propertyId = u.propertyId as typeof p.propertyId;
  p.fingerprint.location = { unitId: u.id, buildingId: u.buildingId, room: 'living room' } as never;
  await cases.execute(
    workerCtx(),
    s.case.id,
    { type: 'open', case: s.case, problem: p },
    { ifMatch: 0 },
  );
  return { id: s.case.id };
};

let actionSeq = 100;
/** Proposes a tool on a case and lets the policy engine decide (→ approval card for tier approval). */
export const proposeTool = async (
  cases: CaseService,
  caseId: string,
  toolId: string,
  input: Record<string, unknown>,
) => {
  const snap = await cases.snapshot(workerCtx(), caseId);
  const id = `act_${String(actionSeq++).padStart(8, '0')}`;
  const a = {
    ...action(snap, toolId),
    id,
    input,
    automationTier: 'approval' as const,
    idempotencyKey: `action:${id}`,
  };
  await cases.execute(
    workerCtx(),
    caseId,
    { type: 'propose_action', action: a as never },
    { ifMatch: snap.case.version },
  );
  await cases.execute(
    workerCtx(),
    caseId,
    { type: 'authorize_action', actionId: id },
    { ifMatch: snap.case.version + 1 },
  );
  const after = await cases.snapshot(workerCtx(), caseId);
  const card = after.approvals.find((c) => c.action.actionId === id);
  return { actionId: id, card, version: after.case.version };
};

export const approve = async (
  cases: CaseService,
  caseId: string,
  approvalId: string,
  version: number,
) =>
  cases.execute(
    guestCommCtx(),
    caseId,
    { type: 'decide_approval', approvalId, decision: 'approve', note: 'Guest is locked out' },
    { ifMatch: version },
  );
