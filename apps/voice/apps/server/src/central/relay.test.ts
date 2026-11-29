import { describe, expect, it } from 'vitest';
import type { CentralApi, ConversationFrame, SubmitTurnBody, TurnAck } from './client';
import { CentralError } from './client';
import { CentralRelay } from './relay';

const ack = (body: SubmitTurnBody, duplicate = false): TurnAck => ({
  accepted: true,
  conversationId: 'cnv-test',
  turnId: body.turnId,
  revision: body.revision,
  duplicate,
  runId: 'run-test',
  caseIds: ['cas-test'],
  problemIds: ['prb-test'],
  nextCursor: '2',
  acknowledgement: { text: "I've passed this to the team; they're reviewing it.", language: 'en' }
});

class FakeCentral implements CentralApi {
  submissions: SubmitTurnBody[] = [];
  failures: CentralError[] = [];
  frames: ConversationFrame[] = [];
  opened = 0;
  ended = 0;

  async openConversation() {
    this.opened += 1;
    return { conversationId: 'cnv-test', cursor: '0' };
  }
  async submitTurn(_token: string, _conversationId: string, body: SubmitTurnBody): Promise<TurnAck> {
    this.submissions.push(structuredClone(body));
    const failure = this.failures.shift();
    if (failure) throw failure;
    return ack(body);
  }
  async endConversation() { this.ended += 1; }
  async streamEvents(_token: string, _conversationId: string, cursor: string, onFrame: (frame: ConversationFrame) => void, signal: AbortSignal): Promise<string> {
    for (const frame of this.frames) onFrame(frame);
    return new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(cursor), { once: true });
    });
  }
}

const relayFor = (api: FakeCentral, spoken: string[]) => new CentralRelay({
  api,
  speaker: { say: (_session, text) => spoken.push(text) },
  retryDelaysMs: [0, 0],
  reconnectDelayMs: 0,
  newTurnId: () => 'trn-fixed',
  sleep: () => Promise.resolve()
});

describe('CentralRelay', () => {
  it('says nothing about submission on a central outage, then retries with the same turn id', async () => {
    const api = new FakeCentral();
    api.failures = [new CentralError(503, 'unavailable', true), new CentralError(null, 'network', true)];
    const spoken: string[] = [];
    const relay = relayFor(api, spoken);
    expect(await relay.attach('sess', 'guest-token', { language: 'en' })).toMatchObject({
      status: 'linked',
      conversationId: 'cnv-test',
    });
    await relay.guestTurn('sess', { text: 'the heating is not working', language: 'en' });
    await relay.idle();
    expect(api.submissions).toHaveLength(3);
    expect(new Set(api.submissions.map(s => `${s.turnId}:${s.revision}`))).toEqual(new Set(['trn-fixed:1']));
    expect(spoken[0]).toMatch(/still trying|not passed on yet/i);
    expect(spoken.at(-1)).toBe("I've passed this to the team; they're reviewing it.");
    expect(spoken.join(' ')).not.toMatch(/submitted|ticket/i);
    await relay.shutdown();
  });

  it('uses an honest degraded line when the central API never accepts the turn', async () => {
    const api = new FakeCentral();
    api.failures = [new CentralError(400, 'validation_failed', false)];
    const spoken: string[] = [];
    const relay = relayFor(api, spoken);
    await relay.attach('sess', 'guest-token', { language: 'en' });
    await relay.guestTurn('sess', { text: 'the heating is not working', language: 'en' });
    expect(api.submissions).toHaveLength(1);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/couldn't reach the team|not passed on/i);
    expect(spoken[0]).not.toMatch(/submitted|ticket/i);
    await relay.shutdown();
  });

  it('speaks confirmed assistant updates only when they arrive on the conversation stream', async () => {
    const api = new FakeCentral();
    api.frames = [{
      id: '7', type: 'response.final', occurredAt: '2026-11-29T00:00:00.000Z',
      data: { runId: 'run-test', turnId: 'trn-assistant', text: 'A colleague is reviewing it now.', language: 'en', cards: [], sourceIds: [] }
    }];
    const spoken: string[] = [];
    const relay = relayFor(api, spoken);
    await relay.attach('sess', 'guest-token', { language: 'en' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(spoken).toEqual(['A colleague is reviewing it now.']);
    await relay.detach('sess', 'completed');
    expect(api.ended).toBe(1);
  });
});

it('resumes SSE after the last delivered frame even when the stream breaks', async () => {
  const api = new FakeCentral();
  const cursors: string[] = [];
  api.streamEvents = async (_token, _conversation, cursor, onFrame, signal) => {
    cursors.push(cursor);
    if (cursors.length === 1) {
      onFrame({ id: '7', type: 'response.final', occurredAt: new Date().toISOString(),
        data: { text: 'The team is reviewing it.' } });
      throw new CentralError(null, 'network', true);
    }
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }));
  };
  const spoken: string[] = [];
  const relay = relayFor(api, spoken);
  await relay.attach('sess', 'guest-token', { language: 'en' });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cursors).toEqual(['0', '7']);
  expect(spoken).toEqual(['The team is reviewing it.']);
  await relay.shutdown();
});

for (const type of ['response.final', 'handoff.required', 'run.failed']) for (const lost of [false, true]) it(`holds early ${type} until its source turn ACK (${lost ? 'lost' : 'delayed'})`, async () => {
  const api = new FakeCentral();
  let emit!: (frame: ConversationFrame) => void;
  api.streamEvents = async (_t, _c, cursor, onFrame, signal) => {
    emit = onFrame;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }));
  };
  let finish!: (value: TurnAck) => void;
  let reject!: (error: CentralError) => void;
  api.submitTurn = async (_t, _c, body) => {
    api.submissions.push(body);
    return new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  };
  const spoken: string[] = [];
  const relay = new CentralRelay({ api, speaker: { say: (_s, line) => spoken.push(line) }, retryDelaysMs: [], newTurnId: () => 'trn-fixed' });
  await relay.attach('sess', 'token', { language: 'en' });
  const submitted = relay.guestTurn('sess', { text: 'heating broken', language: 'en' });
  await Promise.resolve();
  emit({ id: '9', type, occurredAt: new Date().toISOString(), data: {
    turnId: 'trn-assistant', sourceTurnId: 'trn-fixed', text: 'A colleague is reviewing it now.', guestMessage: 'A colleague is reviewing it now.'
  } });
  expect(spoken).toEqual([]);
  if (lost) reject(new CentralError(null, 'network', true));
  else finish(ack(api.submissions[0]!));
  await submitted;
  if (lost) expect(spoken.join(' ')).not.toContain('reviewing');
  else expect(spoken).toEqual([ack(api.submissions[0]!).acknowledgement!.text, 'A colleague is reviewing it now.']);
  await relay.shutdown();
});

it('retries a stored but failed ACK and degrades when processing never succeeds', async () => {
  const api = new FakeCentral();
  api.submitTurn = async (_t, _c, body) => {
    api.submissions.push(structuredClone(body));
    return { ...ack(body), processing: 'failed', acknowledgement: { text: 'saved, still trying', language: 'en' } };
  };
  const spoken: string[] = [];
  const relay = relayFor(api, spoken);
  await relay.attach('sess', 'token', { language: 'en' });
  await relay.guestTurn('sess', { text: 'broken heater', language: 'en' });
  expect(api.submissions).toHaveLength(3);
  expect(api.submissions.every(body => JSON.stringify(body) === JSON.stringify(api.submissions[0]))).toBe(true);
  expect(spoken).toHaveLength(2);
  expect(spoken[0]).toMatch(/still trying/);
  expect(spoken[1]).toMatch(/couldn't reach/);
  expect(spoken.join(' ')).not.toContain('reviewing');
  await relay.shutdown();
});


it('suppresses duplicate announcement when submitTurn ACK and SSE response.final emit the same reply', async () => {
  const api = new FakeCentral();
  let emit!: (frame: ConversationFrame) => void;
  api.streamEvents = async (_t, _c, cursor, onFrame, signal) => {
    emit = onFrame;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(cursor), { once: true }));
  };
  const spoken: string[] = [];
  const relay = relayFor(api, spoken);
  await relay.attach('sess', 'token', { language: 'en' });
  await Promise.resolve();
  const replyText = "I've passed this to the team; they're reviewing it.";
  await relay.guestTurn('sess', { text: 'heating broken', language: 'en' });
  emit({
    id: '10',
    type: 'response.final',
    occurredAt: new Date().toISOString(),
    data: { runId: 'run-test', turnId: 'trn-assistant-1', sourceTurnId: 'trn-fixed', text: replyText }
  });
  emit({
    id: '11',
    type: 'response.final',
    occurredAt: new Date().toISOString(),
    data: { runId: 'run-test', turnId: 'trn-assistant-1', text: replyText }
  });
  expect(spoken).toEqual([replyText]);
  await relay.shutdown();
});

it('reuses an active central conversationId and resolves canonical unitId from conversation scope', async () => {
  const api = new FakeCentral() as FakeCentral & Required<Pick<CentralApi, 'getConversation'>>;
  api.getConversation = async (_token, conversationId) => ({
    conversationId,
    cursor: '14',
    status: 'open',
    scope: { verification: 'verified', unitId: 'unit-vie-hof-12', reservationId: 'rsv-vie-12' }
  });
  const spoken: string[] = [];
  const relay = relayFor(api, spoken);
  expect(await relay.attach('sess-vie', 'token-vienna-guest', { language: 'it', conversationId: 'cnv-existing-vie' })).toEqual({
    status: 'linked',
    conversationId: 'cnv-existing-vie',
    unitId: 'unt-f7264edf7620',
    reservationId: 'rsv-vie-12'
  });
  expect(api.opened).toBe(0);
  expect(relay.conversationOf('sess-vie')).toBe('cnv-existing-vie');
  expect(relay.scopeOf('sess-vie')).toEqual({
    verification: 'verified',
    unitId: 'unt-f7264edf7620',
    reservationId: 'rsv-vie-12'
  });
  await relay.shutdown();
});
