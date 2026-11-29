import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioInput, ProviderCallbacks, TranscriptionConnection, VoiceConnection } from '@arbio-station/voice-contracts';
import type { ProviderPort, RuntimeSink } from '@arbio-station/core';
import { recordingEnabled, SessionRecorder, WavWriter, wavHeader } from './recorder';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'arbio-station-recorder-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function parseWav(file: Buffer) {
  return {
    riff: file.toString('ascii', 0, 4), riffSize: file.readUInt32LE(4), wave: file.toString('ascii', 8, 12),
    fmt: file.toString('ascii', 12, 16), format: file.readUInt16LE(20), channels: file.readUInt16LE(22),
    sampleRate: file.readUInt32LE(24), byteRate: file.readUInt32LE(28), blockAlign: file.readUInt16LE(32),
    bits: file.readUInt16LE(34), dataTag: file.toString('ascii', 36, 40), dataSize: file.readUInt32LE(40),
    data: file.subarray(44)
  };
}

const pcm = (length: number, fill: number): Uint8Array => new Uint8Array(length).fill(fill);
const lines = async (path: string): Promise<Record<string, unknown>[]> =>
  (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);

describe('WavWriter', () => {
  it('writes a zero-length valid header first and patches exact sizes on close', async () => {
    const path = join(dir, 'a.wav');
    const writer = new WavWriter(path, 16_000);
    expect(writer.write(pcm(320, 1))).toBe(true);
    expect(writer.write(pcm(640, 2))).toBe(true);
    await writer.close();
    const wav = parseWav(await readFile(path));
    expect(wav).toMatchObject({
      riff: 'RIFF', wave: 'WAVE', fmt: 'fmt ', format: 1, channels: 1, sampleRate: 16_000, byteRate: 32_000,
      blockAlign: 2, bits: 16, dataTag: 'data', dataSize: 960, riffSize: 36 + 960
    });
    expect(Buffer.compare(wav.data, Buffer.concat([pcm(320, 1), pcm(640, 2)]))).toBe(0);
  });

  it('is a valid empty WAV when nothing was written', async () => {
    const path = join(dir, 'empty.wav');
    await new WavWriter(path, 24_000).close();
    const file = await readFile(path);
    expect(file.byteLength).toBe(44);
    expect(Buffer.compare(file, wavHeader(24_000, 0))).toBe(0);
  });

  it('periodic patch keeps the header in sync before close (crash safety)', async () => {
    const path = join(dir, 'live.wav');
    const writer = new WavWriter(path, 24_000);
    writer.write(pcm(480, 3));
    writer.patch();
    writer.write(pcm(480, 4));
    writer.patch();
    await vi.waitFor(async () => {
      const wav = parseWav(await readFile(path));
      expect(wav.dataSize).toBe(960);
      expect(wav.riffSize).toBe(36 + 960);
      expect(wav.data.byteLength).toBe(960);
    });
    await writer.close();
  });

  it('pads an odd data chunk without counting the pad byte', async () => {
    const path = join(dir, 'odd.wav');
    const writer = new WavWriter(path, 16_000);
    writer.write(pcm(3, 9));
    await writer.close();
    const file = await readFile(path);
    const wav = parseWav(file);
    expect(wav.dataSize).toBe(3);
    expect(wav.riffSize).toBe(36 + 4);
    expect(file.byteLength).toBe(44 + 4);
  });

  it('drops (rather than buffers) writes beyond the pending-bytes bound', async () => {
    const path = join(dir, 'bounded.wav');
    const writer = new WavWriter(path, 16_000, { maxPendingBytes: 200 });
    expect(writer.write(pcm(100, 1))).toBe(true);
    expect(writer.write(pcm(100, 2))).toBe(false);
    expect(writer.dropped).toBe(1);
    await writer.close();
    expect(parseWav(await readFile(path)).dataSize).toBe(100);
  });

  it('never throws to the caller when the file cannot be created', async () => {
    const onFailure = vi.fn();
    const writer = new WavWriter(join(dir, 'missing', 'x.wav'), 16_000, { onFailure });
    expect(() => writer.write(pcm(10, 1))).not.toThrow();
    await expect(writer.close()).resolves.toBeUndefined();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});

interface Fakes {
  port: ProviderPort;
  voiceCallbacks: ProviderCallbacks[];
  sttCallbacks: ProviderCallbacks[];
  sent: AudioInput[];
  restored: number;
}

function fakeProviders(): Fakes {
  const fakes: Fakes = { voiceCallbacks: [], sttCallbacks: [], sent: [], restored: 0, port: undefined as unknown as ProviderPort };
  const voice: VoiceConnection = {
    sendAudio: frame => { fakes.sent.push(frame); }, sendText: () => undefined, guide: () => undefined,
    interrupt: () => undefined, close: async () => undefined, restoreContext: () => { fakes.restored += 1; }
  };
  const stt: TranscriptionConnection = { sendAudio: () => undefined, close: async () => undefined };
  fakes.port = {
    capabilities: { voice: true, transcription: true, translation: false, supervisor: true, vonage: false },
    health: () => [],
    connectVoice: async (_language, _epoch, callbacks) => { fakes.voiceCallbacks.push(callbacks); return voice; },
    connectTranscription: async (_options, callbacks) => { fakes.sttCallbacks.push(callbacks); return stt; },
    connectTranslation: async () => { throw new Error('unused'); },
    supervise: async () => { throw new Error('unused'); },
    createRoom: async () => ({ sessionId: 'room' }),
    createRoomToken: async () => 'token'
  };
  return fakes;
}

function fakeController() {
  const active = new Set<string>();
  const sinks = new Set<RuntimeSink>();
  return {
    active,
    source: { subscribe: (sink: RuntimeSink) => { sinks.add(sink); return () => { sinks.delete(sink); }; }, isActive: (id: string) => active.has(id) },
    emit: (fn: (sink: RuntimeSink) => void) => { for (const sink of sinks) fn(sink); },
    sinkCount: () => sinks.size
  };
}

function baseCallbacks(overrides: Partial<ProviderCallbacks> = {}): ProviderCallbacks & { audio: number; transcripts: number; interrupts: number; requests: number } {
  const calls = { audio: 0, transcripts: 0, interrupts: 0, requests: 0 };
  return Object.assign(calls, {
    onTranscript: () => { calls.transcripts += 1; },
    onAudio: () => { calls.audio += 1; },
    onHealth: () => undefined,
    onError: () => undefined,
    ...overrides
  });
}

const guestFrame = (bytes: Uint8Array, sequence: number): AudioInput => ({ pcm: bytes, sampleRate: 16_000, sequence, modeEpoch: 1, participantId: 'p_guest', role: 'guest' });

describe('SessionRecorder', () => {
  it('records guest mic, Arbio Station output, timeline and events, then finalizes on session end', async () => {
    let clock = 1_000;
    const log = vi.fn();
    const recorder = new SessionRecorder({ dataDir: dir, log, now: () => clock });
    const controller = fakeController();
    controller.active.add('sess_1');
    recorder.attach(controller.source);
    const fakes = fakeProviders();
    const port = recorder.providersFor('sess_1', fakes.port);

    const callbacks = baseCallbacks();
    callbacks.onInterrupted = () => { callbacks.interrupts += 1; };
    callbacks.onContextRequest = () => { callbacks.requests += 1; };
    const conn = await port.connectVoice('en', 1, callbacks);
    expect(log).toHaveBeenCalledTimes(1);
    const folder = recorder.dirFor('sess_1')!;
    expect(folder.startsWith(join(dir, 'recordings', 'sess_1-'))).toBe(true);
    expect(log.mock.calls[0]![0]).toContain(folder);

    const tapped = fakes.voiceCallbacks[0]!;
    // Optional callbacks keep their presence: they configure provider tools.
    expect(tapped.onContextCancelled).toBeUndefined();
    expect(typeof tapped.onContextRequest).toBe('function');

    conn.restoreContext?.([]);
    expect(fakes.restored).toBe(1);
    clock = 1_100;
    conn.sendAudio(guestFrame(pcm(320, 7), 0));
    conn.sendAudio(guestFrame(pcm(320, 8), 1));
    expect(fakes.sent).toHaveLength(2);

    clock = 1_250;
    tapped.onAudio({ pcm: pcm(480, 5), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station', itemId: 'it_1' });
    tapped.onAudio({ pcm: pcm(480, 6), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station' });
    // Only runtime-accepted PCM is recorded. Raw provider callbacks above are not a recording tap.
    controller.emit(sink => sink.audio('sess_1', { pcm: pcm(480, 5), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station', itemId: 'it_1' }));
    controller.emit(sink => sink.audio('sess_1', { pcm: pcm(480, 6), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station' }));
    clock = 1_300;
    tapped.onInterrupted!();
    tapped.onContextRequest!({ id: 'call_1', query: 'wifi password' });
    tapped.onTranscript({ participantId: 'p_guest', role: 'guest', kind: 'original', language: 'en', text: 'hello', sourceIds: [], delivery: 'received', provider: 'gemini', modeEpoch: 1, final: true });
    tapped.onTranscript({ participantId: 'arbio-station', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Hi there', sourceIds: [], delivery: 'generated', provider: 'gemini', modeEpoch: 1, final: true, recipient: 'guest' });
    expect(callbacks).toMatchObject({ audio: 2, transcripts: 2, interrupts: 1, requests: 1 });

    await port.connectTranscription({ language: 'en', role: 'guest', participantId: 'p_guest', modeEpoch: 1 }, baseCallbacks());
    const stt = fakes.sttCallbacks[0]!;
    stt.onTranscript({ participantId: 'p_guest', role: 'guest', kind: 'original', language: 'en', text: 'hel', sourceIds: [], delivery: 'received', provider: 'gradium', modeEpoch: 1, final: false });
    stt.onTranscript({ participantId: 'p_guest', role: 'guest', kind: 'original', language: 'en', text: 'hello', sourceIds: [], delivery: 'received', provider: 'gradium', modeEpoch: 1, final: true });

    controller.emit(sink => sink.stopped('sess_1', 1, ['human']));
    controller.emit(sink => sink.stopped('sess_1', 1, ['guest']));
    clock = 2_000;
    controller.active.delete('sess_1');
    controller.emit(sink => sink.snapshotChanged('sess_1'));
    expect(recorder.dirFor('sess_1')).toBeUndefined();

    // Late provider output after the end still flows through, but is not recorded or reopened.
    tapped.onAudio({ pcm: pcm(480, 1), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station' });
    await port.connectVoice('en', 2, baseCallbacks());
    expect(callbacks.audio).toBe(3);
    expect(log).toHaveBeenCalledTimes(1);
    await recorder.close();
    expect(controller.sinkCount()).toBe(0);

    expect(await readdir(join(dir, 'recordings'))).toHaveLength(1);
    const mic = parseWav(await readFile(join(folder, 'guest-mic.wav')));
    expect(mic).toMatchObject({ sampleRate: 16_000, dataSize: 640 });
    expect(Buffer.compare(mic.data, Buffer.concat([pcm(320, 7), pcm(320, 8)]))).toBe(0);
    const out = parseWav(await readFile(join(folder, 'arbio-station-out.wav')));
    expect(out).toMatchObject({ sampleRate: 24_000, dataSize: 960 });
    expect(Buffer.compare(out.data, Buffer.concat([pcm(480, 5), pcm(480, 6)]))).toBe(0);

    const timeline = await lines(join(folder, 'arbio-station-out-timeline.jsonl'));
    expect(timeline.map(l => l.type)).toEqual(['voice_connect', 'audio', 'audio', 'interrupted', 'tool_call', 'turnComplete', 'stop', 'recording_closed']);
    expect(timeline[1]).toEqual({ type: 'audio', tMs: 250, bytes: 480, itemId: 'it_1', modeEpoch: 1 });
    expect(timeline[2]).toMatchObject({ itemId: null, bytes: 480 });
    expect(timeline[4]).toMatchObject({ id: 'call_1', query: 'wifi password' });
    expect(timeline[6]).toMatchObject({ modeEpoch: 1, recipients: ['guest'] });
    expect(timeline[7]).toMatchObject({ tMs: 1_000, reason: 'session_ended', guestMicBytes: 640, arbioStationOutBytes: 960 });

    const events = await lines(join(folder, 'events.jsonl'));
    expect(events.map(e => [e.source, e.role, e.text])).toEqual([['gemini', 'guest', 'hello'], ['gemini', 'arbio-station', 'Hi there'], ['gradium', 'guest', 'hello']]);
    expect(events[0]).toMatchObject({ type: 'transcript', tMs: 300, final: true });
  });

  it('never records unaccepted provider PCM and redacts provider captions', async () => {
    const recorder = new SessionRecorder({ dataDir: dir });
    const controller = fakeController();
    controller.active.add('sess_code');
    recorder.attach(controller.source);
    const fakes = fakeProviders();
    await recorder.providersFor('sess_code', fakes.port).connectVoice('en', 1, baseCallbacks());
    const folder = recorder.dirFor('sess_code')!;
    fakes.voiceCallbacks[0]!.onAudio({ pcm: pcm(480, 9), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station' });
    fakes.voiceCallbacks[0]!.onTranscript({ participantId: 'model', role: 'arbio-station', kind: 'assistant', language: 'en', text: 'Your code is 482913', sourceIds: [], delivery: 'generated', provider: 'fake', modeEpoch: 1, final: true });
    await recorder.close();
    const out = parseWav(await readFile(join(folder, 'arbio-station-out.wav')));
    expect(out.dataSize).toBe(0);
    expect(JSON.stringify(await lines(join(folder, 'events.jsonl')))).not.toContain('482913');
  });

  it('does not record unsafe or already-ended sessions and passes calls straight through', async () => {
    const log = vi.fn();
    const recorder = new SessionRecorder({ dataDir: dir, log });
    const controller = fakeController();
    recorder.attach(controller.source);
    const fakes = fakeProviders();
    const ended = recorder.providersFor('sess_ended', fakes.port);
    const unsafe = recorder.providersFor('../escape', fakes.port);
    const callbacks = baseCallbacks();
    await ended.connectVoice('en', 1, callbacks);
    controller.active.add('../escape');
    (await unsafe.connectVoice('en', 1, callbacks)).sendAudio(guestFrame(pcm(2, 1), 0));
    expect(fakes.voiceCallbacks[0]).toBe(callbacks);
    expect(fakes.sent).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();
    await recorder.close();
    await expect(readdir(join(dir, 'recordings'))).rejects.toThrow();
  });

  it('keeps the call working when the recording cannot be written', async () => {
    const blocker = join(dir, 'not-a-dir');
    await writeFile(blocker, 'x');
    const warn = vi.fn();
    const recorder = new SessionRecorder({ dataDir: blocker, warn });
    const fakes = fakeProviders();
    const port = recorder.providersFor('sess_2', fakes.port);
    const callbacks = baseCallbacks();
    const conn = await port.connectVoice('en', 1, callbacks);
    conn.sendAudio(guestFrame(pcm(320, 1), 0));
    fakes.voiceCallbacks[0]!.onAudio({ pcm: pcm(480, 1), sampleRate: 24_000, modeEpoch: 1, recipient: 'guest', source: 'arbio-station' });
    await recorder.close();
    expect(fakes.sent).toHaveLength(1);
    expect(callbacks.audio).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('patches WAV headers periodically while the session is still open', async () => {
    const controller = fakeController();
    controller.active.add('sess_3');
    const recorder = new SessionRecorder({ dataDir: dir, patchIntervalMs: 20 });
    recorder.attach(controller.source);
    const fakes = fakeProviders();
    const conn = await recorder.providersFor('sess_3', fakes.port).connectVoice('en', 1, baseCallbacks());
    conn.sendAudio(guestFrame(pcm(640, 2), 0));
    const folder = recorder.dirFor('sess_3')!;
    await vi.waitFor(async () => { expect(parseWav(await readFile(join(folder, 'guest-mic.wav'))).dataSize).toBe(640); });
    await recorder.close();
  });

  it('is enabled only by the literal value true', () => {
    expect(recordingEnabled({})).toBe(false);
    expect(recordingEnabled({ RECORD_SESSIONS: 'false' })).toBe(false);
    expect(recordingEnabled({ RECORD_SESSIONS: '1' })).toBe(false);
    expect(recordingEnabled({ RECORD_SESSIONS: 'true' })).toBe(true);
  });
});
