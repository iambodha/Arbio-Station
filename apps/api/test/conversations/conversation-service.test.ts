import { randomUUID } from 'node:crypto';
import type { RequestContext } from '@arbio-station/contracts';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CentralRelay } from '../../../voice/apps/server/src/central/relay.js';
import {
  interpretTurnRules,
  randomIds,
  type TurnInterpretationOutput,
} from '../../src/agent/index.js';
import {
  createGuestTokens,
  GUEST_TOKEN_AUDIENCE,
  GUEST_TOKEN_ISSUER,
} from '../../src/auth/guest-token.js';
import { type Composition, composeCaseCore, workerContext } from '../../src/composition.js';
import { ConversationService, guestLine } from '../../src/conversations/index.js';
import { conversationEvents } from '../../src/conversations/schema.js';
import { type FakeResponder, fakeError } from '../../src/llm/index.js';
import { scopesFor } from '../../src/policy/index.js';
import { dataOf, fakeGateway, planJson } from '../agent/plans.js';
import { type ImportedDb, importedDatabase, TENANT, TEST_CIPHER } from '../evidence/fixture.js';

/**
 * Service-level behaviour of the conversations module on the real services (W1 pack, W2, W3a):
 * a central failure never yields a "passed to the team" claim and the same turn id retries it;
 * access codes never reach storage or the model; confirm-before-case waits for consent.
 */

const S01 = 'rsv-3eeb36b503f1';
const OBSERVED_AT = '2026-11-29T08:00:00.000Z';
const TOKEN_SECRET = 'test-guest-token-secret-at-least-32-bytes';
const FOREIGN_TENANT = 'ten_foreign001' as RequestContext['tenantId'];

const prompts: string[] = [];
const heating: TurnInterpretationOutput = {
  problems: [
    {
      ref: 'p1',
      category: 'heating_hot_water',
      object: { kind: 'building_system', label: 'heating' },
      room: null,
      symptom: 'not working',
      status: 'reported',
      safetyRisk: false,
      since: null,
      vulnerableGuests: false,
      quote: 'the heating is not working',
    },
  ],
  intents: [{ kind: 'report_problem', problemRef: 'p1', text: 'the heating is not working' }],
  language: 'en',
  urgency: 'high',
};
const respond: FakeResponder = (req) => {
  const content = req.messages.map((m) => m.content).join('\n');
  prompts.push(content);
  const data = dataOf(req.messages.at(-1)?.content ?? '') as {
    triggerTurn?: { text?: string };
    case?: { category?: string } | null;
    problems?: { category: string; objectLabel: string | null }[];
  };
  if (req.schemaName === 'TurnInterpretation') {
    const text = data.triggerTurn?.text ?? '';
    if (/heating/i.test(text) && !/wi.?fi/i.test(text) && !/lock/i.test(text)) return heating;
    const fbProblem = data.problems?.[0];
    return interpretTurnRules(text, {
      fallbackObject: fbProblem
        ? {
            category:
              fbProblem.category as TurnInterpretationOutput['problems'][number]['category'],
            label: fbProblem.objectLabel,
            kind: 'building_system',
          }
        : null,
      languageHint: 'en',
    });
  }
  if (req.schemaName === 'Plan') return planJson({ proposedActions: [] });
  return fakeError('provider_error', `unexpected task ${req.schemaName}`);
};

const guestActor = {
  kind: 'guest',
  guestId: null,
  reservationId: S01,
  sessionId: 'guest-session',
  verification: 'guest_link',
} as const;
const guest: RequestContext = {
  tenantId: TENANT as RequestContext['tenantId'],
  actor: guestActor,
  scopes: scopesFor(guestActor),
  correlationId: 'cor_conversations',
};

describe('ConversationService', () => {
  let imported: ImportedDb;
  let core: Composition;
  let failIntake = false;
  let svc: ConversationService;
  const guestTokens = createGuestTokens({
    secret: TOKEN_SECRET,
    clock: { now: () => new Date(OBSERVED_AT) },
    checkOutOf: () => new Date(Date.parse(OBSERVED_AT) + 7 * 86_400_000),
    tenantId: TENANT as RequestContext['tenantId'],
  });
  const foreignGuestTokens = createGuestTokens({
    secret: TOKEN_SECRET,
    clock: { now: () => new Date(OBSERVED_AT) },
    checkOutOf: () => new Date(Date.parse(OBSERVED_AT) + 7 * 86_400_000),
    tenantId: FOREIGN_TENANT,
  });
  let n = 0;
  const turn = (text: string, id = `trn_service${String(++n).padStart(6, '0')}`) => ({
    schemaVersion: 1 as const,
    turnId: id,
    revision: 1,
    speaker: 'guest' as const,
    text: { original: text, language: 'en' },
    final: true,
    observedAt: OBSERVED_AT,
  });

  beforeAll(async () => {
    imported = await importedDatabase();
    core = composeCaseCore({
      db: imported.database.db,
      cipher: TEST_CIPHER,
      gateway: fakeGateway(respond).gateway,
    });
    svc = new ConversationService({
      db: imported.database.db,
      cases: core.cases,
      intelligence: core.intelligence,
      intake: {
        intake: async (...args) => {
          if (failIntake) throw new Error('database unavailable');
          return core.intake.intake(...args);
        },
      },
      ids: randomIds,
      now: () => new Date().toISOString(),
      guestTokens,
    });
  }, 120_000);
  afterAll(async () => {
    await imported?.database.close();
  });

  it('a central failure is acknowledged as pending, never as passed on; the same turn id retries it', async () => {
    const { conversation } = await svc.create(guest, { channel: 'voice', language: 'en' });
    const body = turn('the heating is not working');
    failIntake = true;
    const first = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    expect(first.caseIds).toEqual([]);
    expect(first.runId).toBeNull();
    expect(first.acknowledgement?.text).toBe(guestLine('saved_not_passed', 'en').text);
    expect(first.acknowledgement?.text).not.toMatch(/passed this to the team|submitted|received/i);

    failIntake = false;
    const retry = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    expect(retry.duplicate).toBe(true);
    expect(retry.caseIds).toHaveLength(1);
    expect(retry.acknowledgement?.text).toBe(guestLine('passed_to_team', 'en').text);
    // Now settled: a third replay is a pure duplicate (no second case).
    const third = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    expect(third).toEqual({ ...retry, duplicate: true });
    await svc.idle();
  }, 120_000);

  it('real central intake failure is retried automatically by voice with the identical turn', async () => {
    const { conversation } = await svc.create(guest, { channel: 'voice', language: 'en' });
    const bodies: unknown[] = [];
    const spoken: string[] = [];
    failIntake = true;
    const relay = new CentralRelay({
      api: {
        openConversation: async () => ({ conversationId: conversation.id, cursor: '0' }),
        submitTurn: async (_token, id, body) => {
          bodies.push(structuredClone(body));
          const result = await svc.submitTurn(guest, id, body, `${body.turnId}:${body.revision}`);
          failIntake = false;
          return result;
        },
        streamEvents: async (_token, _id, cursor, _listener, signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve(cursor), { once: true }),
          ),
        endConversation: async () => {},
      },
      speaker: { say: (_id, text) => spoken.push(text) },
      retryDelaysMs: [0],
      sleep: async () => {},
    });
    await relay.attach('voice-retry', 'token', { language: 'en' });
    await relay.guestTurn('voice-retry', { text: 'the heating is not working', language: 'en' });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(spoken[0]).toMatch(/still trying/);
    expect(spoken.at(-1)).toBe(guestLine('passed_to_team', 'en').text);
    await relay.shutdown();
    await svc.idle();
  }, 120_000);

  it('pages more than 1000 durable frames before concurrent live delivery', async () => {
    const { conversation } = await svc.create(guest, { channel: 'voice', language: 'en' });
    const rows = Array.from({ length: 1205 }, (_, index) => {
      const seq = index + 1;
      const occurredAt = OBSERVED_AT;
      return {
        tenantId: TENANT,
        conversationId: conversation.id,
        seq,
        type: 'run.started',
        occurredAt,
        frame: {
          resource: 'run' as const,
          action: 'started' as const,
          eventId: `evt_backlog${seq}`,
          id: String(seq),
          type: 'run.started' as const,
          occurredAt,
          data: { runId: 'run-backlog' },
        },
      };
    });
    await imported.database.db.insert(conversationEvents).values(rows);
    const ids: number[] = [];
    for await (const frame of svc.replayBacklog(guest, conversation.id, '0')) {
      ids.push(Number(frame.id));
      if (ids.length === 1000) {
        const first = rows[0];
        if (!first) throw new Error('expected a stored conversation frame');
        const live = { ...first, seq: 1206, frame: { ...first.frame, id: '1206' } };
        await imported.database.db.insert(conversationEvents).values(live);
      }
    }
    expect(ids).toEqual(Array.from({ length: 1205 }, (_, i) => i + 1));
    const live = await svc.replay(guest, conversation.id, '1205');
    expect(live.map((f) => f.id)).toEqual(['1206']);
  }, 120_000);

  it('access codes never reach stored turns or the model (SEC-005)', async () => {
    const { conversation } = await svc.create(guest, { channel: 'web_chat', language: 'en' });
    prompts.length = 0;
    const body = turn('the door code is 482913 and the heating is not working');
    await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    await svc.idle();
    const turns = await svc.listTurns(guest, conversation.id, {});
    const stored = turns.data.find((t) => t.id === body.turnId);
    expect(stored?.text.original).toMatch(/heating/);
    expect(JSON.stringify(turns)).not.toContain('482913');
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.join('\n')).not.toContain('482913');
    const frames = await svc.replay(guest, conversation.id, undefined);
    expect(JSON.stringify(frames)).not.toContain('482913');
  }, 120_000);

  it('confirm-before-case asks first and opens the case on the consent turn', async () => {
    const { conversation } = await svc.create(guest, {
      channel: 'voice',
      language: 'en',
      confirmBeforeCase: true,
    });
    const report = turn('the heating is not working again');
    const asked = await svc.submitTurn(guest, conversation.id, report, `${report.turnId}:1`);
    expect(asked.caseIds).toEqual([]);
    expect(asked.acknowledgement?.text).toBe(guestLine('confirm_case', 'en').text);
    const frames = await svc.replay(guest, conversation.id, undefined);
    expect(frames.map((f) => f.type)).toContain('clarification.required');

    const yes = turn('Yes, pass it on');
    const consent = await svc.submitTurn(guest, conversation.id, yes, `${yes.turnId}:1`);
    expect(consent.caseIds).toHaveLength(1);
    expect(consent.acknowledgement?.text).toBe(guestLine('passed_to_team', 'en').text);
    await svc.idle();
  }, 120_000);

  it('ending a conversation never resolves its cases and closes it for new turns', async () => {
    const { conversation } = await svc.create(guest, { channel: 'voice', language: 'en' });
    const body = turn('the heating is not working at all');
    const ack = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    await svc.idle();
    const ended = await svc.end(guest, conversation.id, { reason: 'caller_hung_up' });
    expect(ended.status).toBe('ended');
    const status = await svc.status(guest, conversation.id);
    expect(status.cases.map((c) => c.status)).not.toContain('resolved');
    expect(status.cases.map((c) => c.caseId)).toEqual(expect.arrayContaining(ack.caseIds));
    const late = turn('hello?');
    await expect(
      svc.submitTurn(guest, conversation.id, late, `${late.turnId}:1`),
    ).rejects.toMatchObject({ type: 'conversation_closed' });
  }, 120_000);

  it('completeIdentity rejects cross-tenant and tenantless guest tokens and accepts same-tenant tokens', async () => {
    const serviceActor = {
      kind: 'service',
      serviceId: 'voice',
      keyId: 'voice-key-1',
    } as const;
    const voiceService: RequestContext = {
      tenantId: TENANT as RequestContext['tenantId'],
      actor: serviceActor,
      scopes: scopesFor(serviceActor),
      correlationId: 'cor_identity',
    };
    const { conversation } = await svc.create(voiceService, { channel: 'voice', language: 'en' });
    expect(conversation.scope.verification).toBe('unverified');

    const { token: foreignToken } = await foreignGuestTokens.issue(S01);
    const crossTenant = await svc.completeIdentity(voiceService, conversation.id, {
      method: 'guest_link',
      token: foreignToken,
    });
    expect(crossTenant).toMatchObject({ verified: false, failureReason: 'no_match' });
    expect(crossTenant.capabilities.discloseStayDetails).toBe(false);

    const legacyToken = await new SignJWT({ scope: 'guest' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(GUEST_TOKEN_ISSUER)
      .setAudience(GUEST_TOKEN_AUDIENCE)
      .setSubject(S01)
      .setJti(randomUUID())
      .setExpirationTime(Math.floor(Date.parse(OBSERVED_AT) / 1000) + 3600)
      .sign(new TextEncoder().encode(TOKEN_SECRET));
    const tenantless = await svc.completeIdentity(voiceService, conversation.id, {
      method: 'guest_link',
      token: legacyToken,
    });
    expect(tenantless).toMatchObject({ verified: false, failureReason: 'no_match' });

    const { token: validToken } = await guestTokens.issue(S01);
    const verified = await svc.completeIdentity(voiceService, conversation.id, {
      method: 'guest_link',
      token: validToken,
    });
    expect(verified).toMatchObject({
      verified: true,
      failureReason: null,
      scope: { verification: 'verified', reservationId: S01 },
    });
    expect(verified.capabilities.discloseStayDetails).toBe(true);
  }, 120_000);

  it('enforces staff team scoping on case-linked conversations while allowing owning team and elevated staff', async () => {
    const { conversation } = await svc.create(guest, { channel: 'web_chat', language: 'en' });
    const body = turn('the heating is not working in the bedroom');
    const ack = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    await svc.idle();
    const [caseId] = ack.caseIds;
    if (!caseId) throw new Error('expected linked case');

    const staffContext = (
      staffId: string,
      team: RequestContext['actor'] extends { kind: 'staff' } ? never : string,
      roles: readonly ('member' | 'lead' | 'senior' | 'manager' | 'admin')[],
      tenantId: RequestContext['tenantId'] = TENANT as RequestContext['tenantId'],
    ): RequestContext => {
      const actor = {
        kind: 'staff' as const,
        staffId,
        team: team as 'guest_comm_de_at' | 'finops',
        roles: [...roles],
        sessionId: `sess_${staffId}`,
        mfaVerified: true as const,
      };
      return {
        tenantId,
        actor,
        scopes: scopesFor(actor),
        correlationId: `cor_${staffId}`,
      };
    };

    const elevatedAdmin = staffContext('admin.one', 'finops', ['admin']);
    const ownerTeam = (await core.cases.snapshot(elevatedAdmin, caseId)).case.owner.team;
    const outsiderTeam = ownerTeam === 'finops' ? 'guest_comm_de_at' : 'finops';

    const owningMember = staffContext('owner.member', ownerTeam, ['member']);
    const outsiderMember = staffContext('outsider.member', outsiderTeam, ['member']);
    const outsiderLead = staffContext('outsider.lead', outsiderTeam, ['lead']);
    const elevatedSenior = staffContext('outsider.senior', outsiderTeam, ['lead', 'senior']);
    const foreignTenantAdmin = staffContext('foreign.admin', ownerTeam, ['admin'], FOREIGN_TENANT);

    expect((await svc.list(owningMember, { caseId })).data.map((c) => c.id)).toContain(
      conversation.id,
    );
    expect((await svc.list(owningMember, {})).data.map((c) => c.id)).toContain(conversation.id);
    expect((await svc.get(owningMember, conversation.id)).id).toBe(conversation.id);

    for (const outsider of [outsiderMember, outsiderLead]) {
      expect(await svc.list(outsider, { caseId })).toEqual({
        data: [],
        meta: { nextCursor: null, limit: 50, hasMore: false },
      });
      expect((await svc.list(outsider, {})).data.map((c) => c.id)).not.toContain(conversation.id);
      await expect(svc.get(outsider, conversation.id)).rejects.toMatchObject({
        status: 404,
        type: 'not_found',
      });
      await expect(svc.listTurns(outsider, conversation.id, {})).rejects.toMatchObject({
        status: 404,
        type: 'not_found',
      });
      await expect(svc.status(outsider, conversation.id)).rejects.toMatchObject({
        status: 404,
        type: 'not_found',
      });
      await expect(svc.assertReadable(outsider, conversation.id)).rejects.toMatchObject({
        status: 404,
        type: 'not_found',
      });
      await expect(
        svc.requestHandoff(outsider, conversation.id, { reason: 'guest_request' }),
      ).rejects.toMatchObject({ status: 404, type: 'not_found' });
      await expect(
        svc.end(outsider, conversation.id, { reason: 'completed' }),
      ).rejects.toMatchObject({ status: 404, type: 'not_found' });
    }

    expect((await svc.list(elevatedSenior, { caseId })).data.map((c) => c.id)).toContain(
      conversation.id,
    );
    expect((await svc.get(elevatedSenior, conversation.id)).id).toBe(conversation.id);

    expect(await svc.list(foreignTenantAdmin, { caseId })).toEqual({
      data: [],
      meta: { nextCursor: null, limit: 50, hasMore: false },
    });
    await expect(svc.get(foreignTenantAdmin, conversation.id)).rejects.toMatchObject({
      status: 404,
      type: 'not_found',
    });
  }, 120_000);

  it('enriches intake with body.report (categoryHint, urgency, selfHelpTried)', async () => {
    const { conversation } = await svc.create(guest, { channel: 'web_chat', language: 'en' });
    const body = {
      ...turn('Something in the kitchen will not turn on'),
      report: {
        categoryHint: 'equipment' as const,
        urgency: 'urgent' as const,
        selfHelpTried: ['Checked wall switch', 'Checked power plug'],
      },
    };
    const ack = await svc.submitTurn(guest, conversation.id, body, `${body.turnId}:1`);
    expect(ack.caseIds).toHaveLength(1);
    const snap = await core.cases.snapshot(workerContext(guest), ack.caseIds[0] ?? '');
    expect(snap.case.category).toBe('equipment');
    expect(snap.case.priority).toBe('high');
    expect(snap.problems[0]?.facts.summary).toContain('Checked wall switch');
    await svc.idle();
  }, 120_000);

  it('passes active session.conversation.caseIds context on follow-up turns without blocking new problems', async () => {
    const { conversation } = await svc.create(guest, { channel: 'web_chat', language: 'en' });
    const first = turn('the heating is not working');
    const ack1 = await svc.submitTurn(guest, conversation.id, first, `${first.turnId}:1`);
    expect(ack1.caseIds).toHaveLength(1);
    await svc.idle();

    // Follow-up turn without explicit about.caseId inherits active case context ("still nothing").
    const second = turn('still nothing');
    const ack2 = await svc.submitTurn(guest, conversation.id, second, `${second.turnId}:1`);
    expect(ack2.caseIds).toEqual(ack1.caseIds);
    await svc.idle();

    // A distinct new problem in the same conversation opens a new case rather than clarifying.
    const third = turn('the front door lock is broken');
    const ack3 = await svc.submitTurn(guest, conversation.id, third, `${third.turnId}:1`);
    expect(ack3.caseIds).toHaveLength(1);
    expect(ack3.caseIds[0]).not.toBe(ack1.caseIds[0]);
    await svc.idle();
  }, 120_000);

  it('pushes channel filter into SQL WHERE before limit/offset in list()', async () => {
    const staffActor: RequestContext['actor'] = {
      kind: 'staff',
      staffId: 'lena.hartmann',
      team: 'guest_comm_de_at',
      roles: ['lead'],
      sessionId: 'staff-sess',
      mfaVerified: true,
    };
    const staff: RequestContext = {
      tenantId: TENANT as RequestContext['tenantId'],
      actor: staffActor,
      scopes: scopesFor(staffActor),
      correlationId: 'cor_staff_list',
    };
    const webConv = await svc.create(guest, { channel: 'web_chat', language: 'en' });
    for (let i = 0; i < 4; i++) {
      await svc.create(guest, { channel: 'voice', language: 'en' });
    }
    const page1 = await svc.list(staff, { channel: 'web_chat', limit: 1 });
    expect(page1.data).toHaveLength(1);
    expect(page1.data[0]?.channel).toBe('web_chat');
    // Walk pages to confirm webConv is found and every returned item matches channel='web_chat'.
    const seenIds = new Set(page1.data.map((c) => c.id));
    let cursor = page1.meta.nextCursor;
    while (cursor) {
      const next = await svc.list(staff, { channel: 'web_chat', limit: 2, cursor });
      expect(next.data.every((c) => c.channel === 'web_chat')).toBe(true);
      for (const c of next.data) seenIds.add(c.id);
      cursor = next.meta.nextCursor;
    }
    expect(seenIds.has(webConv.conversation.id)).toBe(true);
  }, 120_000);

  it('wires optional answerGuest with matching sourceTurnId/turnId and honest ungrounded handoff', async () => {
    const calls: { reservationId: string; conversationId: string; question: string }[] = [];
    const qaSvc = new ConversationService({
      db: imported.database.db,
      cases: core.cases,
      intelligence: Object.assign({}, core.intelligence, {
        answerGuest: async (
          _ctx: RequestContext,
          req: {
            reservationId: string;
            conversationId: string;
            question: string;
            language: string;
          },
        ) => {
          calls.push(req);
          if (/checkout/i.test(req.question)) {
            return {
              text: 'Checkout is at 11:00.',
              sourceIds: ['src_houserules01'],
              needsHandoff: false,
            };
          }
          return { text: null, sourceIds: [], needsHandoff: true };
        },
      }),
      intake: core.intake,
      ids: randomIds,
      now: () => new Date().toISOString(),
    });
    const { conversation } = await qaSvc.create(guest, { channel: 'web_chat', language: 'en' });
    const q1 = turn('What time is checkout?');
    const ack1 = await qaSvc.submitTurn(guest, conversation.id, q1, `${q1.turnId}:1`);
    expect(ack1.caseIds).toEqual([]);
    expect(ack1.acknowledgement?.text).toBe('Checkout is at 11:00.');
    expect(calls[0]).toMatchObject({
      reservationId: S01,
      conversationId: conversation.id,
    });
    const frames = await qaSvc.replay(guest, conversation.id, '0');
    const finalFrame = frames.find((f) => f.type === 'response.final');
    expect(finalFrame?.type === 'response.final' && finalFrame.data.sourceTurnId).toBe(ack1.turnId);
    expect(finalFrame?.type === 'response.final' && finalFrame.data.sourceIds).toEqual([
      'src_houserules01',
    ]);
    const turns = await qaSvc.listTurns(guest, conversation.id, {});
    expect(
      turns.data.some(
        (t) =>
          t.speaker === 'assistant' &&
          t.id === (finalFrame?.type === 'response.final' ? finalFrame.data.turnId : null) &&
          t.text.original === 'Checkout is at 11:00.',
      ),
    ).toBe(true);

    // Ungrounded question opens a low-priority info case and gives an honest handoff reply.
    const q2 = turn('Where is the moon shuttle?');
    const ack2 = await qaSvc.submitTurn(guest, conversation.id, q2, `${q2.turnId}:1`);
    expect(ack2.caseIds).toHaveLength(1);
    expect(ack2.acknowledgement?.text).toBe(
      "I don't have that information \u2014 I've asked the team.",
    );
    const snap = await core.cases.snapshot(workerContext(guest), ack2.caseIds[0] ?? '');
    expect(snap.case.priority).toBe('low');
    expect(snap.case.category).toBe('other');
    await qaSvc.idle();
  }, 120_000);
});
