import { describe, expect, it } from 'vitest';
import { decodeServerEventFrame, parseKnowledgeDocument, parseSessionCreated, parseSessionSnapshot } from './protocol';

const snapshot = {
  id: 'session-fixture',
  unitId: 'demo-unit',
  createdAt: '2026-01-01T09:00:00.000Z',
  status: 'active',
  mode: 'translated',
  modeEpoch: 3,
  version: 12,
  language: 'fr',
  humanLanguage: 'de',
  transport: 'local',
  participants: [
    { id: 'participant-guest', role: 'guest', language: 'fr', joinedAt: '2026-01-01T09:01:00.000Z', muted: false }
  ],
  transcript: [
    {
      id: 'transcript-1',
      sessionId: 'session-fixture',
      participantId: 'participant-guest',
      role: 'guest',
      kind: 'original',
      language: 'fr',
      text: 'Bonjour',
      timestamp: '2026-01-01T09:02:00.000Z',
      sourceIds: [],
      revision: 0,
      delivery: 'received',
      provider: 'fixture-provider',
      modeEpoch: 3,
      final: true
    }
  ],
  cards: [],
  gaps: [],
  providers: [{ id: 'fixture-provider', label: 'Fixture provider', configured: false, state: 'unconfigured' }],
  demo: true
};

describe('incoming protocol validation', () => {
  it('parses a valid filtered session snapshot', () => {
    const parsed = parseSessionSnapshot(snapshot);
    expect(parsed.id).toBe('session-fixture');
    expect(parsed.transcript[0]?.kind).toBe('original');
  });

  it('decodes valid ready, audio and stopped server events', () => {
    expect(decodeServerEventFrame(JSON.stringify({ type: 'ready', role: 'guest', room: { provider: 'local' } }))?.type).toBe('ready');
    expect(decodeServerEventFrame(JSON.stringify({ type: 'audio', pcm: 'AAAA', sampleRate: 16000, modeEpoch: 3, recipient: 'guest', source: 'translation' }))?.type).toBe('audio');
    expect(decodeServerEventFrame(JSON.stringify({ type: 'stopped', modeEpoch: 3 }))?.type).toBe('stopped');
  });

  it('rejects malformed or unsupported server frames without throwing', () => {
    expect(decodeServerEventFrame('not json')).toBeNull();
    expect(decodeServerEventFrame(JSON.stringify({ type: 'audio', pcm: 'AAAA', sampleRate: 4000, modeEpoch: 3, recipient: 'guest', source: 'translation' }))).toBeNull();
    expect(decodeServerEventFrame(JSON.stringify({ type: 'guidance', guidance: { id: 'incomplete' } }))).toBeNull();
  });

  it('validates session creation links and dummy capability shape', () => {
    const created = parseSessionCreated({
      session: snapshot,
      tokens: {
        guest: 'dummy-guest-token-123456',
        human: 'dummy-human-token-123456',
        operator: 'dummy-operator-token-123456'
      },
      links: {
        guest: 'http://127.0.0.1:5173/?session=session-fixture&role=guest#token=dummy-guest-token-123456',
        human: 'http://127.0.0.1:5173/?session=session-fixture&role=human#token=dummy-human-token-123456',
        operator: 'http://127.0.0.1:5173/?session=session-fixture&role=operator#token=dummy-operator-token-123456'
      }
    });
    expect(created.session.id).toBe('session-fixture');
  });

  it('parses optional document disclosure and rejects malformed permission flags', () => {
    const document = {
      id: 'doc-fixture',
      title: 'Synthetic house guide',
      unitId: 'demo-unit',
      version: 'v1',
      kind: 'house',
      pages: [{ page: 1, text: 'Use the blue umbrella.' }],
      approved: false,
      createdAt: '2026-01-01T09:00:00.000Z',
      disclosure: { maySpeak: true, mayDisplay: false }
    };

    const parsed = parseKnowledgeDocument(document);
    expect(parsed.disclosure).toEqual({ maySpeak: true, mayDisplay: false });
    expect(parseKnowledgeDocument({ ...document, disclosure: undefined }).disclosure).toBeUndefined();
    expect(() => parseKnowledgeDocument({ ...document, disclosure: { maySpeak: 'yes', mayDisplay: false } })).toThrow();
    expect(() => parseKnowledgeDocument({ ...document, disclosure: { maySpeak: true, mayDisplay: false, extra: true } })).toThrow();
  });
});
