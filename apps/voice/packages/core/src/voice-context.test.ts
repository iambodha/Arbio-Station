/**
 * Model-requested read-only house-context lookups (`onContextRequest` → `provideContext`).
 * Dummy data only; no network, no credentials.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SourceReference, VoiceContextResult } from '@arbio-station/voice-protocol';
import { SessionController } from './controller';
import { LIMITS } from './limits';
import { MemoryPersistence } from './persistence';
import { CONTEXT_LOOKUP, CONTEXT_MESSAGES } from './runtime';
import { createFakeContext, createFakeProviders, SYNTHETIC_UNIT, type FakeConnection } from './testing/fakes';

const blankets: SourceReference = {
  id: 'src-blankets', title: 'Synthetic house guide', page: 3, unitId: SYNTHETIC_UNIT, version: 'v1',
  excerpt: 'Spare blankets are in the bedroom wardrobe.', kind: 'house', maySpeak: true, mayDisplay: true
};
const privateNote: SourceReference = { ...blankets, id: 'src-private', excerpt: 'PRIVATE SENTINEL staff-only note.', maySpeak: false, mayDisplay: false };
const otherUnit: SourceReference = { ...blankets, id: 'src-other', unitId: 'other-unit', excerpt: 'OTHER UNIT SENTINEL.' };
const webResult: SourceReference = { ...blankets, id: 'src-web', kind: 'web', excerpt: 'WEB SENTINEL.' };

interface Response { connection: number; id: string; result: VoiceContextResult }
type Search = (query: string, unitId: string) => Promise<SourceReference[]>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function setup(options: { search?: Search; provideContext?: boolean; throwOnProvide?: boolean } = {}) {
  let clock = 1_000_000;
  const providers = createFakeProviders();
  const context = createFakeContext([blankets]);
  if (options.search) context.repository.search = options.search;
  const responses: Response[] = [];
  const base = providers.connectVoice.bind(providers);
  let connections = 0;
  providers.connectVoice = async (language, epoch, callbacks) => {
    const conn = await base(language, epoch, callbacks);
    const index = connections++;
    if (options.provideContext === false) return conn;
    return {
      ...conn,
      provideContext: (id: string, result: VoiceContextResult) => {
        if (options.throwOnProvide) throw new Error('fake provider failure');
        // Round-trip proves the result is plain JSON through the contract.
        responses.push({ connection: index, id, result: JSON.parse(JSON.stringify(result)) as VoiceContextResult });
      }
    };
  };
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: SYNTHETIC_UNIT, webOrigin: 'http://localhost:5173', now: () => clock });
  return {
    providers, context, controller, responses,
    advance: (ms: number) => { clock += ms; }
  };
}

async function joinedGuest(controller: SessionController, roles: ('guest' | 'human')[] = ['guest']) {
  const { session } = await controller.createSession({ language: 'en', humanLanguage: 'fr', transport: 'local' });
  const runtime = controller.runtime(session.id);
  for (const role of roles) { controller.store.join(session.id, role); await runtime.participantJoined(); }
  await runtime.settled();
  return { id: session.id, runtime, record: controller.store.get(session.id)! };
}

const voiceOf = (providers: ReturnType<typeof createFakeProviders>): FakeConnection => providers.open('voice').at(-1)!;
const ask = (voice: FakeConnection, id: unknown, query: unknown = 'Where are the spare blankets?') =>
  (voice.callbacks.onContextRequest as unknown as (request: unknown) => void)({ id, query });
const cancel = (voice: FakeConnection, ids: unknown) => (voice.callbacks.onContextCancelled as unknown as (ids: unknown) => void)(ids);
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

afterEach(() => { vi.useRealTimers(); });

describe('voice context lookup wiring', () => {
  it('registers lookup callbacks on the voice connection only', async () => {
    const h = setup();
    const { runtime } = await joinedGuest(h.controller, ['guest', 'human']);
    try {
      const voice = voiceOf(h.providers);
      expect(typeof voice.callbacks.onContextRequest).toBe('function');
      expect(typeof voice.callbacks.onContextCancelled).toBe('function');
      for (const stt of h.providers.open('stt')) {
        expect(stt.callbacks.onContextRequest).toBeUndefined();
        expect(stt.callbacks.onContextCancelled).toBeUndefined();
      }
    } finally { await runtime.end('operator', 'test'); }
  });

  it('answers from the session unit only with bounded speakable evidence and no supervisor inference', async () => {
    const longExcerpt = `Spare blankets are in the bedroom wardrobe. ${'More approved detail. '.repeat(200)}`;
    const search = vi.fn<Search>(async () => [
      privateNote, otherUnit, webResult,
      { id: 'malformed', excerpt: 'MALFORMED SENTINEL' } as unknown as SourceReference,
      { ...blankets, excerpt: longExcerpt, title: `T${'x'.repeat(400)}`, secret: 'EXTRA FIELD SENTINEL' } as unknown as SourceReference,
      { ...blankets }, // duplicate ID collapsed
      { ...blankets, id: 'src-empty', excerpt: '   \n ' },
      { ...blankets, id: 'src-2', excerpt: 'Towels are\non the shelf.' },
      { ...blankets, id: 'src-3', excerpt: 'The kettle is in the kitchen.' },
      { ...blankets, id: 'src-4', excerpt: 'BEYOND SOURCE BOUND.' }
    ]);
    const h = setup({ search });
    const { runtime, record } = await joinedGuest(h.controller);
    try {
      ask(voiceOf(h.providers), 'call-1', '  Where are\n\tthe spare blankets?  ');
      await runtime.settled();
      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledWith('Where are the spare blankets?', SYNTHETIC_UNIT, record.id);
      expect(h.providers.supervisorCalls).toHaveLength(0);
      expect(h.responses).toHaveLength(1);
      const { id, result } = h.responses[0]!;
      expect(id).toBe('call-1');
      expect(result.status).toBe('ok');
      expect(result.retryable).toBe(false);
      expect(result.message).toBe(CONTEXT_MESSAGES.ok);
      expect(result.sources.map(s => s.id)).toEqual(['src-blankets', 'src-2', 'src-3']);
      expect(result.sources.length).toBeLessThanOrEqual(CONTEXT_LOOKUP.maxSources);
      for (const source of result.sources) {
        expect(source.unitId).toBe(SYNTHETIC_UNIT);
        expect(source.maySpeak).toBe(true);
        expect(source.excerpt.length).toBeLessThanOrEqual(CONTEXT_LOOKUP.maxExcerptChars);
        expect(source.title.length).toBeLessThanOrEqual(CONTEXT_LOOKUP.maxTitleChars);
        expect(Object.keys(source).sort()).toEqual(['excerpt', 'id', 'kind', 'mayDisplay', 'maySpeak', 'page', 'title', 'unitId', 'version']);
      }
      expect(result.sources[1]!.excerpt).toBe('Towels are on the shelf.');
      const body = JSON.stringify(result);
      expect(body).toContain('bedroom wardrobe');
      expect(body).not.toMatch(/PRIVATE SENTINEL|OTHER UNIT SENTINEL|WEB SENTINEL|MALFORMED SENTINEL|EXTRA FIELD SENTINEL|BEYOND SOURCE BOUND/);
      // Observable evidence: status and source IDs, never the query or excerpt text.
      const answered = record.events.filter(e => e.type === 'context_lookup_answered');
      expect(answered).toHaveLength(1);
      expect(answered[0]!.detail).toMatchObject({ status: 'ok', sources: 3 });
      expect(JSON.stringify(record.events)).not.toMatch(/spare blankets|bedroom wardrobe/);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('returns not_found instead of leaking when only private, other-unit or web material matches', async () => {
    const h = setup({ search: async () => [privateNote, otherUnit, webResult] });
    const { runtime } = await joinedGuest(h.controller);
    try {
      ask(voiceOf(h.providers), 'call-nf');
      await runtime.settled();
      expect(h.responses).toHaveLength(1);
      expect(h.responses[0]!.result).toEqual({ status: 'not_found', retryable: false, message: CONTEXT_MESSAGES.not_found, sources: [] });
      expect(h.providers.supervisorCalls).toHaveLength(0);
    } finally { await runtime.end('operator', 'test'); }
  });

  it.each([
    ['rejected search', (): Promise<SourceReference[]> => Promise.reject(new Error('PRIVATE DB ERROR SENTINEL'))],
    ['synchronous throw', (): Promise<SourceReference[]> => { throw new Error('PRIVATE DB ERROR SENTINEL'); }],
    ['non-array result', async () => ({ rows: [blankets] }) as unknown as SourceReference[]],
    ['oversized result', async () => Array.from({ length: CONTEXT_LOOKUP.maxRepositoryResults + 1 }, (_, i) => ({ ...blankets, id: `s${i}` }))],
    ['wholly malformed result', async () => [{ id: 1 }, null, 'x'] as unknown as SourceReference[]]
  ])('fails closed with a terminal error on %s', async (_label, search) => {
    const h = setup({ search: search as Search });
    const { runtime } = await joinedGuest(h.controller);
    try {
      ask(voiceOf(h.providers), 'call-err');
      await runtime.settled();
      expect(h.responses).toHaveLength(1);
      expect(h.responses[0]!.result).toEqual({ status: 'error', retryable: false, message: CONTEXT_MESSAGES.error, sources: [] });
      expect(JSON.stringify(h.responses)).not.toContain('SENTINEL');
    } finally { await runtime.end('operator', 'test'); }
  });

  it('times out a slow repository with a terminal error and ignores its late result', async () => {
    const slow = deferred<SourceReference[]>();
    const h = setup({ search: () => slow.promise });
    const { runtime } = await joinedGuest(h.controller);
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      ask(voiceOf(h.providers), 'call-slow');
      await vi.advanceTimersByTimeAsync(CONTEXT_LOOKUP.timeoutMs - 1);
      expect(h.responses).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.responses).toHaveLength(1);
      expect(h.responses[0]!.result).toMatchObject({ status: 'error', retryable: false, sources: [] });
      slow.resolve([blankets]);
      await vi.advanceTimersByTimeAsync(10);
      expect(h.responses).toHaveLength(1);
    } finally { vi.useRealTimers(); await runtime.end('operator', 'test'); }
  });
});

describe('voice context lookup trust boundary and bounds', () => {
  it('drops requests without a valid real call ID and answers invalid queries with a terminal error', async () => {
    const search = vi.fn<Search>(async () => [blankets]);
    const h = setup({ search });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      for (const id of ['', ' spaced id ', 'x'.repeat(CONTEXT_LOOKUP.maxIdChars + 1), 42, null, undefined, { id: 'nested' }]) ask(voice, id);
      (voice.callbacks.onContextRequest as unknown as (r: unknown) => void)('not-an-object');
      await runtime.settled();
      expect(h.responses).toHaveLength(0);
      expect(runtime.stats.contextLookupsRejected).toBe(8);
      for (const [id, query] of [['q-empty', '   '], ['q-long', 'x'.repeat(CONTEXT_LOOKUP.maxQueryChars + 1)], ['q-type', 7], ['q-huge', 'y'.repeat(100_000)]] as const) ask(voice, id, query);
      await runtime.settled();
      expect(search).not.toHaveBeenCalled();
      expect(h.responses.map(r => r.id)).toEqual(['q-empty', 'q-long', 'q-type', 'q-huge']);
      for (const r of h.responses) expect(r.result).toEqual({ status: 'error', retryable: false, message: CONTEXT_MESSAGES.invalid, sources: [] });
    } finally { await runtime.end('operator', 'test'); }
  });

  it('accepts exactly the provider call-ID alphabet: 1–128 non-space printable ASCII', async () => {
    const h = setup();
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      const accepted = ['!', '~', `${'!'.repeat(127)}~`, 'function-call/7:ab_C.d', '"quoted"'];
      const rejected = ['!'.repeat(129), ' leading', 'trailing ', 'in side', 'tab\t', 'nl\n', '\x7F', '\x20', 'café', 'ü', '\u00A0nbsp'];
      expect(accepted[2]).toHaveLength(CONTEXT_LOOKUP.maxIdChars);
      // Sequential, each in a fresh window, so concurrency/rate bounds do not interfere.
      for (const id of [...accepted, ...rejected]) { h.advance(CONTEXT_LOOKUP.windowMs); ask(voice, id); await runtime.settled(); }
      expect(h.responses.map(r => r.id)).toEqual(accepted);
      expect(h.responses.every(r => r.result.status === 'ok')).toBe(true);
      expect(runtime.stats.contextLookupsRejected).toBe(rejected.length);
      // Cancellation uses the same alphabet: a malformed ID cannot cancel anything.
      const slow = deferred<SourceReference[]>();
      h.context.repository.search = () => slow.promise;
      h.advance(CONTEXT_LOOKUP.windowMs);
      ask(voice, 'cancel-target');
      await tick();
      cancel(voice, [' cancel-target', 'cancel-target ']);
      slow.resolve([blankets]);
      await runtime.settled();
      expect(h.responses.at(-1)!.id).toBe('cancel-target');
    } finally { await runtime.end('operator', 'test'); }
  });

  it('never returns history through the voice lookup, even when it is marked speakable', async () => {
    const speakableHistory: SourceReference = { ...blankets, id: 'src-history', kind: 'history', excerpt: 'HISTORY SENTINEL earlier case.', maySpeak: true, mayDisplay: true };
    const mixed = setup({ search: async () => [speakableHistory, blankets] });
    const a = await joinedGuest(mixed.controller);
    try {
      ask(voiceOf(mixed.providers), 'mixed');
      await a.runtime.settled();
      expect(mixed.responses[0]!.result.sources.map(s => [s.id, s.kind])).toEqual([['src-blankets', 'house']]);
      expect(JSON.stringify(mixed.responses)).not.toContain('HISTORY SENTINEL');
    } finally { await a.runtime.end('operator', 'test'); }

    const onlyHistory = setup({ search: async () => [speakableHistory] });
    const b = await joinedGuest(onlyHistory.controller);
    try {
      ask(voiceOf(onlyHistory.providers), 'history-only');
      await b.runtime.settled();
      expect(onlyHistory.responses[0]!.result).toEqual({ status: 'not_found', retryable: false, message: CONTEXT_MESSAGES.not_found, sources: [] });
    } finally { await b.runtime.end('operator', 'test'); }
  });

  it('only emits sources the provider result boundary accepts (IDs, pages, versions)', async () => {
    // Local mirror of the provider adapter's VoiceContextResult boundary (packages/providers).
    const providerBoundary = z.object({
      status: z.enum(['ok', 'not_found', 'error']), retryable: z.literal(false), message: z.string().max(4_000),
      sources: z.array(z.object({
        id: z.string().trim().min(1).max(240), title: z.string().trim().min(1).max(300),
        page: z.number().int().positive().max(10_000).optional(), unitId: z.string().trim().min(1).max(240),
        version: z.string().trim().min(1).max(160), excerpt: z.string().max(8_000),
        kind: z.enum(['house', 'history', 'web']), maySpeak: z.boolean(), mayDisplay: z.boolean()
      }).strict()).max(50)
    }).strict();
    const bad = (patch: Record<string, unknown>) => ({ ...blankets, excerpt: 'BAD SENTINEL', ...patch }) as unknown as SourceReference;
    const h = setup({
      search: async () => [
        bad({ id: 'p0', page: 0 }), bad({ id: 'pneg', page: -1 }), bad({ id: 'pfrac', page: 1.5 }), bad({ id: 'pbig', page: 10_001 }),
        bad({ id: 'pnan', page: Number.NaN }), bad({ id: 'v-blank', version: '   ' }), bad({ id: 'v-ctrl', version: '\u0000\u0001' }),
        bad({ id: ' padded ' }), bad({ id: 'with space' }), bad({ id: 'café' }), bad({ id: 'x'.repeat(101) }), bad({ id: '' }),
        { ...blankets, id: 'ok-max-page', page: 10_000, version: ' v2\n' },
        { ...blankets, id: 'y'.repeat(100), page: undefined, title: '\u0000\u0001' } as unknown as SourceReference,
        { ...blankets, id: 'doc-1#page-1-section-1', page: 1 }
      ]
    });
    const { runtime } = await joinedGuest(h.controller);
    try {
      ask(voiceOf(h.providers), 'boundary');
      await runtime.settled();
      const result = h.responses[0]!.result;
      expect(providerBoundary.safeParse(result).success).toBe(true);
      expect(result.sources.map(s => s.id)).toEqual(['ok-max-page', 'y'.repeat(100), 'doc-1#page-1-section-1']);
      expect(result.sources[0]).toMatchObject({ page: 10_000, version: 'v2' });
      expect(result.sources[1]).not.toHaveProperty('page');
      expect(result.sources[1]!.title).toBe('House information');
      expect(JSON.stringify(result)).not.toContain('BAD SENTINEL');
      // Every answered source stays linkable to the assistant transcript.
      voiceOf(h.providers).callbacks.onTranscript({ participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Answer.', sourceIds: result.sources.map(s => s.id), delivery: 'generated', provider: 'fake', modeEpoch: 0, final: true });
      expect(h.controller.store.get(runtime.sessionId)!.transcript.at(-1)!.sourceIds).toEqual(result.sources.map(s => s.id));
    } finally { await runtime.end('operator', 'test'); }
  });

  it('answers calls beyond the per-connection budget with a terminal error and no repository work', async () => {
    const search = vi.fn<Search>(async () => [blankets]);
    const h = setup({ search });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      for (let i = 0; i < CONTEXT_LOOKUP.maxPerConnection; i += 1) {
        h.advance(CONTEXT_LOOKUP.windowMs); // keep the per-window rate out of the way
        ask(voice, `budget-${i}`);
        await runtime.settled();
      }
      expect(search).toHaveBeenCalledTimes(CONTEXT_LOOKUP.maxPerConnection);
      expect(h.responses.every(r => r.result.status === 'ok')).toBe(true);
      h.advance(CONTEXT_LOOKUP.windowMs);
      ask(voice, 'over-budget-1'); ask(voice, 'over-budget-2');
      await runtime.settled();
      expect(search).toHaveBeenCalledTimes(CONTEXT_LOOKUP.maxPerConnection);
      expect(h.responses.slice(-2)).toEqual(['over-budget-1', 'over-budget-2'].map(id => ({
        connection: 0, id, result: { status: 'error', retryable: false, message: CONTEXT_MESSAGES.busy, sources: [] }
      })));
      // Stale guards still apply: after leaving AI mode an over-budget call gets nothing.
      const before = h.responses.length;
      await h.controller.setMode(runtime.sessionId, 'direct', 'operator');
      ask(voice, 'over-budget-after-switch');
      await runtime.settled();
      expect(h.responses).toHaveLength(before);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('answers a duplicate/replayed call ID only once', async () => {
    const search = vi.fn<Search>(async () => [blankets]);
    const h = setup({ search });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      ask(voice, 'dup'); ask(voice, 'dup');
      await runtime.settled();
      ask(voice, 'dup');
      await runtime.settled();
      expect(search).toHaveBeenCalledTimes(1);
      expect(h.responses.map(r => r.id)).toEqual(['dup']);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('bounds concurrency and rate with immediate terminal busy errors, then recovers after the window', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    const search = vi.fn<Search>(() => { const d = deferred<SourceReference[]>(); pending.push(d); return d.promise; });
    const h = setup({ search });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      for (let i = 0; i < CONTEXT_LOOKUP.maxActive; i += 1) ask(voice, `active-${i}`);
      ask(voice, 'over-active');
      await tick();
      expect(search).toHaveBeenCalledTimes(CONTEXT_LOOKUP.maxActive);
      expect(h.responses).toEqual([{ connection: 0, id: 'over-active', result: { status: 'error', retryable: false, message: CONTEXT_MESSAGES.busy, sources: [] } }]);
      for (const d of pending) d.resolve([blankets]);
      await runtime.settled();
      // Exhaust the per-window budget sequentially (concurrency is free again each time).
      let started = CONTEXT_LOOKUP.maxActive;
      while (started < CONTEXT_LOOKUP.maxPerWindow) {
        ask(voice, `seq-${started}`); started += 1;
        await tick(); pending.at(-1)!.resolve([blankets]); await runtime.settled();
      }
      ask(voice, 'over-rate');
      await runtime.settled();
      expect(search).toHaveBeenCalledTimes(CONTEXT_LOOKUP.maxPerWindow);
      expect(h.responses.at(-1)).toMatchObject({ id: 'over-rate', result: { status: 'error', message: CONTEXT_MESSAGES.busy, retryable: false } });
      h.advance(CONTEXT_LOOKUP.windowMs);
      ask(voice, 'after-window');
      await tick(); pending.at(-1)!.resolve([blankets]); await runtime.settled();
      expect(h.responses.at(-1)).toMatchObject({ id: 'after-window', result: { status: 'ok' } });
    } finally { await runtime.end('operator', 'test'); }
  });

  it('bounds model-influenced evidence events per connection', async () => {
    const h = setup();
    const { runtime, record } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      for (let i = 0; i < 500; i += 1) ask(voice, '');
      const rejected = record.events.filter(e => e.type === 'context_lookup_rejected');
      expect(rejected.length).toBe(CONTEXT_LOOKUP.maxLoggedPerConnection);
      expect(record.storageLimited).toBeFalsy();
    } finally { await runtime.end('operator', 'test'); }
  });

  it('tolerates a provider without provideContext and a provider that throws on response', async () => {
    const quiet = setup({ provideContext: false });
    const a = await joinedGuest(quiet.controller);
    ask(voiceOf(quiet.providers), 'no-response-path');
    await a.runtime.settled();
    expect(a.runtime.stats.contextLookupsAnswered).toBe(0);
    expect(a.runtime.stats.contextLookupsDropped).toBe(1);
    await a.runtime.end('operator', 'test');

    const failing = setup({ throwOnProvide: true });
    const b = await joinedGuest(failing.controller);
    ask(voiceOf(failing.providers), 'throws');
    await b.runtime.settled();
    expect(b.record.events.some(e => e.type === 'provider_error' && e.detail?.code === 'context_response_failed')).toBe(true);
    expect(b.runtime.stats.contextLookupsAnswered).toBe(0);
    await b.runtime.end('operator', 'test');
  });
});

describe('voice context lookup lifecycle and staleness', () => {
  async function pendingLookup(roles: ('guest' | 'human')[] = ['guest']) {
    const slow = deferred<SourceReference[]>();
    const search = vi.fn<Search>(() => slow.promise);
    const h = setup({ search });
    const session = await joinedGuest(h.controller, roles);
    const voice = voiceOf(h.providers);
    ask(voice, 'pending-1');
    await tick();
    expect(search).toHaveBeenCalledTimes(1);
    return { ...h, ...session, voice, slow, search };
  }

  it.each(['direct', 'translated'] as const)('drops a pending lookup when the operator switches to %s mode', async mode => {
    const p = await pendingLookup(['guest', 'human']);
    try {
      await p.controller.setMode(p.id, mode, 'operator');
      p.slow.resolve([blankets]);
      await p.runtime.settled();
      expect(p.responses).toHaveLength(0);
      expect(p.runtime.stats.contextLookupsDropped).toBeGreaterThanOrEqual(1);
      // The closed AI connection cannot start new lookups either.
      ask(p.voice, 'late-after-switch');
      await p.runtime.settled();
      expect(p.search).toHaveBeenCalledTimes(1);
      expect(p.responses).toHaveLength(0);
    } finally { await p.runtime.end('operator', 'test'); }
  });

  it('drops pending lookups on a guest or operator stop, but not on a human-only stop', async () => {
    const guestStop = await pendingLookup(['guest', 'human']);
    try {
      guestStop.runtime.stop('guest');
      guestStop.slow.resolve([blankets]);
      await guestStop.runtime.settled();
      expect(guestStop.responses).toHaveLength(0);
      // A call inside the stopped turn's halt window belongs to that turn and is not served.
      ask(guestStop.voice, 'inside-halt');
      await guestStop.runtime.settled();
      expect(guestStop.responses).toHaveLength(0);
      // After the halt window, a new request is a new turn and is answered.
      guestStop.advance(LIMITS.stopSuppressMs);
      ask(guestStop.voice, 'after-halt');
      await tick(); await guestStop.runtime.settled();
      expect(guestStop.search).toHaveBeenCalledTimes(2);
    } finally { await guestStop.runtime.end('operator', 'test'); }

    const operatorStop = await pendingLookup(['guest', 'human']);
    try {
      operatorStop.runtime.stop('operator');
      operatorStop.slow.resolve([blankets]);
      await operatorStop.runtime.settled();
      expect(operatorStop.responses).toHaveLength(0);
    } finally { await operatorStop.runtime.end('operator', 'test'); }

    const humanStop = await pendingLookup(['guest', 'human']);
    try {
      humanStop.runtime.stop('human'); // human's own playback only; the AI turn is unaffected
      humanStop.slow.resolve([blankets]);
      await humanStop.runtime.settled();
      expect(humanStop.responses.map(r => r.id)).toEqual(['pending-1']);
    } finally { await humanStop.runtime.end('operator', 'test'); }
  });

  it('drops lookups of a provider-interrupted turn but serves a request from the new turn', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    const h = setup({ search: () => { const d = deferred<SourceReference[]>(); pending.push(d); return d.promise; } });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      ask(voice, 'old-turn');
      await tick();
      voice.callbacks.onInterrupted?.();
      ask(voice, 'new-turn');
      await tick();
      for (const d of pending) d.resolve([blankets]);
      await runtime.settled();
      expect(h.responses.map(r => r.id)).toEqual(['new-turn']);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('honours provider cancellation for the same connection only, and fails safe on oversized lists', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    const h = setup({ search: () => { const d = deferred<SourceReference[]>(); pending.push(d); return d.promise; } });
    const { runtime } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      ask(voice, 'keep'); ask(voice, 'cancel-me');
      await tick();
      cancel(voice, 'cancel-me'); // not an array: ignored
      cancel(voice, [42, null, 'unknown-id', 'cancel-me']);
      for (const d of pending) d.resolve([blankets]);
      await runtime.settled();
      expect(h.responses.map(r => r.id)).toEqual(['keep']);

      ask(voice, 'a'); ask(voice, 'b');
      await tick();
      cancel(voice, Array.from({ length: CONTEXT_LOOKUP.maxCancelIds + 1 }, (_, i) => `x${i}`));
      for (const d of pending) d.resolve([blankets]);
      await runtime.settled();
      expect(h.responses.map(r => r.id)).toEqual(['keep']);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('drops pending lookups on shutdown and end without responding or hanging', async () => {
    const p = await pendingLookup();
    await p.controller.shutdown();
    p.slow.resolve([blankets]);
    await p.runtime.settled();
    expect(p.responses).toHaveLength(0);
    ask(p.voice, 'after-shutdown');
    await p.runtime.settled();
    expect(p.search).toHaveBeenCalledTimes(1);

    const q = await pendingLookup();
    await q.controller.end(q.id, 'operator', 'test');
    // No repository resolution is needed for cleanup to complete.
    await q.runtime.settled();
    expect(q.responses).toHaveLength(0);
  });

  it('isolates a rejoined voice connection from the old connection while preserving restored history', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    // The background supervisor searches too (typed text below); only lookup queries are held.
    const search = vi.fn<Search>(query => {
      if (query !== 'Where are the spare blankets?') return Promise.resolve([]);
      const d = deferred<SourceReference[]>(); pending.push(d); return d.promise;
    });
    const lookupSearches = () => search.mock.calls.filter(([query]) => query === 'Where are the spare blankets?').length;
    const h = setup({ search });
    const { id, runtime } = await joinedGuest(h.controller);
    try {
      runtime.handleText('guest', 'The bedroom radiator is cold.', 'en');
      await runtime.settled();
      const first = voiceOf(h.providers);
      ask(first, 'old-call');
      await tick();
      h.controller.store.leave(id, 'guest');
      await runtime.participantLeft();
      expect(first.closed).toBe(true);
      h.controller.store.join(id, 'guest');
      await runtime.participantJoined();
      await runtime.settled();
      const second = voiceOf(h.providers);
      expect(second).not.toBe(first);
      expect(second.restored.at(-1)?.map(i => i.text)).toContain('The bedroom radiator is cold.');
      // Old connection: its pending result and any late request are both inert.
      pending[0]!.resolve([blankets]);
      ask(first, 'old-late-call');
      await runtime.settled();
      expect(h.responses).toHaveLength(0);
      expect(lookupSearches()).toBe(1);
      // The same provider call ID on the new connection is a new, correlated request.
      ask(second, 'old-call');
      await tick(); pending.at(-1)!.resolve([blankets]); await runtime.settled();
      expect(h.responses).toEqual([expect.objectContaining({ connection: 1, id: 'old-call', result: expect.objectContaining({ status: 'ok' }) })]);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('does not route a voice that returned to AI mode answers for lookups of the earlier AI epoch', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    const h = setup({ search: () => { const d = deferred<SourceReference[]>(); pending.push(d); return d.promise; } });
    const { id, runtime, record } = await joinedGuest(h.controller, ['guest', 'human']);
    try {
      const first = voiceOf(h.providers);
      ask(first, 'epoch-0');
      await tick();
      await h.controller.setMode(id, 'direct', 'operator');
      await h.controller.setMode(id, 'ai', 'operator');
      await runtime.settled();
      expect(record.modeEpoch).toBe(2);
      const second = voiceOf(h.providers);
      expect(second).not.toBe(first);
      pending[0]!.resolve([blankets]);
      await runtime.settled();
      expect(h.responses).toHaveLength(0);
      ask(second, 'epoch-2');
      await tick(); pending.at(-1)!.resolve([blankets]); await runtime.settled();
      expect(h.responses.map(r => [r.connection, r.id])).toEqual([[1, 'epoch-2']]);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('drops a lookup made obsolete by a typed guest turn: no answer, no evidence record, no source linkage', async () => {
    const pending: ReturnType<typeof deferred<SourceReference[]>>[] = [];
    // The background supervisor also searches for typed text; only lookup queries are held.
    const search = vi.fn<Search>(query => {
      if (query !== 'Where are the spare blankets?') return Promise.resolve([]);
      const d = deferred<SourceReference[]>(); pending.push(d); return d.promise;
    });
    const h = setup({ search });
    const { runtime, record } = await joinedGuest(h.controller, ['guest', 'human']);
    try {
      const voice = voiceOf(h.providers);
      ask(voice, 'old-turn-call');
      await tick();
      // Human text is not part of the AI conversation and must not touch the pending lookup.
      expect(runtime.handleText('human', 'Hallo?', 'fr')).toBe('not_in_conversation');
      expect(runtime.stats.contextLookupsDropped).toBe(0);
      // The guest types a new turn: the pending lookup is dropped before the text is sent.
      expect(runtime.handleText('guest', 'Actually, never mind the blankets.', 'en')).toBeNull();
      expect(voice.texts).toEqual(['Actually, never mind the blankets.']);
      pending[0]!.resolve([blankets]);
      await runtime.settled();
      expect(h.responses).toHaveLength(0);
      expect(record.events.some(e => e.type === 'context_lookup_answered')).toBe(false);
      expect(record.events.some(e => e.type === 'context_lookup_dropped' && e.detail?.reason === 'typed_turn')).toBe(true);
      voice.callbacks.onTranscript({ participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Claim.', sourceIds: ['src-blankets'], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: true });
      expect(record.transcript.at(-1)!.sourceIds).toEqual([]);
      // A call issued by the new typed turn is served normally and becomes linkable.
      ask(voice, 'new-turn-call');
      await tick(); pending.at(-1)!.resolve([blankets]); await runtime.settled();
      expect(h.responses.map(r => [r.id, r.result.status])).toEqual([['new-turn-call', 'ok']]);
      voice.callbacks.onTranscript({ participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'The wardrobe.', sourceIds: ['src-blankets'], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: true });
      expect(record.transcript.at(-1)!.sourceIds).toEqual(['src-blankets']);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('links assistant transcript items only to source IDs delivered as speakable evidence to that connection', async () => {
    const h = setup({ search: async () => [blankets, privateNote, otherUnit] });
    const { id, runtime, record } = await joinedGuest(h.controller);
    try {
      const voice = voiceOf(h.providers);
      const say = (conn: FakeConnection, text: string, final: boolean, sourceIds: string[], modeEpoch = 0) =>
        conn.callbacks.onTranscript({ participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text, sourceIds, delivery: 'generated', provider: 'fake', modeEpoch, final });
      // Before any delivered evidence, claimed IDs are not linked.
      say(voice, 'Unfounded claim.', true, ['src-blankets']);
      expect(record.transcript.at(-1)!.sourceIds).toEqual([]);
      ask(voice, 'link-call');
      await runtime.settled();
      expect(h.responses[0]!.result.sources.map(s => s.id)).toEqual(['src-blankets']);
      // Partial without IDs, then a later partial/final carrying delivered + undelivered IDs.
      say(voice, 'The blankets', false, []);
      say(voice, 'The blankets are in', false, ['src-blankets', 'src-private', 'src-other', 'src-blankets', 'invented-id']);
      say(voice, 'The blankets are in the bedroom wardrobe.', true, []);
      const answer = record.transcript.filter(item => item.role === 'arbio-station' && item.final).at(-1)!;
      expect(answer.text).toBe('The blankets are in the bedroom wardrobe.');
      expect(answer.sourceIds).toEqual(['src-blankets']);
      // A fresh item linking directly on creation.
      say(voice, 'As I said, the wardrobe.', true, ['src-blankets']);
      expect(record.transcript.at(-1)!.sourceIds).toEqual(['src-blankets']);
      // A later voice connection does not inherit the earlier connection's delivered evidence.
      await h.controller.setMode(id, 'direct', 'operator');
      await h.controller.setMode(id, 'ai', 'operator');
      await runtime.settled();
      const next = voiceOf(h.providers);
      expect(next).not.toBe(voice);
      say(next, 'Claim on a new connection.', true, ['src-blankets'], record.modeEpoch);
      expect(record.transcript.at(-1)!.text).toBe('Claim on a new connection.');
      expect(record.transcript.at(-1)!.sourceIds).toEqual([]);
    } finally { await runtime.end('operator', 'test'); }
  });

  it('keeps the private supervisor pipeline running on guest speech while lookups bypass it', async () => {
    const h = setup();
    h.providers.supervisorResult = { action: 'answer', text: 'PRIVATE STAFF PROSE SENTINEL', sourceIds: ['src-blankets'], uncertainties: [] };
    const { runtime, record } = await joinedGuest(h.controller);
    try {
      const stt = h.providers.open('stt').find(c => c.options.role === 'guest')!;
      stt.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'original', language: 'en', text: 'Where are the blankets?', sourceIds: [], delivery: 'received', provider: 'fake-stt', modeEpoch: 0, final: true });
      await runtime.settled();
      expect(h.providers.supervisorCalls).toHaveLength(1);
      expect(record.guidance.some(g => g.status === 'applied')).toBe(true);
      ask(voiceOf(h.providers), 'lookup-after-guidance');
      await runtime.settled();
      expect(h.providers.supervisorCalls).toHaveLength(1);
      expect(h.responses).toHaveLength(1);
      expect(JSON.stringify(h.responses)).not.toContain('PRIVATE STAFF PROSE SENTINEL');
    } finally { await runtime.end('operator', 'test'); }
  });
});
