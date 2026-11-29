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
    expect(await relay.attach('sess', 'guest-token', { language: 'en' })).toBe('linked');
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
