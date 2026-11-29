import { describe, expect, it, vi } from 'vitest';
import { SessionController } from './controller';
import { MemoryPersistence } from './persistence';
import { createFakeContext, createFakeProviders, DEMO_UNIT } from './testing/fakes';

it('a typed turn in central mode never starts a competing Live generation', async () => {
  const providers = createFakeProviders({ transcription: false });
  const context = createFakeContext();
  context.centralAuthority = true;
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(), unitId: DEMO_UNIT, webOrigin: 'http://localhost:5173' });
  const { session } = await controller.createSession({ language: 'en', humanLanguage: 'en', transport: 'local' });
  try {
    controller.store.join(session.id, 'guest');
    const runtime = controller.runtime(session.id);
    await runtime.participantJoined();
    expect(runtime.handleText('guest', 'The heating is broken.', 'en')).toBeNull();
    await runtime.settled();
    expect(providers.open('voice')[0]?.texts).toEqual([]);
    expect(controller.store.get(session.id)!.transcript.filter(item => item.kind === 'original')).toHaveLength(1);
  } finally { await controller.shutdown(); }
});

it('production voice sends final speech to its sink without invoking a local supervisor or fallback', async () => {
  const providers = createFakeProviders({ voice: false, transcription: false, supervisor: true });
  const context = createFakeContext();
  context.centralAuthority = true;
  const fallback = vi.spyOn(context, 'buildLocalGuidance');
  const controller = new SessionController({ providers, context, persistence: new MemoryPersistence(),
    unitId: DEMO_UNIT, webOrigin: 'http://localhost:5173' });
  const trace = vi.fn();
  controller.subscribe({ snapshotChanged() {}, audio() {}, guidance() {}, stopped() {}, trace });
  const { session } = await controller.createSession({ language: 'it', humanLanguage: 'en', transport: 'local' });
  try {
    controller.store.join(session.id, 'guest');
    const runtime = controller.runtime(session.id);
    await runtime.participantJoined();
    expect(runtime.handleText('guest', 'Il riscaldamento non funziona e la serratura è rotta.', 'it')).toBeNull();
    await runtime.settled();
    expect(providers.supervisorCalls).toEqual([]);
    expect(fallback).not.toHaveBeenCalled();
    expect(trace).toHaveBeenCalledWith(session.id, expect.objectContaining({ stage: 'speech',
      input: expect.objectContaining({ role: 'guest', kind: 'original', language: 'it' }),
      output: expect.objectContaining({ text: 'Il riscaldamento non funziona e la serratura è rotta.' }) }));
    expect(controller.stationLine(session.id, 'Il team ha ricevuto il messaggio.')).toBe(true);
    expect(controller.store.get(session.id)!.transcript.at(-1)?.provider).toBe('station-central');
  } finally { await controller.shutdown(); }
});
