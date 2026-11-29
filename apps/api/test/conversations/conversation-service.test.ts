import type { RequestContext } from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CentralRelay } from '../../../voice/apps/server/src/central/relay.js';
import { randomIds, type TurnInterpretationOutput } from '../../src/agent/index.js';
import { type Composition, composeCaseCore } from '../../src/composition.js';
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
  const data = dataOf(req.messages.at(-1)?.content ?? '') as { triggerTurn?: { text?: string } };
  if (req.schemaName === 'TurnInterpretation')
    return /heating/i.test(data.triggerTurn?.text ?? '')
      ? heating
      : { problems: [], intents: [], language: 'en', urgency: 'low' };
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
});
