import {
  type DomainEvent,
  GuestBackupCodeReleaseSchema,
  GuestCaseDetailSchema,
  GuestNotificationSchema,
  GuestRequestSchema,
  GuestStaySchema,
  type RequestContext,
} from '@arbio-station/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CaseService } from '../../src/cases/index.js';
import { placeholderPattern, revealAccessSecrets } from '../../src/db/access-secrets.js';
import type { Database } from '../../src/db/client.js';
import { accessSecretReads, accessSecrets, sources } from '../../src/db/evidence-schema.js';
import { type GuestService, resolveGuestContext } from '../../src/guest/index.js';
import { deriveNotifications } from '../../src/guest/notifications.js';
import { addForeignTenant, importedDatabase, TENANT, TEST_CIPHER } from '../evidence/fixture.js';
import {
  ANNA,
  approve,
  DANIEL,
  fakeConversations,
  guestCtx,
  LATER,
  makeService,
  NOW,
  openCase,
  proposeTool,
  SARAH,
  workerCtx,
} from './fixtures.js';

/** The plaintext codes of a reservation, read here only to prove where they do (not) appear. */
const codesOf = async (db: Database['db'], reservationId: string): Promise<string[]> => {
  const rows = await db
    .select({ id: accessSecrets.id })
    .from(accessSecrets)
    .where(and(eq(accessSecrets.tenantId, TENANT), eq(accessSecrets.reservationId, reservationId)));
  const system = { ...workerCtx(), scopes: [] } satisfies RequestContext;
  const revealed = await revealAccessSecrets(
    db,
    TEST_CIPHER,
    system,
    rows.map((r) => r.id),
    'test: no-leak assertion',
  );
  return revealed.map((r) => r.value);
};

describe('guest portal service (W1 evidence + case core, PGlite)', () => {
  let database: Database;
  let db: Database['db'];
  let service: GuestService;
  let cases: CaseService;
  let anna: RequestContext;
  let sarah: RequestContext;
  const port = fakeConversations();

  beforeAll(async () => {
    ({ database } = await importedDatabase());
    db = database.db;
    ({ service, cases } = makeService(db, { conversations: port.port }));
    anna = await guestCtx(db, ANNA);
    sarah = await guestCtx(db, SARAH);
  });
  afterAll(async () => {
    await database?.close();
  });

  describe('credential binding (G-002)', () => {
    it('binds a guest credential to its tenant, reservation and guest scopes only', () => {
      expect(anna.tenantId).toBe(TENANT);
      expect(anna.actor).toMatchObject({
        kind: 'guest',
        reservationId: ANNA,
        verification: 'guest_link',
      });
      expect(anna.scopes.length).toBeGreaterThan(0);
      expect(
        anna.scopes.every((s) => s.startsWith('guest:') || s.startsWith('conversations:')),
      ).toBe(true);
    });

    it('refuses unknown reservations, a wrong tenant claim and stays that ended', async () => {
      const refuse = (p: Promise<unknown>, type: string) =>
        expect(p).rejects.toMatchObject({ type, status: 401 });
      await refuse(guestCtx(db, 'rsv-000000000000'), 'guest_token_invalid');
      await refuse(
        resolveGuestContext(
          db,
          { reservationId: ANNA, sessionId: 'x', tenantId: 'ten_0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f' },
          { now: new Date(NOW) },
        ),
        'guest_token_invalid',
      );
      // Check-out 2026-11-29T10:00Z + 24 h grace.
      await expect(guestCtx(db, SARAH, '2026-11-30T09:59:00.000Z')).resolves.toBeDefined();
      await refuse(guestCtx(db, SARAH, '2026-11-30T10:01:00.000Z'), 'guest_token_expired');
    });
  });

  describe('GET /v1/guest/stay', () => {
    it('is the guest-safe stay of their own reservation: no codes, no placeholders', async () => {
      const stay = GuestStaySchema.parse(await service.stay(anna));
      expect(stay.reservationId).toBe(ANNA);
      expect(stay.stage).toBe('in_stay');
      expect(stay.checkIn.date).toBe('2026-11-26');
      expect(stay.checkOut.at).toBe('2026-12-01T10:00:00.000Z');
      expect(stay.checkInSteps.length).toBeGreaterThan(0);
      expect(stay.access).toMatchObject({
        method: 'smart_lock',
        codeDelivery: 'before_arrival_message',
        backupCodeAvailable: false,
      });
      expect(stay.wifi?.networkName).toBeTruthy();
      expect(stay.wifi?.password).toBeTruthy();
      expect(stay.houseRules.length).toBeGreaterThan(0);
      expect(stay.support.emergencyPhone).toBe('112');
      const json = JSON.stringify(stay);
      expect(placeholderPattern().test(json)).toBe(false);
      const codes = await codesOf(db, ANNA);
      expect(codes.length).toBeGreaterThan(0);
      expect(codes.some((c) => json.includes(c))).toBe(false);
    });

    it('lists only guest-visible guide articles of the stay (W1 audience)', async () => {
      const stay = await service.stay(anna);
      expect(stay.guide.length).toBeGreaterThan(0);
      const rows = await db
        .select({ id: sources.id, visibility: sources.visibility })
        .from(sources)
        .where(
          and(
            eq(sources.tenantId, TENANT),
            inArray(
              sources.id,
              stay.guide.map((g) => g.sourceId),
            ),
          ),
        );
      expect(rows).toHaveLength(stay.guide.length);
      expect(rows.every((r) => r.visibility === 'guest')).toBe(true);
    });

    it('shares wifi only from the arrival day until check-out', async () => {
      const later = await service.stay(await guestCtx(db, LATER));
      expect(later.stage).toBe('pre_arrival');
      expect(later.wifi).toBeNull();
      const daniel = await service.stay(await guestCtx(db, DANIEL));
      expect(daniel.stage).toBe('arrival_day');
      expect(daniel.wifi).not.toBeNull();
      const { service: afterCheckout } = makeService(db, { now: '2026-11-29T10:30:00.000Z' });
      const sarahLate = await afterCheckout.stay(
        await guestCtx(db, SARAH, '2026-11-29T10:30:00.000Z'),
      );
      expect(sarahLate.stage).toBe('post_stay');
      expect(sarahLate.wifi).toBeNull();
    });
  });

  describe('cases: exact ids, own reservation only, templates only (G-003, G-005)', () => {
    let annaCase: string;
    let sarahCase: string;
    beforeAll(async () => {
      annaCase = (await openCase(db, cases, ANNA)).id;
      sarahCase = (await openCase(db, cases, SARAH)).id;
    });

    it("lists the guest's own cases and never another guest's", async () => {
      const a = await service.listCases(anna);
      expect(a.data.map((c) => c.caseId)).toContain(annaCase);
      expect(a.data.map((c) => c.caseId)).not.toContain(sarahCase);
      const s = await service.listCases(sarah);
      expect(s.data.map((c) => c.caseId)).toEqual([sarahCase]);
      expect(a.meta).toMatchObject({ hasMore: false, nextCursor: null });
    });

    it("answers 404 for another guest's case id and for unknown ids (no substitute case)", async () => {
      await expect(service.getCase(anna, sarahCase)).rejects.toMatchObject({
        type: 'not_found',
        status: 404,
      });
      await expect(service.getCase(anna, 'cas_doesnotexist01')).rejects.toMatchObject({
        status: 404,
      });
    });

    it('returns server-built stages, timeline and allowed replies, without internal text', async () => {
      const detail = GuestCaseDetailSchema.parse(await service.getCase(anna, annaCase));
      expect(detail.case.caseId).toBe(annaCase);
      expect(detail.case.status).toBe('received');
      expect(detail.case.allowedReplies).toEqual(['add_info', 'request_human']);
      expect(detail.stages.map((s) => [s.key, s.state])).toEqual([
        ['received', 'current'],
        ['diagnosing', 'upcoming'],
        ['fixing', 'upcoming'],
        ['checking', 'upcoming'],
        ['done', 'upcoming'],
      ]);
      expect(detail.timeline).toEqual([
        { at: NOW, kind: 'status', text: 'We received your report.' },
      ]);
      const json = JSON.stringify(detail);
      expect(json).not.toContain('INTERNAL');
      expect(json).not.toContain(ANNA);
    });

    it('paginates with a cursor bound to the guest', async () => {
      await openCase(db, cases, ANNA, 'access');
      const first = await service.listCases(anna, { limit: 1 });
      expect(first.data).toHaveLength(1);
      expect(first.meta.hasMore).toBe(true);
      const cursor = first.meta.nextCursor ?? '';
      const second = await service.listCases(anna, { limit: 1, cursor });
      expect(second.data[0]?.caseId).not.toBe(first.data[0]?.caseId);
      await expect(service.listCases(sarah, { limit: 1, cursor })).rejects.toMatchObject({
        type: 'cursor_invalid',
      });
    });

    it('replies become guest turns about THIS case; disallowed or foreign replies never reach the pipeline', async () => {
      const before = port.turns.length;
      const ack = await service.reply(
        anna,
        annaCase,
        { kind: 'request_human', observedAt: NOW },
        'reply-key-0001',
      );
      expect(ack.accepted).toBe(true);
      const sent = port.turns.at(-1);
      expect(sent?.key).toBe('reply-key-0001');
      expect(sent?.ctx.actor).toMatchObject({ kind: 'guest', reservationId: ANNA });
      expect(sent?.turn).toMatchObject({
        signal: { kind: 'request_human', caseId: annaCase, problemId: null },
        about: { caseId: annaCase },
      });
      await expect(
        service.reply(anna, annaCase, { kind: 'confirm_fixed', observedAt: NOW }, 'reply-key-0002'),
      ).rejects.toMatchObject({ type: 'invalid_transition', status: 409 });
      await expect(
        service.reply(anna, annaCase, { kind: 'add_info', observedAt: NOW }, 'reply-key-0003'),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        service.reply(
          anna,
          sarahCase,
          { kind: 'add_info', text: 'hi', observedAt: NOW },
          'reply-key-0004',
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(port.turns.length).toBe(before + 1);
    });

    it('replies are 501 while no conversations module is wired (never a fake ACK)', async () => {
      const { service: unwired } = makeService(db);
      await expect(
        unwired.reply(anna, annaCase, { kind: 'request_human', observedAt: NOW }, 'reply-key-0005'),
      ).rejects.toMatchObject({ type: 'not_implemented', status: 501 });
    });
  });

  describe('stay requests', () => {
    it('retries a failed handoff on replay with the same central key and original timestamp', async () => {
      const forwarded = fakeConversations();
      let attempts = 0;
      const { service: retrying } = makeService(db, {
        conversations: {
          async submitGuestTurn(ctx, turn, key) {
            attempts += 1;
            if (attempts === 1) throw new Error('central unavailable');
            return forwarded.port.submitGuestTurn(ctx, turn, key);
          },
        },
      });
      const body = { kind: 'other' as const, text: 'Please help with my luggage' };
      const first = await retrying.createRequest(anna, body, 'retry-handoff-001');
      expect(first.status).toBe('submitted');
      const second = await retrying.createRequest(anna, body, 'retry-handoff-001');
      expect(second.id).toBe(first.id);
      expect(attempts).toBe(2);
      expect(forwarded.turns[0]?.key).toBe(`guest-request:${first.id}`);
      expect(forwarded.turns[0]?.turn.observedAt).toBe(first.submittedAt);
      await retrying.createRequest(anna, body, 'retry-handoff-001');
      expect(attempts).toBe(2);
    });

    it('does not link a foreign or ambiguous case from a central ACK', async () => {
      const own = (await openCase(db, cases, ANNA)).id;
      const foreign = (await openCase(db, cases, SARAH)).id;
      for (const [key, ids] of [
        ['foreign', [foreign]],
        ['ambiguous', [own, foreign]],
      ] as const) {
        const routed = fakeConversations(() => [...ids]);
        const { service: guarded } = makeService(db, { conversations: routed.port });
        const request = await guarded.createRequest(
          anna,
          { kind: 'other', text: 'Please help' },
          `unsafe-ack-${key}`,
        );
        expect(request.caseId).toBeNull();
      }
    });

    it('stores a request idempotently, forwards it as a guest turn and keeps it private', async () => {
      await expect(
        service.createRequest(anna, { kind: 'late_checkout' }, 'req-key-0001'),
      ).rejects.toMatchObject({ status: 400 });
      const created = GuestRequestSchema.parse(
        await service.createRequest(
          anna,
          { kind: 'late_checkout', requestedTime: '13:00' },
          'req-key-0002',
        ),
      );
      expect(created).toMatchObject({ kind: 'late_checkout', status: 'submitted', quote: null });
      expect(created.details.requestedTime).toBe('13:00');
      expect(port.turns.at(-1)?.turn.text).toContain('late check-out');
      const replay = await service.createRequest(
        anna,
        { kind: 'late_checkout', requestedTime: '13:00' },
        'req-key-0002',
      );
      expect(replay.id).toBe(created.id);
      await expect(
        service.createRequest(
          anna,
          { kind: 'late_checkout', requestedTime: '14:00' },
          'req-key-0002',
        ),
      ).rejects.toMatchObject({ type: 'idempotency_key_reused', status: 422 });
      expect((await service.listRequests(anna)).data.map((r) => r.id)).toContain(created.id);
      expect((await service.listRequests(sarah)).data.map((r) => r.id)).not.toContain(created.id);
      await expect(service.cancelRequest(sarah, created.id)).rejects.toMatchObject({ status: 404 });
      const cancelled = await service.cancelRequest(anna, created.id);
      expect(cancelled.status).toBe('cancelled');
      expect(port.turns.at(-1)?.key).toBe(`guest-request:${created.id}:cancel`);
      expect((await service.cancelRequest(anna, created.id)).status).toBe('cancelled');
    });

    it('does not claim withdrawal when the central planner has not acknowledged it', async () => {
      const forwarded = fakeConversations();
      const { service: online } = makeService(db, { conversations: forwarded.port });
      const request = await online.createRequest(
        anna,
        { kind: 'other', text: 'Please bring a cot' },
        'cancel-outage-001',
      );
      const { service: offline } = makeService(db);
      await expect(offline.cancelRequest(anna, request.id)).rejects.toMatchObject({ status: 503 });
      const unchanged = (await online.listRequests(anna)).data.find((r) => r.id === request.id);
      expect(unchanged?.status).toBe('submitted');
    });

    it('refuses requests that do not fit the stay', async () => {
      await expect(
        service.createRequest(
          anna,
          { kind: 'early_checkin', requestedTime: '10:00' },
          'req-key-0003',
        ),
      ).rejects.toMatchObject({ type: 'unprocessable', status: 422 });
      await expect(
        service.createRequest(
          anna,
          { kind: 'parking', requestedDate: '2026-12-24' },
          'req-key-0004',
        ),
      ).rejects.toMatchObject({ status: 422 });
    });

    it("follows the operations core's decision once the planner linked a case", async () => {
      const linked = (await openCase(db, cases, ANNA)).id;
      const routed = fakeConversations(() => [linked]);
      const { service: withCase } = makeService(db, { conversations: routed.port });
      const req = await withCase.createRequest(
        anna,
        { kind: 'late_checkout', requestedTime: '12:00' },
        'req-key-0005',
      );
      expect(req).toMatchObject({ caseId: linked, status: 'reviewing' });
      const { card, version } = await proposeTool(cases, linked, 'pms.approve_late_checkout', {
        reservationId: ANNA,
        until: '2026-11-29T12:00:00.000Z',
      });
      expect(card).toBeDefined();
      const pending = (await withCase.listRequests(anna)).data.find((r) => r.id === req.id);
      expect(pending?.status).toBe('reviewing');
      await approve(cases, linked, card?.approvalId ?? '', version);
      const decided = (await withCase.listRequests(anna)).data.find((r) => r.id === req.id);
      expect(decided).toMatchObject({ status: 'approved', decidedAt: NOW });
      await expect(withCase.cancelRequest(anna, req.id)).rejects.toMatchObject({
        type: 'invalid_transition',
      });
      const notes = await withCase.listNotifications(anna);
      expect(notes.data.some((n) => n.kind === 'request_update' && n.caseId === linked)).toBe(true);
    });
  });

  describe('notifications', () => {
    it("derives the guest's own notifications and persists read state per id", async () => {
      const list = await service.listNotifications(anna);
      expect(list.data.length).toBeGreaterThan(0);
      for (const n of list.data) GuestNotificationSchema.parse(n);
      const first = list.data[0];
      if (!first) throw new Error('no notification');
      expect(first.readAt).toBeNull();
      await expect(service.markNotificationRead(sarah, first.id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(service.markNotificationRead(anna, 'ntf_doesnotexist01')).rejects.toMatchObject({
        status: 404,
      });
      const read = await service.markNotificationRead(anna, first.id);
      expect(read.readAt).toBe(NOW);
      const again = await service.listNotifications(anna);
      expect(again.data.find((n) => n.id === first.id)?.readAt).toBe(NOW);
      const sarahs = await service.listNotifications(sarah);
      expect(sarahs.data.map((n) => n.id)).not.toContain(first.id);
    });

    it('emits clear guest-safe notifications for escalate, cancel and reopen case history events', async () => {
      const c = (await service.listCases(anna)).data[0];
      if (!c) throw new Error('expected a guest case');
      const events = [
        {
          id: 'evt_escalate01',
          type: 'case.state_changed',
          occurredAt: '2026-11-28T10:05:00.000Z',
          data: {
            caseId: c.caseId,
            from: 'investigating',
            to: 'needs_human',
            reason: 'escalated_by_staff',
            escalation: { reason: 'guest_request', detail: 'INTERNAL escalation detail' },
            waitingOn: null,
            nextEvent: null,
          },
        },
        {
          id: 'evt_policyapproval01',
          type: 'case.state_changed',
          occurredAt: '2026-11-28T10:06:00.000Z',
          data: {
            caseId: c.caseId,
            from: 'investigating',
            to: 'needs_human',
            reason: 'approval_required',
            escalation: { reason: 'policy', detail: 'INTERNAL policy reason' },
            waitingOn: null,
            nextEvent: null,
          },
        },
        {
          id: 'evt_cancel01',
          type: 'case.state_changed',
          occurredAt: '2026-11-28T10:10:00.000Z',
          data: {
            caseId: c.caseId,
            from: 'needs_human',
            to: 'cancelled',
            reason: 'cancelled_by_staff',
            escalation: null,
            waitingOn: null,
            nextEvent: null,
          },
        },
        {
          id: 'evt_reopen01',
          type: 'case.state_changed',
          occurredAt: '2026-11-28T10:15:00.000Z',
          data: {
            caseId: c.caseId,
            from: 'cancelled',
            to: 'investigating',
            reason: 'reopened_by_staff',
            escalation: null,
            waitingOn: null,
            nextEvent: null,
          },
        },
      ] as unknown as DomainEvent[];
      const derived = deriveNotifications(anna, ANNA, [{ view: c, events }], []);
      expect(derived.map((n) => n.title)).toEqual([
        `${c.topic}: reopened`,
        `${c.topic}: closed`,
        `${c.topic}: with our team`,
      ]);
      expect(JSON.stringify(derived)).not.toContain('INTERNAL');
    });
  });

  describe('backup code release (SEC-005)', () => {
    const readsFor = async (ids: readonly string[]) =>
      (
        await db
          .select({ n: sql<number>`count(*)::int` })
          .from(accessSecretReads)
          .where(
            and(
              eq(accessSecretReads.tenantId, TENANT),
              inArray(accessSecretReads.secretId, [...ids]),
            ),
          )
      )[0]?.n ?? 0;

    it('releases nothing before a person approved it', async () => {
      await expect(service.revealBackupCode(anna)).rejects.toMatchObject({
        type: 'policy_denied',
        status: 403,
      });
    });

    it('after approval: only the verified guest of that reservation, inside the stay window, audited', async () => {
      const access = (await openCase(db, cases, ANNA, 'access')).id;
      const { actionId, card, version } = await proposeTool(
        cases,
        access,
        'locks.release_backup_code',
        {
          reservationId: ANNA,
          lockId: 'slk-test-1',
        },
      );
      if (!card) throw new Error('release needs an approval card');
      // Proposed and awaiting approval is not enough.
      await expect(service.revealBackupCode(anna)).rejects.toMatchObject({ type: 'policy_denied' });
      await approve(cases, access, card.approvalId, version);
      expect((await service.stay(anna)).access.backupCodeAvailable).toBe(true);

      const ownSecretIds = (
        await db
          .select({ id: accessSecrets.id, status: accessSecrets.status })
          .from(accessSecrets)
          .where(and(eq(accessSecrets.tenantId, TENANT), eq(accessSecrets.reservationId, ANNA)))
      ).map((r) => r.id);
      const readsBefore = await readsFor(ownSecretIds);
      const release = GuestBackupCodeReleaseSchema.parse(await service.revealBackupCode(anna));
      expect(release.codes.length).toBeGreaterThan(0);
      expect(release.codes.every((c) => c.kind === 'door_code')).toBe(true);
      const expected = await codesOf(db, ANNA);
      expect(release.codes.every((c) => expected.includes(c.code))).toBe(true);
      expect(await readsFor(ownSecretIds)).toBeGreaterThan(readsBefore);
      const [audit] = await db
        .select({ purpose: accessSecretReads.purpose, actor: accessSecretReads.actor })
        .from(accessSecretReads)
        .where(
          and(
            eq(accessSecretReads.tenantId, TENANT),
            sql`${accessSecretReads.purpose} like 'backup code release%'`,
          ),
        )
        .orderBy(sql`${accessSecretReads.id} desc`)
        .limit(1);
      expect(audit?.purpose).toContain(actionId);
      expect(audit?.actor).toMatchObject({ kind: 'guest', id: ANNA });
      expect(JSON.stringify(audit).includes(release.codes[0]?.code ?? '∅')).toBe(false);

      // Anna's approval never releases anything to Sarah.
      await expect(service.revealBackupCode(sarah)).rejects.toMatchObject({
        type: 'policy_denied',
      });
      // Outside the booking window (after check-out, inside the link grace) nothing is released.
      const { service: late } = makeService(db, { now: '2026-12-01T11:00:00.000Z' });
      await expect(
        late.revealBackupCode(await guestCtx(db, ANNA, '2026-12-01T11:00:00.000Z')),
      ).rejects.toMatchObject({ type: 'policy_denied' });
    });

    it('refuses when the sources disagree on the key box code (Studio 11)', async () => {
      const daniel = await guestCtx(db, DANIEL, '2026-11-28T15:00:00.000Z');
      const { service: s, cases: c } = makeService(db, { now: '2026-11-28T15:00:00.000Z' });
      const access = (await openCase(db, c, DANIEL, 'access')).id;
      const { card, version } = await proposeTool(c, access, 'locks.release_backup_code', {
        reservationId: DANIEL,
        lockId: 'slk-test-1',
      });
      if (!card) throw new Error('release needs an approval card');
      await approve(c, access, card.approvalId, version);
      await expect(s.revealBackupCode(daniel)).rejects.toMatchObject({
        type: 'policy_denied',
        detail: expect.stringContaining('disagree'),
      });
    });

    it('never releases future or expired keybox codes even after approval', async () => {
      const daniel = await guestCtx(db, DANIEL, '2026-11-28T15:00:00.000Z');
      const { service: s } = makeService(db, { now: '2026-11-28T15:00:00.000Z' });
      const keyboxes = and(
        eq(accessSecrets.tenantId, TENANT),
        eq(accessSecrets.kind, 'keybox_code'),
      );
      const rows = await db.select({ id: accessSecrets.id }).from(accessSecrets).where(keyboxes);
      expect(rows.length).toBeGreaterThan(0);
      for (const window of [
        { validFrom: new Date('2026-12-01T00:00:00Z'), validUntil: null },
        { validFrom: null, validUntil: new Date('2026-11-28T15:00:00Z') },
      ]) {
        await db.update(accessSecrets).set(window).where(keyboxes);
        try {
          const release = await s.revealBackupCode(daniel);
          expect(release.codes.some((c) => c.kind === 'key_box_code')).toBe(false);
        } catch (error) {
          expect(error).toMatchObject({
            type: 'policy_denied',
            detail: expect.stringContaining('No backup code is valid'),
          });
        }
      }
    });
  });

  describe('tenant isolation', () => {
    it('refuses a reservation id that exists in two tenants unless the credential names the tenant', async () => {
      const foreign = await addForeignTenant(database);
      await database.exec(`
        insert into reservations (tenant_id, source_lineage, id, unit_id, channel_name, lifecycle_state,
            payment_state, arrival_date, departure_date, check_in_time, check_out_time, check_in_at,
            check_out_at, time_zone, adults, children, infants, pets)
          select '${foreign.tenantId}', source_lineage, id, '${foreign.unitId}', channel_name,
            lifecycle_state, payment_state, arrival_date, departure_date, check_in_time,
            check_out_time, check_in_at, check_out_at, time_zone, adults, children, infants, pets
          from reservations where tenant_id = '${TENANT}' and id = '${LATER}';
      `);
      await expect(guestCtx(db, LATER)).rejects.toMatchObject({ type: 'guest_token_invalid' });
      const own = await resolveGuestContext(
        db,
        { reservationId: LATER, sessionId: 'x', tenantId: TENANT },
        { now: new Date(NOW) },
      );
      expect(own.tenantId).toBe(TENANT);
      const other = await resolveGuestContext(
        db,
        { reservationId: LATER, sessionId: 'y', tenantId: foreign.tenantId },
        { now: new Date(NOW) },
      );
      // The foreign guest sees the foreign stay, never TENANT's cases or requests.
      expect((await service.stay(other)).unit.name).toBe('Foreign flat');
      expect((await service.listCases(other)).data).toEqual([]);
      expect((await service.listRequests(other)).data).toEqual([]);
    });
  });
});
