import { actorRefOf, type RequestContext, type ToolDef } from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';
import { z } from 'zod';
import { createTestDatabase, type Database } from '../../src/db/client.js';
import { scopesFor } from '../../src/policy/index.js';

export const NOW = '2026-11-28T10:00:00.000Z';

/** Test tenants for case tables, which reference tenants (0010). Ids are fixed test constants. */
export const seedTenants = async (database: Database, ids: readonly string[]): Promise<void> => {
  for (const id of ids) {
    await database.exec(`
      insert into tenants (id, slug, name, default_timezone, default_language, source_lineage)
        values ('${id}', '${id}', 'Fixture tenant ${id}', 'Europe/Berlin', 'de', '{}'::jsonb)
      on conflict (id) do nothing;
    `);
  }
};

/** Migrated test DB with the fixture tenant (case tables reference tenants, 0010). */
export const createCasesTestDatabase = async (): Promise<Database> => {
  const database = await createTestDatabase();
  await seedTenants(database, ['ten_00000001']);
  return database;
};
const defaultActor = {
  kind: 'staff' as const,
  staffId: 'sophie.wendt',
  team: 'property_management_de' as const,
  roles: ['lead' as const],
  sessionId: 'staff-session',
  mfaVerified: true as const,
};
type ActorContext<A extends RequestContext['actor']> = Omit<RequestContext, 'actor'> & { actor: A };
export function context(): ActorContext<typeof defaultActor>;
export function context<A extends RequestContext['actor']>(actor: A): ActorContext<A>;
export function context(actor: RequestContext['actor'] = defaultActor): RequestContext {
  return {
    tenantId: 'ten_00000001',
    actor,
    scopes: scopesFor(actor),
    correlationId: 'cor_00000001',
  };
}
export const worker = () => context({ kind: 'system', component: 'job_runner' });
export const guest = () =>
  context({
    kind: 'guest',
    guestId: null,
    reservationId: 'rsv-000000000001',
    sessionId: 'guest-session',
    verification: 'guest_link',
  });
export const nextEvent = {
  kind: 'agent_step' as const,
  description: 'Investigate this problem',
  dueAt: '2026-11-28T11:00:00.000Z',
  followupId: null,
};
export const fixture = (
  n = 1,
  object = 'dishwasher',
  category: OperationsSnapshot['case']['category'] = 'equipment',
): OperationsSnapshot => {
  const caseId = `cas_${String(n).padStart(8, '0')}`;
  const problemId = `prb_${String(n).padStart(8, '0')}`;
  return {
    case: {
      id: caseId,
      tenantId: 'ten_00000001',
      title: `${object} is broken`,
      state: 'new',
      priority: 'high',
      category,
      primaryProblemId: problemId,
      problemIds: [problemId],
      incidentId: null,
      scope: {
        reservationIds: ['rsv-000000000001'],
        unitIds: ['unt-000000000001'],
        buildingId: 'bld-000000000001',
        propertyId: 'prp-000000000001',
      },
      owner: { team: 'property_management_de', assigneeStaffId: 'sophie.wendt' },
      pendingHandover: null,
      agentMode: 'autonomous',
      waitingOn: null,
      escalation: null,
      nextEvent,
      sla: { dueAt: '2026-11-28T11:00:00.000Z', risk: 'at_risk' },
      conversationIds: [],
      cancellation: null,
      resolutionId: null,
      legacyTicketId: null,
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    },
    problems: [
      {
        id: problemId,
        tenantId: 'ten_00000001',
        caseId,
        status: 'active',
        title: `${object} is broken`,
        fingerprint: {
          category,
          object: { kind: 'equipment', ref: `equipment-${object}`, label: object },
          location: { unitId: 'unt-000000000001', buildingId: 'bld-000000000001', room: 'kitchen' },
          symptom: 'does not work',
          observedFrom: NOW,
          observedUntil: null,
          key: null,
        },
        facts: {
          summary: 'Reported broken',
          symptoms: ['does not work'],
          selfHelpTried: [],
          guestImpact: 'major',
          vulnerableGuests: false,
          safetyRisk: false,
        },
        reservationId: 'rsv-000000000001',
        unitId: 'unt-000000000001',
        propertyId: 'prp-000000000001',
        incidentId: null,
        duplicateOfProblemId: null,
        verifierId: `${category}@1`,
        resolutionId: null,
        reportCount: 1,
        firstReportedAt: NOW,
        lastReportedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    actions: [],
    resolutions: [],
    notes: [],
    approvals: [],
    approvalVotes: [],
  };
};

export const problemOf = (s: OperationsSnapshot): OperationsSnapshot['problems'][number] => {
  const p = s.problems[0];
  if (!p) throw new Error('Missing fixture problem');
  return p;
};
export const tool = (
  id = 'comms.send_guest_message',
  tier: ToolDef['automationTier'] = 'safe_auto',
): ToolDef => ({
  id,
  version: 1,
  title: id,
  description: 'Test tool',
  capability: 'comms',
  inputSchema: z.object({ reservationId: z.string().optional() }),
  resultSchema: z.object({}),
  requiredScopes: ['actions:propose'],
  sideEffect: 'idempotent',
  timeoutMs: 1000,
  retryClass: 'safe_retry',
  automationTier: tier,
  idempotencyKeyOf: (_input, id) => id,
});
export const action = (
  s: OperationsSnapshot,
  id = 'comms.send_guest_message',
): OperationsSnapshot['actions'][number] => ({
  id: 'act_00000001',
  tenantId: s.case.tenantId,
  caseId: s.case.id,
  problemId: s.case.primaryProblemId,
  toolId: id,
  toolVersion: 1,
  input: { reservationId: s.problems[0]?.reservationId },
  inputPreview: 'Send a message',
  state: 'proposed',
  automationTier: 'safe_auto',
  policy: null,
  approvalId: null,
  proposedBy: actorRefOf(worker().actor),
  runId: null,
  rationale: null,
  evidenceIds: [],
  idempotencyKey: 'action:00000001',
  attempts: 0,
  lastExecutionId: null,
  proof: null,
  failure: null,
  createdAt: NOW,
  updatedAt: NOW,
});
