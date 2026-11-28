import type { BuildingView, DecisionCard, NextActor } from '@arbio-station/tickets';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type Database } from '../src/db/client.js';
import {
  erasePersonalDataForReservation,
  getPersonalData,
  listPersonalDataForReservation,
  putPersonalData,
} from '../src/db/personal-data.js';
import {
  auditRowFromEvent,
  getBuildingView,
  getCheckpoint,
  getTicketTreeRow,
  insertAuditRows,
  listApprovalsWaiting,
  listAudit,
  listBuildingViews,
  listTeamQueue,
  listTicketChildren,
  listTicketsByBuilding,
  removeApprovalWaiting,
  replaceTeamQueueEntries,
  setCheckpoint,
  type TicketTreeRow,
  upsertApprovalWaiting,
  upsertBuildingView,
  upsertTicketTreeRows,
} from '../src/db/read-models.js';
import { events } from '../src/db/schema.js';
import { createDomainEventStore } from '../src/store/postgres-event-store.js';
import { CASE_A, learningEvent, noteEvent } from './helpers/events.js';

const NOW = '2026-11-28T10:00:00.000Z';
const BUILDING = 'bld-hofgarten';

const nextActor = (ticketId: string): NextActor => ({
  kind: 'team',
  id: 'property_management_de',
  team: 'property_management_de',
  reason: 'Book the technician',
  dueAt: '2026-11-28T11:00:00.000Z',
  ticketId,
});

const treeRow = (over: Partial<TicketTreeRow>): TicketTreeRow => ({
  ticketId: CASE_A,
  streamId: CASE_A,
  kind: 'case',
  parentId: null,
  title: 'No hot water',
  status: 'open',
  priority: 'high',
  owningTeam: 'guest_comm_de_at',
  assignee: null,
  dueAt: null,
  nextActor: nextActor(CASE_A),
  buildingId: BUILDING,
  snapshot: { id: CASE_A },
  updatedAt: NOW,
  ...over,
});

const card = (id: string, over: Partial<DecisionCard> = {}): DecisionCard => ({
  id,
  subject: { kind: 'action', actionId: `act-${id}` },
  ticketId: CASE_A,
  buildingId: BUILDING,
  title: 'Book technician',
  summary: 'Boiler F.28, guest without hot water.',
  recommended: { id: 'opt-1', label: 'Book', tier: 'one_tap', steps: [], consequences: [] },
  alternatives: [],
  reasons: [{ code: 'guest_in_flat', text: 'Guest is in the flat', sources: [] }],
  consequences: [],
  deadline: '2026-11-28T12:00:00.000Z',
  requiredApprover: { kind: 'team', team: 'property_management_de' },
  priority: 'high',
  createdAt: NOW,
  ...over,
});

const buildingView = (): BuildingView => ({
  buildingId: BUILDING,
  name: 'Hofgarten',
  propertyId: 'prp-1',
  propertyName: 'Hofgarten',
  city: 'Vienna',
  units: [],
  occupancy: { totalUnits: 0, occupiedNow: 0, next7Days: [] },
  freeUnitIdsNow: [],
  openTickets: { urgent: [], high: [], medium: [], low: [] },
  nextActors: [],
  generatedAt: NOW,
});

describe('read-table repositories', () => {
  let database: Database;
  beforeEach(async () => {
    database = await createTestDatabase();
  });
  afterEach(() => database.close());

  it('ticket_tree: upsert, read, children and by building (urgent first)', async () => {
    const db = database.db;
    await upsertTicketTreeRows(db, [
      treeRow({}),
      treeRow({ ticketId: 'sub-1', kind: 'subticket', parentId: CASE_A, priority: 'low' }),
      treeRow({ ticketId: 'sub-2', kind: 'subticket', parentId: CASE_A, priority: 'urgent' }),
    ]);
    await upsertTicketTreeRows(db, [treeRow({ status: 'in_progress', assignee: 'lena.hartmann' })]);
    expect(await getTicketTreeRow(db, CASE_A)).toMatchObject({
      status: 'in_progress',
      assignee: 'lena.hartmann',
      nextActor: nextActor(CASE_A),
    });
    expect((await listTicketChildren(db, CASE_A)).map((r) => r.ticketId)).toEqual([
      'sub-2',
      'sub-1',
    ]);
    expect(await listTicketsByBuilding(db, BUILDING)).toHaveLength(3);
    expect(await getTicketTreeRow(db, 'missing')).toBeNull();
    await expect(
      upsertTicketTreeRows(db, [treeRow({ priority: 'asap' as 'high' })]),
    ).rejects.toThrow();
  });

  it('team_queue: a ticket moves between queues; ordered by priority then due time', async () => {
    const db = database.db;
    const entry = (
      ticketId: string,
      team: 'guest_comm_de_at' | 'property_management_de',
      priority: 'high' | 'urgent',
      dueAt: string | null,
    ) => ({
      team,
      ticketId,
      streamId: CASE_A,
      kind: 'case' as const,
      title: ticketId,
      status: 'open',
      priority,
      assignee: null,
      dueAt,
      nextActor: nextActor(ticketId),
      buildingId: BUILDING,
      updatedAt: NOW,
    });
    await replaceTeamQueueEntries(db, 't1', [entry('t1', 'guest_comm_de_at', 'high', null)]);
    await replaceTeamQueueEntries(db, 't2', [
      entry('t2', 'guest_comm_de_at', 'high', '2026-11-28T11:00:00.000Z'),
    ]);
    await replaceTeamQueueEntries(db, 't3', [entry('t3', 'guest_comm_de_at', 'urgent', null)]);
    expect((await listTeamQueue(db, 'guest_comm_de_at')).map((e) => e.ticketId)).toEqual([
      't3',
      't2',
      't1',
    ]);
    await replaceTeamQueueEntries(db, 't1', [entry('t1', 'property_management_de', 'high', null)]);
    expect((await listTeamQueue(db, 'guest_comm_de_at')).map((e) => e.ticketId)).toEqual([
      't3',
      't2',
    ]);
    expect((await listTeamQueue(db, 'property_management_de')).map((e) => e.ticketId)).toEqual([
      't1',
    ]);
  });

  it('approvals_waiting: upsert, filter by approver team / kind, remove', async () => {
    const db = database.db;
    await upsertApprovalWaiting(db, { card: card('c1'), streamId: CASE_A, updatedAt: NOW });
    await upsertApprovalWaiting(db, {
      card: card('c2', {
        priority: 'urgent',
        requiredApprover: { kind: 'team_lead', team: 'property_management_de' },
      }),
      streamId: CASE_A,
      updatedAt: NOW,
    });
    await upsertApprovalWaiting(db, {
      card: card('c3', { requiredApprover: { kind: 'finops_and_senior' } }),
      streamId: CASE_A,
      updatedAt: NOW,
    });
    expect(
      (await listApprovalsWaiting(db, { teams: ['property_management_de'] })).map((c) => c.id),
    ).toEqual(['c2', 'c1']);
    expect(
      (await listApprovalsWaiting(db, { kinds: ['finops_and_senior'] })).map((c) => c.id),
    ).toEqual(['c3']);
    await removeApprovalWaiting(db, 'c2');
    expect((await listApprovalsWaiting(db)).map((c) => c.id).sort()).toEqual(['c1', 'c3']);
  });

  it('building_view: validated snapshots', async () => {
    const db = database.db;
    await upsertBuildingView(db, buildingView());
    await upsertBuildingView(db, { ...buildingView(), name: 'Hofgarten (updated)' });
    expect((await getBuildingView(db, BUILDING))?.name).toBe('Hofgarten (updated)');
    expect(await listBuildingViews(db)).toHaveLength(1);
    expect(await getBuildingView(db, 'bld-none')).toBeNull();
  });

  it('audit_trail: rows from stored events, idempotent, queried per ticket, person, building', async () => {
    const db = database.db;
    const store = createDomainEventStore(db);
    await store.append(CASE_A, 0, [noteEvent(CASE_A, 1), noteEvent(CASE_A, 2)]);
    await store.append('policy', 0, [learningEvent(1)]);
    const stored = await store.readAll();
    const rows = stored.map((p) =>
      auditRowFromEvent(p.position, p.event, { buildingId: 'caseId' in p.event ? BUILDING : null }),
    );
    await insertAuditRows(db, rows);
    await insertAuditRows(db, rows);
    expect(rows[0]).toEqual({
      position: 1,
      streamId: CASE_A,
      ticketId: CASE_A,
      buildingId: BUILDING,
      actorType: 'staff',
      actorId: 'lena.hartmann',
      sessionId: 'ses-1',
      mfaVerified: true,
      approvedBy: null,
      eventType: 'InternalNoteAdded',
      occurredAt: '2026-11-28T10:01:00.000Z',
    });
    expect((await listAudit(db, { ticketId: CASE_A })).map((r) => r.position)).toEqual([2, 1]);
    expect((await listAudit(db, { actorId: 'sophie.wendt' })).map((r) => r.eventType)).toEqual([
      'LearningPolicyEvaluated',
    ]);
    expect(await listAudit(db, { buildingId: BUILDING, beforePosition: 2 })).toHaveLength(1);
    expect(await listAudit(db, { limit: 1 })).toHaveLength(1);
    // Audit rows carry no payload.
    expect(JSON.stringify(await listAudit(db, {}))).not.toContain('note 1');
  });

  it('projection checkpoints', async () => {
    const db = database.db;
    expect(await getCheckpoint(db, 'ticket_tree')).toBe(0);
    await setCheckpoint(db, 'ticket_tree', 42, new Date(NOW));
    await setCheckpoint(db, 'ticket_tree', 43, new Date(NOW));
    expect(await getCheckpoint(db, 'ticket_tree')).toBe(43);
  });
});

describe('personal data (separate table, referenced by id)', () => {
  let database: Database;
  beforeEach(async () => {
    database = await createTestDatabase();
  });
  afterEach(() => database.close());

  it('stores values by reservation + kind, returns stable ids, and erases them', async () => {
    const db = database.db;
    const rsv = 'rsv-3eeb36b503f1';
    const id = await putPersonalData(db, {
      reservationId: rsv,
      kind: 'guest_email',
      value: 'a@example.com',
    });
    expect(id).toMatch(/^pd-[0-9a-f]{16}$/);
    const again = await putPersonalData(db, {
      reservationId: rsv,
      kind: 'guest_email',
      value: 'b@example.com',
    });
    expect(again).toBe(id);
    await putPersonalData(db, { reservationId: rsv, kind: 'guest_name', value: 'Sarah Klein' });
    expect(await getPersonalData(db, id)).toEqual({
      id,
      reservationId: rsv,
      kind: 'guest_email',
      value: 'b@example.com',
    });
    expect(await listPersonalDataForReservation(db, rsv)).toHaveLength(2);
    await expect(
      putPersonalData(db, {
        reservationId: rsv,
        kind: 'access_code' as 'guest_name',
        value: '4471',
      }),
    ).rejects.toThrow();
    expect(await erasePersonalDataForReservation(db, rsv)).toBe(2);
    expect(await getPersonalData(db, id)).toBeNull();
    expect(await database.db.select().from(events)).toHaveLength(0);
  });
});
