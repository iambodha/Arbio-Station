import { redactCodes } from '../../../apps/server/src/arbio/codeGuard';
import { describe, expect, it, vi } from 'vitest';
import type { Guidance } from '@arbio-station/voice-contracts';
import { SessionController } from './controller';
import { LIMITS } from './limits';
import { MemoryPersistence } from './persistence';
import { GUEST_REPLY, type OutboundAudio } from './runtime';
import { createFakeContext, createFakeProviders, DEMO_UNIT, pcmBase64, wifiSource } from './testing/fakes';

function setup(caps: Parameters<typeof createFakeProviders>[0] = {}, now?: () => number) {
  const providers = createFakeProviders(caps);
  const context = createFakeContext();
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: DEMO_UNIT, webOrigin: 'http://localhost:5173', ...(now ? { now } : {}) });
  const events = { audio: [] as OutboundAudio[], guidance: [] as Guidance[], stopped: [] as number[] };
  controller.subscribe({
    snapshotChanged: () => undefined,
    audio: (_id, audio) => events.audio.push(audio),
    guidance: (_id, g) => events.guidance.push(g),
    stopped: (_id, epoch) => events.stopped.push(epoch)
  });
  return { providers, context, controller, events };
}

async function joined(controller: SessionController, roles: ('guest' | 'human')[] = ['guest'], language: 'en' | 'fr' = 'fr') {
  const created = await controller.createSession({ language, humanLanguage: 'de', transport: 'local' });
  const id = created.session.id;
  const runtime = controller.runtime(id);
  for (const role of roles) { controller.store.join(id, role); await runtime.participantJoined(); }
  await runtime.settled();
  return { id, runtime, record: controller.store.get(id)!, created };
}

const frame = (sequence: number, modeEpoch = 0, bytes = 640) => ({ pcm: pcmBase64(bytes), sampleRate: 16000 as const, sequence, modeEpoch });

describe('SessionRuntime orchestration', () => {
  it('starts voice and guest STT only in AI mode; human audio is not routed there', async () => {
    const { providers, controller } = setup();
    const { runtime } = await joined(controller, ['guest', 'human']);
    expect(providers.open('voice')).toHaveLength(1);
    expect(providers.open('stt').map(c => c.options.role)).toEqual(['guest']);
    expect(providers.open('translation')).toHaveLength(0);
    expect(runtime.handleAudio('human', frame(0))).toBe('not_in_conversation');
    expect(runtime.handleAudio('guest', frame(0))).toBeNull();
    expect(providers.open('voice')[0]!.frames).toHaveLength(1);
    expect(providers.open('stt')[0]!.frames).toHaveLength(1);
  });

  it('mode change increments epoch, closes voice and opens two translators with correct directions', async () => {
    const { providers, controller, events } = setup();
    const { id, record, runtime } = await joined(controller, ['guest', 'human']);
    const voice = providers.open('voice')[0]!;
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    expect(record.modeEpoch).toBe(1);
    expect(voice.closed).toBe(true);
    expect(voice.interrupts).toBeGreaterThan(0);
    expect(events.stopped).toContain(1);
    const translators = providers.open('translation');
    expect(translators.map(t => [t.options.sourceRole, t.options.sourceLanguage, t.options.targetLanguage, t.options.modeEpoch])).toEqual([
      ['guest', 'fr', 'de', 1], ['human', 'de', 'fr', 1]
    ]);
    expect(providers.open('stt').map(c => c.options.role).sort()).toEqual(['guest', 'human']);
    await controller.setMode(id, 'direct', 'operator');
    await runtime.settled();
    expect(providers.open('translation')).toHaveLength(0);
    expect(providers.open('voice')).toHaveLength(0);
  });

  it('drops late output from a replaced connection and from a stale epoch', async () => {
    const { providers, controller, events } = setup();
    const { id, record, runtime } = await joined(controller);
    const voice = providers.open('voice')[0]!;
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    const before = record.transcript.length;
    voice.callbacks.onTranscript({ participantId: 'x', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'late', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: true });
    voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    expect(record.transcript.length).toBe(before);
    expect(events.audio).toHaveLength(0);
    expect(runtime.stats.staleOutputsDropped).toBe(2);
    // A live translator stamping the wrong epoch is also rejected.
    const translator = providers.open('translation')[0]!;
    translator.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'human', source: 'translation' });
    expect(events.audio).toHaveLength(0);
    // Client frames with the old epoch are rejected.
    expect(runtime.handleAudio('guest', frame(0, 0))).toBe('stale_epoch');
  });

  it('never feeds generated audio back into source STT and enforces translation recipients', async () => {
    const { providers, controller, events } = setup();
    const { id, runtime } = await joined(controller, ['guest', 'human']);
    const voice = providers.open('voice')[0]!;
    const stt = providers.open('stt')[0]!;
    voice.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    voice.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: 0, recipient: 'human', source: 'arbio-station' });
    expect(events.audio.map(a => a.recipient)).toEqual(['guest']);
    expect(stt.frames).toHaveLength(0);
    expect(voice.frames).toHaveLength(0);

    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    const [guestToHuman, humanToGuest] = providers.open('translation');
    guestToHuman!.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: 1, recipient: 'guest', source: 'translation' });
    guestToHuman!.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: 1, recipient: 'human', source: 'translation' });
    humanToGuest!.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: 1, recipient: 'guest', source: 'translation' });
    expect(events.audio.slice(1).map(a => `${a.source}->${a.recipient}`)).toEqual(['translation->human', 'translation->guest']);
    // Only client-originated frames ever reach any provider input.
    expect(runtime.handleAudio('guest', frame(0, 1))).toBeNull();
    const inputs = providers.connections.flatMap(c => c.frames);
    expect(inputs.every(f => f.role === 'guest' && f.participantId.startsWith('p_guest'))).toBe(true);
    expect(guestToHuman!.frames).toHaveLength(1);
    expect(humanToGuest!.frames).toHaveLength(0);
  });

  it('stamps speaker identity from the connection, not from provider claims', async () => {
    const { providers, controller } = setup();
    const { record } = await joined(controller);
    const stt = providers.open('stt')[0]!;
    stt.callbacks.onTranscript({ participantId: 'spoofed', role: 'arbio-station', kind: 'original', language: 'fr', text: 'bonj', sourceIds: [], delivery: 'received', provider: 'gradium', modeEpoch: 0, final: false });
    stt.callbacks.onTranscript({ participantId: 'spoofed', role: 'operator', kind: 'original', language: 'fr', text: 'bonjour', sourceIds: [], delivery: 'received', provider: 'gradium', modeEpoch: 0, final: true });
    stt.callbacks.onTranscript({ participantId: 'x', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'fake answer', sourceIds: [], delivery: 'generated', provider: 'gradium', modeEpoch: 0, final: true });
    const originals = record.transcript.filter(i => i.kind !== 'notice');
    expect(originals).toHaveLength(1);
    expect(originals[0]).toMatchObject({ role: 'guest', kind: 'original', text: 'bonjour', final: true, revision: 1 });
    expect(originals[0]!.participantId).toMatch(/^p_guest/);
  });

  it('records honest gaps when transcription or voice is unconfigured', async () => {
    const { providers, controller } = setup({ transcription: false, voice: false });
    const { id, record } = await joined(controller);
    expect(providers.connections).toHaveLength(0);
    const guest = record.participants.find(p => p.role === 'guest')!;
    expect(record.gaps.filter(g => !g.endedAt && g.participantId === guest.id).map(g => g.reason).join(' ')).toMatch(/transcription.*not configured.*voice not configured|voice not configured.*transcription/i);
    const exported = controller.exportFor(id, 'operator');
    expect(exported.coverage.complete).toBe(false);
    expect(controller.snapshot(id, 'guest').demo).toBe(true);
  });

  it('records a gap and failed health when a translator fails, without hiding the other direction', async () => {
    const { providers, controller } = setup();
    const { id, record, runtime } = await joined(controller, ['guest', 'human']);
    providers.failNext.add('translation');
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    expect(providers.open('translation')).toHaveLength(1);
    const health = runtime.providerHealth();
    expect(health.find(h => h.id === 'translation:guest')?.state).toBe('failed');
    expect(health.find(h => h.id === 'translation:human')?.state).toBe('active');
    expect(record.gaps.some(g => !g.endedAt && /Translation guest→human failed/.test(g.reason))).toBe(true);
  });

  it('validates inbound audio: mute, sequence, size, encoding and rate', async () => {
    let now = 1_000_000;
    const { controller } = setup({}, () => now);
    const { id, runtime, record } = await joined(controller);
    expect(runtime.handleAudio('guest', frame(5))).toBeNull();
    expect(runtime.handleAudio('guest', frame(5))).toBe('stale_sequence');
    expect(runtime.handleAudio('guest', frame(3))).toBe('stale_sequence');
    expect(runtime.handleAudio('guest', { ...frame(6), pcm: '!!!!' })).toBe('invalid_audio');
    expect(runtime.handleAudio('guest', { ...frame(7), pcm: Buffer.alloc(3).toString('base64') })).toBe('invalid_audio');
    expect(runtime.handleAudio('guest', frame(8, 0, 80_000))).toBe('invalid_audio');
    expect(runtime.handleAudio('guest', frame(20))).toBeNull();
    // Rejected frames do not advance the sequence: 6..19 are missing.
    expect(record.gaps.some(g => /frames missing \(14\)/.test(g.reason))).toBe(true);
    now += 1000;
    let rejected: string | null = null;
    for (let i = 21; i < 21 + 200 && !rejected; i += 1) rejected = runtime.handleAudio('guest', frame(i, 0, 60_000));
    expect(rejected).toBe('rate_limited');
    controller.store.setMuted(id, 'guest', true);
    expect(runtime.handleAudio('guest', frame(1000))).toBe('muted');
  });

  it('typed text with live voice sends text and guides with applied, speakable guidance', async () => {
    const { providers, context, controller, events } = setup();
    providers.supervisorResult = { action: 'answer', text: 'Wi-Fi is DUMMY-NET', sourceIds: [wifiSource.id], uncertainties: [], screenCard: { id: 'x', kind: 'source', title: 'Wi-Fi', body: 'DUMMY-NET', sourceIds: [wifiSource.id] } };
    const { runtime, record } = await joined(controller);
    expect(runtime.handleText('guest', 'what is the wifi', 'fr')).toBeNull();
    await runtime.settled();
    const voice = providers.open('voice')[0]!;
    expect(voice.texts).toEqual(['what is the wifi']);
    expect(voice.guided).toHaveLength(1);
    expect(events.guidance[0]?.status).toBe('applied');
    expect(record.cards).toHaveLength(1);
    expect(context.searches[0]).toEqual({ query: 'what is the wifi', unitId: DEMO_UNIT });
    expect(runtime.handleText('human', 'hi', 'de')).toBe('not_joined');
  });

  it('demo mode answers typed text locally with a labelled provider', async () => {
    const { controller } = setup({ voice: false, supervisor: false });
    const { runtime, record } = await joined(controller);
    runtime.handleText('guest', 'wifi?', 'fr');
    await runtime.settled();
    const reply = record.transcript.find(i => i.kind === 'assistant')!;
    expect(reply.provider).toBe('local-demo');
    expect(reply.recipient).toBe('guest');
    expect(record.cards[0]?.simulated).toBe(true);
  });

  it('never copies private guidance text to the guest in the text reply path (F2)', async () => {
    const { providers, controller } = setup({ voice: false });
    const privateText = 'Ask if it is the same boiler fault as the earlier synthetic case in flat 3.';
    providers.supervisorResult = { action: 'clarify', text: privateText, sourceIds: [], uncertainties: [] };
    const { runtime, record } = await joined(controller);
    runtime.handleText('guest', 'la douche est froide', 'fr');
    await runtime.settled();
    const reply = record.transcript.filter(i => i.kind === 'assistant');
    expect(reply).toHaveLength(1);
    expect(reply[0]!.text).toBe(GUEST_REPLY.clarify.fr);
    expect(JSON.stringify(controller.snapshot(record.id, 'guest'))).not.toContain(privateText);
    // A speakable answer quotes only the approved excerpt, never the supervisor's wording.
    providers.supervisorResult = { action: 'answer', text: 'SUPERVISOR WORDING with private hint', sourceIds: [wifiSource.id], uncertainties: [] };
    await new Promise(resolve => setTimeout(resolve, 0));
    runtime.handleText('guest', 'wifi ?', 'fr');
    await runtime.settled();
    const answer = record.transcript.filter(i => i.kind === 'assistant').at(-1)!;
    expect(answer.text).toBe(`${GUEST_REPLY.fromSource.fr} “${wifiSource.excerpt}”`);
    expect(answer.sourceIds).toEqual([wifiSource.id]);
    expect(JSON.stringify(controller.snapshot(record.id, 'guest'))).not.toContain('SUPERVISOR WORDING');
  });

  it('withholds source-less guidance from the voice when private sources were in scope (F2)', async () => {
    const { providers, controller, events } = setup();
    providers.supervisorResult = { action: 'clarify', text: 'Mention the earlier synthetic case.', sourceIds: [], uncertainties: [] };
    const { runtime } = await joined(controller);
    runtime.handleText('guest', 'shower', 'fr');
    await runtime.settled();
    const voice = providers.open('voice')[0]!;
    expect(events.guidance[0]?.status).toBe('applied');
    expect(voice.guided).toHaveLength(0);
  });

  it('sends the voice only excerpt-built guidance when the supervisor saw private material (finding 17)', async () => {
    const { providers, controller, events } = setup();
    providers.supervisorResult = { action: 'answer', text: 'Wi-Fi DUMMY-NET; PRIVATE SENTINEL from the earlier case', sourceIds: [wifiSource.id], uncertainties: [], screenCard: { id: 'x', kind: 'source', title: 'PRIVATE SENTINEL', body: 'PRIVATE SENTINEL', sourceIds: [wifiSource.id] } };
    const { runtime, record } = await joined(controller);
    runtime.handleText('guest', 'wifi?', 'fr');
    await runtime.settled();
    const voice = providers.open('voice')[0]!;
    expect(voice.guided).toHaveLength(1);
    expect(voice.guided[0]!.text).toContain(wifiSource.excerpt);
    expect(JSON.stringify(voice.guided)).not.toContain('PRIVATE SENTINEL');
    expect(JSON.stringify(controller.snapshot(record.id, 'guest'))).not.toContain('PRIVATE SENTINEL');
    // Staff still see the supervisor's private wording.
    expect(events.guidance[0]?.text).toContain('PRIVATE SENTINEL');
  });

  it('rate-limits typed text per participant', async () => {
    const { controller } = setup({ supervisor: false });
    const { runtime } = await joined(controller);
    const results = Array.from({ length: LIMITS.maxTextMessagesPerWindow + 1 }, () => runtime.handleText('guest', 'hello', 'fr'));
    expect(results.slice(0, -1).every(r => r === null)).toBe(true);
    expect(results.at(-1)).toBe('rate_limited');
    await runtime.settled();
  });

  it('scopes stop to the caller’s own playback; the operator stops everyone (F5)', async () => {
    let now = 9_000_000;
    const { providers, controller, events } = setup({}, () => now);
    const { id, runtime } = await joined(controller, ['guest', 'human']);
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    events.stopped.length = 0;
    const [guestToHuman, humanToGuest] = providers.open('translation');
    const emit = (conn: typeof guestToHuman, recipient: 'guest' | 'human') =>
      conn!.callbacks.onAudio({ pcm: new Uint8Array(4), sampleRate: 24000, modeEpoch: 1, recipient, source: 'translation' });
    runtime.stop('human');
    expect(guestToHuman!.interrupts).toBeGreaterThan(0);
    const humanToGuestInterrupts = humanToGuest!.interrupts;
    emit(humanToGuest, 'guest');
    emit(guestToHuman, 'human');
    expect(events.audio.map(a => a.recipient)).toEqual(['guest']);
    // Spamming stop is coalesced and still cannot touch the guest's direction.
    for (let i = 0; i < 20; i += 1) runtime.stop('human');
    expect(humanToGuest!.interrupts).toBe(humanToGuestInterrupts);
    expect(controller.store.get(id)!.events.filter(e => e.type === 'stop_speaking')).toHaveLength(1);
    now += 2_000;
    runtime.stop('operator');
    expect(humanToGuest!.interrupts).toBeGreaterThan(humanToGuestInterrupts);
    emit(humanToGuest, 'guest');
    expect(events.audio).toHaveLength(1);
  });

  it('discards late supervisor results after a mode change', async () => {
    const { providers, controller } = setup();
    let release!: () => void;
    providers.supervisorResult = () => new Promise(resolve => { release = () => resolve({ action: 'answer', text: 'late', sourceIds: [wifiSource.id], uncertainties: [] }); });
    const { id, runtime, record } = await joined(controller);
    runtime.handleText('guest', 'wifi?', 'fr');
    await new Promise(resolve => setTimeout(resolve, 10));
    await controller.setMode(id, 'direct', 'operator');
    release();
    await runtime.settled();
    expect(record.guidance[0]?.status).toBe('discarded');
    expect(record.guidance[0]?.discardReason).toBe('stale mode epoch');
    expect(record.cards).toHaveLength(0);
  });

  it('stop interrupts generation, marks partial output interrupted and suppresses its audio', async () => {
    let now = 5_000_000;
    const { providers, controller, events } = setup({}, () => now);
    const { runtime, record } = await joined(controller);
    const voice = providers.open('voice')[0]!;
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'Le wifi est', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    const item = record.transcript.find(i => i.kind === 'assistant')!;
    expect(events.audio[0]?.itemId).toBe(item.id);
    expect(item.delivery).toBe('queued');
    runtime.stop('guest');
    expect(voice.interrupts).toBe(1);
    expect(item).toMatchObject({ final: true, delivery: 'interrupted' });
    // A provider that ignores interrupt() keeps draining the interrupted turn well past the
    // minimum window: every contiguous trailing chunk is dropped, however late (finding 1).
    const chunk = () => voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    for (let i = 0; i < 12; i += 1) { now += 400; chunk(); }
    expect(events.audio).toHaveLength(1);
    expect(runtime.stats.haltedAudioDropped).toBe(12);
    // A real pause means a new turn: its audio flows and is never labelled with the stopped item.
    now += 2_000;
    chunk();
    expect(events.audio).toHaveLength(2);
    expect(events.audio[1]?.itemId).toBeUndefined();
    expect(events.stopped).toEqual([0]);
  });

  it('bounds a stop halt for a provider that never pauses', async () => {
    let now = 5_000_000;
    const { providers, controller, events } = setup({}, () => now);
    const { runtime } = await joined(controller);
    const voice = providers.open('voice')[0]!;
    runtime.stop('guest');
    for (let elapsed = 0; elapsed <= LIMITS.stopHaltMaxMs + 400; elapsed += 200) {
      now += 200;
      voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    }
    expect(events.audio.length).toBeGreaterThan(0);
    expect(events.audio.length).toBeLessThan(5);
  });

  it('ends a translation halt at the next output segment, but not at trailing text inside the window', async () => {
    let now = 7_000_000;
    const { providers, controller, events } = setup({}, () => now);
    const { id, runtime, record } = await joined(controller, ['guest', 'human']);
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    const guestToHuman = providers.open('translation').find(t => t.options.sourceRole === 'guest')!;
    const say = (text: string, final = false) => guestToHuman.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'translation', language: 'de', text, sourceIds: [], delivery: 'generated', provider: 'fake-s2s', modeEpoch: 1, final });
    const audio = () => guestToHuman.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 1, recipient: 'human', source: 'translation' });
    say('Die Dusche');
    audio();
    expect(events.audio).toHaveLength(1);
    runtime.stop('human');
    // Trailing text of the stopped segment arrives as a "new" item inside the window: still halted.
    now += 100;
    say('ist kalt', true);
    now += 1_000;
    audio();
    expect(events.audio).toHaveLength(1);
    // The next real segment (the guest keeps talking) starts after the window and is translated.
    now += 2_000;
    say('Und das Licht');
    audio();
    expect(events.audio).toHaveLength(2);
    const segment = record.transcript.filter(i => i.kind === 'translation').at(-1)!;
    expect(events.audio[1]?.itemId).toBe(segment.id);
  });

  it('records a provider interrupted flush on the open item instead of duplicating it', async () => {
    let now = 6_000_000;
    const { providers, controller } = setup({}, () => now);
    const { runtime, record } = await joined(controller);
    const voice = providers.open('voice')[0]!;
    const turn = (text: string, final: boolean, delivery: 'generated' | 'interrupted' = 'generated') =>
      voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'fr', text, sourceIds: [], delivery, provider: 'fake', modeEpoch: 0, final });
    // Like the Gemini adapter: interrupt() synchronously flushes the in-flight turn as interrupted.
    voice.onInterrupt = () => turn('Le code est', true, 'interrupted');
    turn('Le code', false);
    now += 100;
    runtime.stop('guest');
    const assistants = record.transcript.filter(i => i.kind === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ text: 'Le code est', final: true, delivery: 'interrupted' });
  });

  it('maps provider barge-in to a guest-scoped stop that halts the interrupted tail but not the next answer', async () => {
    let now = 8_000_000;
    const { providers, controller, events } = setup({}, () => now);
    const { id, runtime, record } = await joined(controller, ['guest', 'human']);
    const voice = providers.open('voice')[0]!;
    const chunk = () => voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'Les instructions', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    chunk();
    expect(events.audio).toHaveLength(1);
    voice.callbacks.onInterrupted?.();
    expect(voice.interrupts).toBe(0);
    expect(events.stopped).toEqual([0]);
    expect(record.transcript.find(i => i.kind === 'assistant')?.delivery).toBe('interrupted');
    const evt = record.events.filter(e => e.type === 'provider_interrupted' || e.type === 'stop_speaking');
    expect(evt.map(e => [e.type, e.actor])).toEqual([['provider_interrupted', 'provider']]);
    // Unlabelled trailing audio of the interrupted turn is dropped, however long it keeps draining.
    for (let i = 0; i < 5; i += 1) { now += 300; chunk(); }
    expect(events.audio).toHaveLength(1);
    // The answer to the barge-in begins a new output item, which ends the halt immediately.
    now += 50;
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'D’accord,', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 0, final: false });
    chunk();
    expect(events.audio).toHaveLength(2);
    const answer = record.transcript.filter(i => i.kind === 'assistant').at(-1)!;
    expect(answer.text).toBe('D’accord,');
    expect(events.audio[1]?.itemId).toBe(answer.id);
    // A late barge-in from a replaced connection is inert.
    await controller.setMode(id, 'direct', 'operator');
    await runtime.settled();
    voice.callbacks.onInterrupted?.();
    expect(events.stopped).toEqual([0, 1]);
  });

  it('a provider "interrupted" flush arriving after barge-in does not end the halt', async () => {
    let now = 8_500_000;
    const { providers, controller, events } = setup({}, () => now);
    const { record } = await joined(controller);
    const voice = providers.open('voice')[0]!;
    voice.callbacks.onInterrupted?.();
    now += 20;
    voice.callbacks.onTranscript({ participantId: 'b', role: 'arbio-station', kind: 'assistant', language: 'fr', text: 'Le reste', sourceIds: [], delivery: 'interrupted', provider: 'fake', modeEpoch: 0, final: true });
    now += 20;
    voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    expect(events.audio).toHaveLength(0);
    expect(record.transcript.find(i => i.text === 'Le reste')?.delivery).toBe('interrupted');
    // Without a new item, a pause still ends the halt (bounded over-suppression).
    now += LIMITS.stopSuppressMs + 50;
    voice.callbacks.onAudio({ pcm: new Uint8Array(10), sampleRate: 24000, modeEpoch: 0, recipient: 'guest', source: 'arbio-station' });
    expect(events.audio).toHaveLength(1);
  });

  it('records a coverage gap for speech dropped while a provider stream is still connecting', async () => {
    const { providers, controller } = setup({ transcription: false });
    let resolveVoice!: () => void;
    const original = providers.connectVoice.bind(providers);
    providers.connectVoice = (language, epoch, callbacks) => new Promise(resolve => { resolveVoice = () => resolve(original(language, epoch, callbacks)); });
    const created = await controller.createSession({ language: 'fr', humanLanguage: 'de', transport: 'local' });
    const id = created.session.id;
    const runtime = controller.runtime(id);
    const record = controller.store.get(id)!;
    controller.store.join(id, 'guest');
    void runtime.participantJoined();
    await new Promise(resolve => setTimeout(resolve, 5));
    for (let sequence = 0; sequence < 5; sequence += 1) expect(runtime.handleAudio('guest', frame(sequence))).toBeNull();
    const connecting = record.gaps.filter(g => /Arbio Station voice still connecting/.test(g.reason));
    expect(connecting).toHaveLength(1); // bounded: one gap per connect attempt, not per frame
    expect(connecting[0]!.endedAt).toBeUndefined();
    expect(runtime.stats.audioFramesRouted).toBe(0); // nothing reached any provider
    resolveVoice();
    await runtime.settled();
    expect(connecting[0]!.endedAt).toBeDefined();
    expect(runtime.handleAudio('guest', frame(5))).toBeNull();
    expect(runtime.stats.audioFramesRouted).toBe(1);
    expect(providers.open('voice')[0]!.frames).toHaveLength(1);
  });

  it('refuses translated mode when both sides use the same language instead of reporting a silent green path', async () => {
    const { providers, controller } = setup();
    const created = await controller.createSession({ language: 'en', humanLanguage: 'en', transport: 'local' });
    const id = created.session.id;
    const runtime = controller.runtime(id);
    for (const role of ['guest', 'human'] as const) { controller.store.join(id, role); await runtime.participantJoined(); }
    await expect(controller.setMode(id, 'translated', 'operator')).rejects.toMatchObject({ code: 'same_language' });
    const record = controller.store.get(id)!;
    expect(record).toMatchObject({ mode: 'ai', modeEpoch: 0 });
    await controller.setMode(id, 'direct', 'operator');
    expect(record.mode).toBe('direct');
    // A record already in that state (e.g. restored) is reported honestly, not as ready.
    record.mode = 'translated';
    await runtime.participantJoined();
    await runtime.settled();
    expect(providers.open('translation')).toHaveLength(0);
    expect(runtime.providerHealth().find(h => h.id === 'translation:guest')?.state).toBe('degraded');
    expect(record.gaps.some(g => !g.endedAt && /same language/.test(g.reason))).toBe(true);
  });

  it('end closes every provider stream idempotently, bounded even if close hangs', async () => {
    const { providers, controller } = setup();
    const { id, runtime, record } = await joined(controller, ['guest', 'human']);
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    providers.hangNextClose = true;
    const started = Date.now();
    await Promise.all([controller.end(id, 'operator', 'done'), controller.end(id, 'guest', 'again')]);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(providers.connections.every(c => c.closed)).toBe(true);
    expect(record.status).toBe('ended');
    expect(record.events.filter(e => e.type === 'session_ended')).toHaveLength(1);
    expect(runtime.handleAudio('guest', frame(0, record.modeEpoch))).toBe('session_ended');
    // Callbacks from closed connections cannot write after end.
    const before = record.transcript.length;
    providers.connections[0]!.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'original', language: 'fr', text: 'late', sourceIds: [], delivery: 'received', provider: 'f', modeEpoch: 1, final: true });
    expect(record.transcript.length).toBe(before);
  });

  it('closes a connection that resolves after the session ended', async () => {
    const { providers, controller } = setup();
    let resolveVoice!: () => void;
    const original = providers.connectVoice.bind(providers);
    providers.connectVoice = (language, epoch, callbacks) => new Promise(resolve => { resolveVoice = () => resolve(original(language, epoch, callbacks)); });
    const created = await controller.createSession({ language: 'en', humanLanguage: 'de', transport: 'local' });
    const runtime = controller.runtime(created.session.id);
    controller.store.join(created.session.id, 'guest');
    void runtime.participantJoined();
    await new Promise(resolve => setTimeout(resolve, 10));
    const ending = controller.end(created.session.id, 'operator', 'x');
    resolveVoice();
    await ending;
    await runtime.settled();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(providers.connections.filter(c => c.kind === 'voice').every(c => c.closed)).toBe(true);
  });

  it('sweep ends abandoned sessions, closes provider work and purges expired capabilities', async () => {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const { providers, controller } = setup({}, () => now);
    const { id, runtime, created } = await joined(controller);
    controller.store.leave(id, 'guest');
    await runtime.participantLeft();
    expect(providers.open('voice')).toHaveLength(0);
    // Re-join then abandon with an open connection to prove sweep cleanup closes it.
    controller.store.join(id, 'guest');
    await runtime.participantJoined();
    controller.store.get(id)!.participants.forEach(p => { p.connected = false; });
    now += 31 * 60 * 1000;
    expect((await controller.sweep()).inactive).toEqual([id]);
    expect(controller.store.get(id)?.status).toBe('ended');
    expect(providers.connections.every(c => c.closed)).toBe(true);
    now += 5 * 60 * 60 * 1000;
    expect((await controller.sweep()).purged).toEqual([id]);
    expect(controller.authenticate(id, created.tokens.operator)).toBeNull();
  });

  it('restores only public observable history to a reconnected voice before it accepts guest input', async () => {
    const { providers, controller } = setup();
    providers.supervisorResult = { action: 'clarify', text: 'PRIVATE GUIDANCE SENTINEL', sourceIds: [], uncertainties: [] };
    const { id, runtime } = await joined(controller, ['guest', 'human']);
    const first = providers.open('voice')[0]!;
    expect(first.restored).toEqual([]); // nothing observable yet: no restore call
    runtime.handleText('guest', 'The bedroom radiator is cold.', 'fr');
    await runtime.settled();
    await controller.setMode(id, 'translated', 'operator');
    await runtime.settled();
    const guestToHuman = providers.open('translation').find(t => t.options.sourceRole === 'guest')!;
    guestToHuman.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'translation', language: 'de', text: 'GUEST-TO-HUMAN RENDITION', sourceIds: [], delivery: 'generated', provider: 'fake-s2s', modeEpoch: 1, final: true });
    runtime.handleText('human', 'Nur das Schlafzimmer, verstanden.', 'de');
    await runtime.settled();
    // Ordering: restore must happen before the new connection can receive any frame.
    const original = providers.connectVoice.bind(providers);
    let framesAtRestore = -1;
    providers.connectVoice = async (language, epoch, callbacks) => {
      const conn = await original(language, epoch, callbacks);
      return { ...conn, restoreContext: items => { framesAtRestore = providers.open('voice').at(-1)!.frames.length; conn.restoreContext?.(items); } };
    };
    await controller.setMode(id, 'ai', 'operator');
    await runtime.settled();
    const second = providers.open('voice')[0]!;
    expect(second).not.toBe(first);
    expect(framesAtRestore).toBe(0);
    const history = second.restored.at(-1)!;
    const texts = history.map(i => i.text);
    expect(texts).toContain('The bedroom radiator is cold.');
    expect(texts).toContain('Nur das Schlafzimmer, verstanden.');
    const body = JSON.stringify(history);
    expect(body).not.toContain('PRIVATE GUIDANCE SENTINEL');
    expect(body).not.toContain('GUEST-TO-HUMAN RENDITION');
    expect(history.every(i => i.kind !== 'notice' && i.final)).toBe(true);
  });

  it('retries a transient provider connect failure with bounded backoff and closes the gap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { providers, controller } = setup();
      providers.failNext.add('stt');
      const { runtime, record } = await joined(controller);
      expect(providers.open('stt')).toHaveLength(0);
      expect(record.gaps.some(g => !g.endedAt && /transcription.*failed to connect/i.test(g.reason))).toBe(true);
      await vi.advanceTimersByTimeAsync(LIMITS.providerRetryBaseMs);
      await runtime.settled();
      expect(providers.open('stt')).toHaveLength(1);
      expect(record.gaps.filter(g => /transcription.*failed to connect/i.test(g.reason)).every(g => g.endedAt)).toBe(true);
      expect(runtime.providerHealth().find(h => h.id === 'stt:guest')?.state).toBe('active');
    } finally { vi.useRealTimers(); }
  });

  it('retires a live connection that reports failure and reconnects it; retries stay bounded', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { providers, controller } = setup();
      const { runtime, record } = await joined(controller);
      const stt = providers.open('stt')[0]!;
      stt.callbacks.onHealth({ id: 'gradium-stt', label: 'Gradium STT', configured: true, state: 'failed', detail: 'socket closed' });
      await Promise.resolve();
      expect(stt.closed).toBe(true);
      expect(runtime.handleAudio('guest', frame(0))).toBeNull();
      expect(stt.frames).toHaveLength(0); // never routed to the dead connection
      expect(record.gaps.some(g => !g.endedAt && /connection lost/.test(g.reason))).toBe(true);
      await vi.advanceTimersByTimeAsync(LIMITS.providerRetryBaseMs);
      await runtime.settled();
      const replacement = providers.open('stt')[0]!;
      expect(replacement).not.toBe(stt);
      expect(record.gaps.filter(g => /connection lost/.test(g.reason)).every(g => g.endedAt)).toBe(true);
      // Repeated immediate failures stop retrying after the budget.
      let current = replacement;
      for (let attempt = 0; attempt < LIMITS.providerRetryMax + 2; attempt += 1) {
        current.callbacks.onError({ code: 'STT_DISCONNECTED', message: 'dummy' });
        await vi.advanceTimersByTimeAsync(LIMITS.providerRetryBaseMs * 2 ** (LIMITS.providerRetryMax + 1));
        await runtime.settled();
        current = providers.open('stt')[0] ?? current;
      }
      expect(providers.connections.filter(c => c.kind === 'stt').length).toBeLessThanOrEqual(1 + LIMITS.providerRetryMax);
      await controller.end(record.id, 'operator', 'done');
      expect(providers.connections.every(c => c.closed)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('keeps a typed reply obligation when its guidance is discarded for newer guest speech', async () => {
    const { providers, controller } = setup({ voice: false });
    let release!: () => void;
    providers.supervisorResult = () => new Promise(resolve => { release = () => resolve({ action: 'answer', text: 'stale', sourceIds: [wifiSource.id], uncertainties: [] }); });
    const { runtime, record } = await joined(controller);
    runtime.handleText('guest', 'wifi?', 'fr');
    await new Promise(resolve => setTimeout(resolve, 0));
    // Newer guest speech arrives as an STT partial only (no new supervisor request yet).
    providers.open('stt')[0]!.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'original', language: 'fr', text: 'en fait', sourceIds: [], delivery: 'received', provider: 'fake', modeEpoch: 0, final: false });
    providers.supervisorResult = { action: 'clarify', text: 'private', sourceIds: [], uncertainties: [] };
    release();
    await runtime.settled();
    expect(record.guidance[0]?.discardReason).toBe('newer guest speech arrived');
    expect(record.transcript.filter(i => i.kind === 'assistant')).toHaveLength(0);
    providers.open('stt')[0]!.callbacks.onTranscript({ participantId: 'x', role: 'guest', kind: 'original', language: 'fr', text: 'en fait, le code du wifi', sourceIds: [], delivery: 'received', provider: 'fake', modeEpoch: 0, final: true });
    await runtime.settled();
    const replies = record.transcript.filter(i => i.kind === 'assistant');
    expect(replies.map(r => r.text)).toEqual([GUEST_REPLY.clarify.fr]);
  });

  it('survives a session purged while the supervisor is running (no unhandled rejection)', async () => {
    const { providers, context, controller } = setup();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { id, runtime } = await joined(controller);
      let fail!: () => void;
      context.repository.search = () => new Promise((_, reject) => { fail = () => reject(new Error('dummy context outage')); });
      providers.supervisorResult = { action: 'wait', text: '', sourceIds: [], uncertainties: [] };
      runtime.handleText('guest', 'hello', 'fr');
      await new Promise(resolve => setTimeout(resolve, 0));
      controller.store.purge(id);
      fail();
      await runtime.settled();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it('distinguishes in-flight stale epochs from frames claiming a future epoch', async () => {
    const { controller } = setup();
    const { id, runtime } = await joined(controller);
    await controller.setMode(id, 'direct', 'operator');
    expect(runtime.handleAudio('guest', frame(0, 0))).toBe('stale_epoch');
    expect(runtime.handleAudio('guest', frame(1, 7))).toBe('invalid_epoch');
    expect(runtime.handleAudio('guest', frame(2, 1))).toBeNull();
  });

  it('excludes tokens and token digests from exports', async () => {
    const { controller } = setup();
    const { id, created, record } = await joined(controller);
    const body = JSON.stringify(controller.exportFor(id, 'operator'));
    for (const token of Object.values(created.tokens)) expect(body).not.toContain(token);
    for (const digest of Object.values(record.tokenHashes)) expect(body).not.toContain(digest);
    expect(body).toContain('does not mean live API access');
  });

  it('rescues a missed Gemini Live audio turn via sendText when gradium-stt heard a substantive question and voice stayed silent', async () => {
    vi.useFakeTimers();
    try {
      const { providers, controller } = setup();
      const { runtime } = await joined(controller);
      const stt = providers.open('stt')[0]!;
      const voice = providers.open('voice')[0]!;

      stt.callbacks.onTranscript({
        participantId: 'p_guest',
        role: 'guest',
        kind: 'original',
        language: 'en',
        text: 'Can you tell me the apartment features?',
        sourceIds: [],
        delivery: 'received',
        provider: 'gradium-stt',
        modeEpoch: 0,
        final: true
      });
      await vi.advanceTimersByTimeAsync(2_300);
      expect(voice.texts).toEqual(['Can you tell me the apartment features?']);

      // Closing acknowledgements ("thank you") do NOT trigger unsolicited rescue prompts
      stt.callbacks.onTranscript({
        participantId: 'p_guest',
        role: 'guest',
        kind: 'original',
        language: 'en',
        text: 'thank you',
        sourceIds: [],
        delivery: 'received',
        provider: 'gradium-stt',
        modeEpoch: 0,
        final: true
      });
      await vi.advanceTimersByTimeAsync(2_500);
      expect(voice.texts).toHaveLength(1);
      await runtime.end('operator', 'done');
    } finally {
      vi.useRealTimers();
    }
  });
});

for (const translated of [false, true]) {
  for (const codeText of ['Your door code is 482913', 'Your door code is four eight two nine one three']) {
    it(`withholds all PCM for a code-bearing ${translated ? 'translation' : 'voice'} utterance: ${codeText}`, async () => {
      const { providers, context, controller, events } = setup();
      context.guardModelText = (_session, text) => redactCodes(text);
      const announced: string[] = [];
      const connect = providers.connectVoice.bind(providers);
      providers.connectVoice = async (...args) => ({ ...await connect(...args), announce: line => announced.push(line) });
      const { id, runtime, record } = await joined(controller, ['guest', 'human'], 'en');
      if (translated) { await controller.setMode(id, 'translated', 'operator'); await runtime.settled(); }
      const conn = providers.open(translated ? 'translation' : 'voice')[translated ? 1 : 0]!;
      const epoch = record.modeEpoch;
      // Production interrupt() flushes an interrupted final caption synchronously.
      conn.onInterrupt = () => conn.callbacks.onTranscript({ kind: translated ? 'translation' : 'assistant', role: translated ? 'human' : 'arbio-station', participantId: 'model', provider: 'fake', language: 'en', text: codeText, sourceIds: [], delivery: 'interrupted', modeEpoch: epoch, final: true });
      const pcm = { pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: epoch, recipient: 'guest' as const, source: translated ? 'translation' as const : 'arbio-station' as const };
      conn.callbacks.onAudio(pcm); // Audio can arrive before any caption.
      expect(events.audio).toHaveLength(0);
      conn.callbacks.onTranscript({ kind: translated ? 'translation' : 'assistant', role: translated ? 'human' : 'arbio-station', participantId: 'model', provider: 'fake', language: 'en', text: codeText.slice(0, -3), sourceIds: [], delivery: 'generated', modeEpoch: epoch, final: false });
      conn.callbacks.onAudio(pcm);
      conn.callbacks.onTranscript({ kind: translated ? 'translation' : 'assistant', role: translated ? 'human' : 'arbio-station', participantId: 'model', provider: 'fake', language: 'en', text: codeText, sourceIds: [], delivery: 'generated', modeEpoch: epoch, final: true });
      conn.callbacks.onAudio(pcm);
      conn.callbacks.onOutputComplete?.();
      expect(events.audio).toHaveLength(0); // This sink is also the recording boundary.
      expect(conn.interrupts).toBeGreaterThan(0);
      expect(events.stopped).toContain(epoch);
      if (translated) {
        await Promise.resolve();
        const replacement = providers.open('voice')[0]!;
        await vi.waitFor(() => expect(announced.join(' ')).toContain('Please check the secure guest app.'));
        replacement.callbacks.onTranscript({ participantId: 'model', provider: 'fake', kind: 'assistant', role: 'arbio-station', language: 'en', text: 'For your security, I cannot read access codes aloud. Please check the secure guest app.', sourceIds: [], delivery: 'generated', modeEpoch: epoch, final: true });
        replacement.callbacks.onAudio({ ...pcm, source: 'arbio-station' });
        replacement.callbacks.onOutputComplete?.();
        expect(events.audio).toHaveLength(1); // Only the safe replacement reaches the listener.
      } else {
        await vi.waitFor(() => expect(announced.join(' ')).toContain('Please check the secure guest app.'));
        conn.callbacks.onTranscript({ participantId: 'model', provider: 'fake', kind: 'assistant', role: 'arbio-station', language: 'en', text: 'For your security, I cannot read access codes aloud. Please check the secure guest app.', sourceIds: [], delivery: 'generated', modeEpoch: epoch, final: true });
        conn.callbacks.onAudio(pcm);
        conn.callbacks.onOutputComplete?.();
        expect(events.audio).toHaveLength(1); // The replacement utterance can actually play.

      }
      expect(record.transcript.some(item => item.delivery === 'interrupted')).toBe(true);
      await controller.shutdown();
    });
  }
}

it('releases protected safe PCM only after the complete transcript and utterance boundary', async () => {
  const { providers, context, controller, events } = setup();
  context.guardModelText = (_session, text) => redactCodes(text);
  const { record } = await joined(controller);
  const conn = providers.open('voice')[0]!;
  conn.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: record.modeEpoch, recipient: 'guest', source: 'arbio-station' });
  conn.callbacks.onTranscript({ kind: 'assistant', role: 'arbio-station', participantId: 'model', provider: 'fake', language: 'fr', text: 'The team is reviewing it.', sourceIds: [], delivery: 'generated', modeEpoch: record.modeEpoch, final: true });
  expect(events.audio).toHaveLength(0);
  conn.callbacks.onOutputComplete?.();
  expect(events.audio).toHaveLength(1);
  await controller.shutdown();
});

it('accumulates fragmented code captions before releasing PCM', async () => {
  const { providers, context, controller, events } = setup();
  context.guardModelText = (_session, text) => redactCodes(text);
  const { record } = await joined(controller);
  const conn = providers.open('voice')[0]!;
  for (const [index, text] of ['Your code is ', '482', '913'].entries()) {
    conn.callbacks.onTranscript({ participantId: 'model', provider: 'fake', kind: 'assistant', role: 'arbio-station', language: 'en', text, sourceIds: [], delivery: 'generated', modeEpoch: record.modeEpoch, final: index === 2 });
    conn.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: record.modeEpoch, recipient: 'guest', source: 'arbio-station' });
  }
  conn.callbacks.onOutputComplete?.();
  expect(events.audio).toHaveLength(0);
  expect(conn.interrupts).toBeGreaterThan(0);
  expect(record.transcript.map(item => item.text).join(' ')).not.toContain('482913');
  await controller.shutdown();
});

it('drops protected speech when the guest stops it before the output boundary', async () => {
  const { providers, context, controller, events } = setup();
  context.guardModelText = (_session, text) => redactCodes(text);
  const { runtime, record } = await joined(controller);
  const conn = providers.open('voice')[0]!;
  conn.callbacks.onTranscript({ participantId: 'model', provider: 'fake', kind: 'assistant', role: 'arbio-station', language: 'en', text: 'The team is reviewing it.', sourceIds: [], delivery: 'generated', modeEpoch: record.modeEpoch, final: true });
  conn.callbacks.onAudio({ pcm: new Uint8Array(100), sampleRate: 24000, modeEpoch: record.modeEpoch, recipient: 'guest', source: 'arbio-station' });
  runtime.stop('guest');
  conn.callbacks.onOutputComplete?.();
  expect(events.audio).toHaveLength(0);
  expect(record.transcript.map(item => item.text).join(' ')).not.toContain('For your security');
  await controller.shutdown();
});
