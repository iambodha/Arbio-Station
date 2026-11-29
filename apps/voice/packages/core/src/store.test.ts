import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionController } from './controller';
import { LIMITS } from './limits';
import { JsonFilePersistence, MemoryPersistence } from './persistence';
import { SessionError, SessionStore } from './store';
import { createFakeContext, createFakeProviders } from './testing/fakes';
import { buildSnapshot } from './views';

const UNIT = 'demo-unit-01';
const create = (store: SessionStore) => store.create({ language: 'en', humanLanguage: 'de', transport: 'local' });
const original = (participantId: string, text: string, final = true) => ({
  participantId, role: 'guest' as const, kind: 'original' as const, language: 'en' as const, text, sourceIds: [],
  delivery: 'received' as const, provider: 'test', modeEpoch: 0, final
});

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tempDir = (): string => { const dir = mkdtempSync(join(tmpdir(), 'arbio-station-core-')); dirs.push(dir); return dir; };

describe('SessionStore', () => {
  it('authenticates per session and rejects cross-session tokens', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const a = create(store);
    const b = create(store);
    expect(store.authenticate(a.record.id, a.tokens.guest)).toBe('guest');
    expect(store.authenticate(a.record.id, a.tokens.operator)).toBe('operator');
    expect(store.authenticate(a.record.id, b.tokens.operator)).toBeNull();
    expect(store.authenticate('ses_missing', a.tokens.guest)).toBeNull();
  });

  it('persists one private file per session with only token digests', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const { record, tokens } = create(store);
    store.flush();
    const file = join(dir, 'core', 'sessions', `${record.id}.json`);
    const body = readFileSync(file, 'utf8');
    for (const token of Object.values(tokens)) expect(body).not.toContain(token);
    // Windows does not expose POSIX permission bits; token secrecy is checked above on every OS.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // Reload validates and still authenticates via digest.
    const reloaded = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    expect(reloaded.authenticate(record.id, tokens.human)).toBe('human');
    // Restart while active records an honest coverage gap.
    expect(reloaded.get(record.id)?.gaps.some(g => g.reason.includes('Server restarted'))).toBe(true);
  });

  it('quarantines a tampered session file instead of discarding other sessions or overwriting evidence', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const good = create(store);
    const bad = create(store);
    store.flush();
    const badFile = join(dir, 'core', 'sessions', `${bad.record.id}.json`);
    const tampered = JSON.parse(readFileSync(badFile, 'utf8'));
    tampered.tokenHashes.guest = 'not-a-digest';
    const tamperedBody = JSON.stringify(tampered);
    writeFileSync(badFile, tamperedBody);
    const persistence = new JsonFilePersistence(dir, { debounceMs: 1 });
    const reloaded = new SessionStore({ persistence, unitId: UNIT });
    expect(reloaded.authenticate(good.record.id, good.tokens.operator)).toBe('operator');
    expect(reloaded.get(bad.record.id)).toBeUndefined();
    // The rejected file is preserved byte-for-byte outside the live directory.
    const rejected = readdirSync(join(dir, 'core', 'rejected'));
    expect(rejected).toHaveLength(1);
    expect(readFileSync(join(dir, 'core', 'rejected', rejected[0]!), 'utf8')).toBe(tamperedBody);
    // Further activity writes only the dirty session; it cannot clobber the quarantined one.
    create(reloaded);
    reloaded.flush();
    expect(readFileSync(join(dir, 'core', 'rejected', rejected[0]!), 'utf8')).toBe(tamperedBody);
  });

  it('quarantines oversize files and refuses to start when the store directory is unreadable', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const { record } = create(store);
    store.flush();
    const loaded = new JsonFilePersistence(dir, { debounceMs: 1, maxFileBytes: 64 }).load();
    expect(loaded).toEqual([]);
    expect(existsSync(join(dir, 'core', 'sessions', `${record.id}.json`))).toBe(false);
    expect(readdirSync(join(dir, 'core', 'rejected'))).toHaveLength(1);
    const blocked = tempDir();
    mkdirSync(join(blocked, 'core'), { recursive: true });
    writeFileSync(join(blocked, 'core', 'sessions'), 'not a directory');
    expect(() => new JsonFilePersistence(blocked).load()).toThrow();
  });

  it('removes only the purged session file', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const a = create(store);
    const b = create(store);
    store.flush();
    store.purge(a.record.id);
    store.flush();
    expect(readdirSync(join(dir, 'core', 'sessions'))).toEqual([`${b.record.id}.json`]);
  });

  it('enforces a per-session text budget across appends, partial growth and corrections', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    const chunk = 'x'.repeat(LIMITS.maxTextLength);
    const fits = Math.floor(LIMITS.maxSessionTextChars / chunk.length);
    for (let i = 0; i < fits; i += 1) expect(store.appendTranscript(record.id, original(guest.id, chunk))).not.toBeNull();
    expect(store.textUsage(record.id)).toBeLessThanOrEqual(LIMITS.maxSessionTextChars);
    expect(store.appendTranscript(record.id, original(guest.id, chunk))).toBeNull();
    expect(record.storageLimited).toBe(true);
    expect(record.gaps.filter(g => !g.endedAt && g.reason.includes('storage limit'))).toHaveLength(1);
    expect(() => store.correctTranscript(record.id, record.transcript[0]!.id, chunk, 'typed')).toThrow(/storage limit/);
    expect(store.textUsage(record.id)).toBeLessThanOrEqual(LIMITS.maxSessionTextChars);
  });

  it('stops a growing partial at the budget and finalises it', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    // Fill to exactly budget - 10 characters.
    let remaining = LIMITS.maxSessionTextChars - 10;
    while (remaining > 0) {
      const size = Math.min(LIMITS.maxTextLength, remaining);
      store.appendTranscript(record.id, original(guest.id, 'x'.repeat(size)));
      remaining -= size;
    }
    const partial = store.appendTranscript(record.id, original(guest.id, 'a', false))!;
    expect(store.updatePartial(record.id, partial.id, { text: 'a'.repeat(5), final: false })).not.toBeNull();
    expect(store.updatePartial(record.id, partial.id, { text: 'a'.repeat(50), final: false })).toBeNull();
    expect(store.getItem(record.id, partial.id)).toMatchObject({ text: 'aaaaa', final: true });
    expect(store.textUsage(record.id)).toBe(LIMITS.maxSessionTextChars - 5);
    expect(record.storageLimited).toBe(true);
  });

  it('keeps reserved capacity for lifecycle events and coalesces repetitive control events', () => {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT, now: () => now });
    const { record } = create(store);
    for (let i = 0; i < 50; i += 1) store.logEvent(record.id, 'stop_speaking', 'guest');
    const stops = record.events.filter(e => e.type === 'stop_speaking');
    expect(stops).toHaveLength(1);
    expect(stops[0]!.detail?.repeated).toBe(50);
    store.logEvent(record.id, 'audio_frames_missing', 'guest', { missing: 3 });
    store.logEvent(record.id, 'audio_frames_missing', 'guest', { missing: 4 });
    expect(record.events.find(e => e.type === 'audio_frames_missing')?.detail?.missing).toBe(7);
    // Flood with distinct non-protected events: they stop at the noisy cap.
    for (let i = 0; i < LIMITS.maxEvents; i += 1) { now += 1; store.logEvent(record.id, 'playback_rendered', 'guest', { itemId: `i${i}` }); }
    expect(record.events.length).toBe(LIMITS.maxEvents - LIMITS.reservedEvents);
    store.changeMode(record.id, 'direct', 'operator');
    store.end(record.id, 'operator', 'done');
    expect(record.events.some(e => e.type === 'mode_committed')).toBe(true);
    expect(record.events.some(e => e.type === 'session_ended')).toBe(true);
    expect(record.storageLimited).toBe(true);
  });

  it('reserves gap capacity that noisy client-influenced gaps cannot use', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    for (let i = 0; i < LIMITS.maxGaps; i += 1) {
      const gap = store.openGap(record.id, `Audio frames missing (${i})`, undefined, { noisy: true });
      store.closeGaps(record.id, g => g.id === gap.id);
    }
    expect(record.gaps.length).toBe(LIMITS.maxGaps - LIMITS.reservedGaps);
    store.openGap(record.id, 'Original transcription (guest) failed to connect');
    expect(record.gaps.some(g => g.reason.includes('failed to connect'))).toBe(true);
  });

  it('bumps version on visible changes and epoch on mode change', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const v0 = record.version;
    const guest = store.join(record.id, 'guest');
    expect(record.version).toBeGreaterThan(v0);
    store.appendTranscript(record.id, original(guest.id, 'hello'));
    const before = record.version;
    expect(store.changeMode(record.id, 'translated', 'operator')).toBe(1);
    expect(record.mode).toBe('translated');
    expect(record.version).toBeGreaterThan(before);
  });

  it('keeps corrections append-only and the current view without superseded items', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    const first = store.appendTranscript(record.id, original(guest.id, 'meet at 15:00'))!;
    const fix = store.correctTranscript(record.id, first.id, 'meet at 17:00', 'test');
    expect(fix.supersedes).toBe(first.id);
    expect(fix.revision).toBe(first.revision + 1);
    expect(record.transcript).toHaveLength(2);
    expect(store.getItem(record.id, first.id)?.text).toBe('meet at 15:00');
    const snapshot = buildSnapshot(record, 'guest', [], true);
    expect(snapshot.transcript.map(i => i.text)).toEqual(['meet at 17:00']);
    expect(() => store.correctTranscript(record.id, first.id, 'again', 'test')).toThrow();
  });

  it('only mutates non-final partials', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    const partial = store.appendTranscript(record.id, original(guest.id, 'hel', false))!;
    expect(store.updatePartial(record.id, partial.id, { text: 'hello', final: true })?.text).toBe('hello');
    expect(store.updatePartial(record.id, partial.id, { text: 'changed', final: true })).toBeNull();
  });

  it('filters snapshots per recipient', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    store.appendTranscript(record.id, original(guest.id, 'hi'));
    store.appendTranscript(record.id, { ...original('system', 'Gradium key missing'), role: 'system', kind: 'notice', recipient: 'operator' });
    store.appendTranscript(record.id, { ...original(guest.id, 'Hallo'), kind: 'translation', recipient: 'human', language: 'de' });
    store.openGap(record.id, 'Original transcription (guest) not configured', guest.id);
    const providers = [{ id: 'x', label: 'X', configured: false, state: 'unconfigured' as const, detail: 'internal detail' }];
    const asGuest = buildSnapshot(record, 'guest', providers, true);
    expect(asGuest.transcript.map(i => i.text)).toEqual(['hi']);
    expect(asGuest.gaps[0]?.reason).not.toContain('Gradium');
    expect(asGuest.gaps[0]?.reason).not.toContain('configured');
    expect(asGuest.providers[0]?.detail).toBeUndefined();
    const asHuman = buildSnapshot(record, 'human', providers, true);
    expect(asHuman.transcript.map(i => i.text)).toEqual(['hi', 'Hallo']);
    const asOperator = buildSnapshot(record, 'operator', providers, true);
    expect(asOperator.transcript).toHaveLength(3);
    expect(JSON.stringify(asOperator)).not.toContain(record.tokenHashes.operator);
  });

  it('bounds transcript storage and records an explicit gap', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    for (let i = 0; i < LIMITS.maxTranscriptItems; i += 1) store.appendTranscript(record.id, original(guest.id, `t${i}`));
    expect(store.appendTranscript(record.id, original(guest.id, 'overflow'))).toBeNull();
    expect(record.storageLimited).toBe(true);
    expect(record.gaps.some(g => g.reason.includes('storage limit'))).toBe(true);
    expect(buildSnapshot(record, 'operator', [], true).transcript.length).toBeLessThanOrEqual(LIMITS.maxSnapshotTranscript);
  });

  it('ends idempotently, closes gaps and discards pending guidance', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    const { record } = create(store);
    store.join(record.id, 'guest');
    store.openGap(record.id, 'x');
    store.addGuidance(record.id, { id: 'g', sessionId: record.id, basedOnVersion: 0, modeEpoch: 0, action: 'wait', text: '', sourceIds: [], uncertainties: [], createdAt: '', status: 'pending' });
    store.end(record.id, 'operator', 'test');
    const endedAt = record.endedAt;
    store.end(record.id, 'operator', 'again');
    expect(record.endedAt).toBe(endedAt);
    expect(record.gaps.every(g => g.endedAt)).toBe(true);
    expect(record.guidance[0]?.status).toBe('discarded');
    expect(record.participants.every(p => !p.connected)).toBe(true);
    expect(() => store.appendTranscript(record.id, original('x', 'late'))).toThrow();
    expect(record.events.filter(e => e.type === 'session_ended')).toHaveLength(1);
  });

  it('sweeps inactive sessions and purges expired ones so tokens stop working', () => {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT, now: () => now });
    const { record, tokens } = create(store);
    store.join(record.id, 'guest');
    now += LIMITS.inactivityMs + 1;
    // A connected (quiet) participant is not abandonment.
    expect(store.sweep().inactive).toEqual([]);
    store.leave(record.id, 'guest');
    now += LIMITS.inactivityMs + 1;
    expect(store.sweep().inactive).toEqual([record.id]);
    now += LIMITS.sessionTtlMs;
    const { purged } = store.sweep();
    expect(purged).toEqual([record.id]);
    store.purge(record.id);
    expect(store.authenticate(record.id, tokens.operator)).toBeNull();
  });

  it('enforces the active-session cap', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    for (let i = 0; i < LIMITS.maxActiveSessions; i += 1) create(store);
    expect(() => create(store)).toThrow(/Too many active sessions/);
  });

  it('supports per-session unitId and reservationId, logs them in session_started, persists them, and exposes them in snapshots', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });

    // Default unitId and omitted reservationId keep backwards compatibility.
    const defaultSession = create(store);
    expect(defaultSession.record.unitId).toBe(UNIT);
    expect(defaultSession.record.reservationId).toBeUndefined();
    const defaultStarted = defaultSession.record.events.find(e => e.type === 'session_started');
    expect(defaultStarted?.detail).toMatchObject({ unitId: UNIT });
    expect(defaultStarted?.detail?.reservationId).toBeUndefined();
    const defaultSnap = buildSnapshot(defaultSession.record, 'guest', [], true);
    expect(defaultSnap.unitId).toBe(UNIT);
    expect('reservationId' in defaultSnap).toBe(false);

    // Explicit per-session unitId and reservationId override default.
    const custom = store.create({
      language: 'en',
      humanLanguage: 'de',
      transport: 'local',
      unitId: 'unt-a80ad179fd0b',
      reservationId: 'rsv-3eeb36b503f1'
    });
    expect(custom.record.unitId).toBe('unt-a80ad179fd0b');
    expect(custom.record.reservationId).toBe('rsv-3eeb36b503f1');
    const customStarted = custom.record.events.find(e => e.type === 'session_started');
    expect(customStarted?.detail).toMatchObject({
      transport: 'local',
      requestedTransport: 'local',
      unitId: 'unt-a80ad179fd0b',
      reservationId: 'rsv-3eeb36b503f1'
    });
    const customSnap = buildSnapshot(custom.record, 'operator', [], true);
    expect(customSnap.unitId).toBe('unt-a80ad179fd0b');
    expect(customSnap.reservationId).toBe('rsv-3eeb36b503f1');

    // Persistence round-trip validates against sessionRecordSchema and retains unitId + reservationId.
    store.flush();
    const reloaded = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const reloadedRecord = reloaded.get(custom.record.id);
    expect(reloadedRecord?.unitId).toBe('unt-a80ad179fd0b');
    expect(reloadedRecord?.reservationId).toBe('rsv-3eeb36b503f1');
  });

  it('rejects unsafe or invalid per-session unitId and reservationId values', () => {
    const store = new SessionStore({ persistence: new MemoryPersistence(), unitId: UNIT });
    for (const badUnit of ['', '../escape', 'unit/1', 'unit\\1', '.hidden', '-leading-dash', 'has space', 'u'.repeat(81)]) {
      let caught: unknown;
      try {
        store.create({ language: 'en', humanLanguage: 'de', transport: 'local', unitId: badUnit });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SessionError);
      expect((caught as SessionError).code).toBe('invalid_unit');
    }
    for (const badRes of ['', 'r'.repeat(121)]) {
      let caught: unknown;
      try {
        store.create({ language: 'en', humanLanguage: 'de', transport: 'local', reservationId: badRes });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SessionError);
      expect((caught as SessionError).code).toBe('invalid_reservation');
    }
    expect(store.all()).toHaveLength(0);
  });

  it('forwards per-session unitId and reservationId through SessionController.createSession', async () => {
    const controller = new SessionController({
      providers: createFakeProviders(),
      context: createFakeContext(),
      persistence: new MemoryPersistence(),
      unitId: UNIT,
      webOrigin: 'http://localhost:5173'
    });
    const fallback = await controller.createSession({ language: 'en', humanLanguage: 'de', transport: 'local' });
    expect(fallback.session.unitId).toBe(UNIT);
    expect(fallback.session.reservationId).toBeUndefined();

    const scoped = await controller.createSession({
      language: 'en',
      humanLanguage: 'de',
      transport: 'local',
      unitId: 'unt-6afae923ccc8',
      reservationId: 'rsv-03585cf0370c'
    });
    expect(scoped.session.unitId).toBe('unt-6afae923ccc8');
    expect(scoped.session.reservationId).toBe('rsv-03585cf0370c');
    expect(controller.snapshot(scoped.session.id, 'guest').reservationId).toBe('rsv-03585cf0370c');
  });

  it('redacts PIN and fixture keybox codes before writing session transcripts to disk', () => {
    const dir = tempDir();
    const store = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    const { record } = create(store);
    const guest = store.join(record.id, 'guest');
    store.appendTranscript(record.id, original(guest.id, 'My door PIN is 9876 and wheels are set to 1938 or 2580'));
    store.flush();
    const file = join(dir, 'core', 'sessions', `${record.id}.json`);
    const persisted = readFileSync(file, 'utf8');
    expect(persisted).not.toContain('9876');
    expect(persisted).not.toContain('1938');
    expect(persisted).not.toContain('2580');
    expect(persisted).toContain('[code withheld]');
    const reloaded = new SessionStore({ persistence: new JsonFilePersistence(dir, { debounceMs: 1 }), unitId: UNIT });
    expect(reloaded.get(record.id)?.transcript[0]?.text).toContain('[code withheld]');
  });
});
