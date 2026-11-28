import { describe, expect, it } from 'vitest';
import type { Guidance, SessionSnapshot, TranscriptItem } from '@arbio-station/voice-contracts';
import { buildCaptionRows, clientReducer, guidanceStalenessReason, initialClientState, isGuidanceCurrent } from './sessionReducer';

function transcriptItem(overrides: Partial<TranscriptItem>): TranscriptItem {
  return {
    id: 'item-1',
    sessionId: 'session-test',
    participantId: 'participant-guest',
    role: 'guest',
    kind: 'original',
    language: 'en',
    text: 'text',
    timestamp: '2026-01-01T10:00:00.000Z',
    sourceIds: [],
    revision: 0,
    delivery: 'received',
    provider: 'fixture',
    modeEpoch: 2,
    final: true,
    ...overrides
  };
}

function snapshotFixture(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: 'session-test',
    unitId: 'demo-unit',
    createdAt: '2026-01-01T09:00:00.000Z',
    status: 'active',
    mode: 'ai',
    modeEpoch: 2,
    version: 8,
    language: 'en',
    humanLanguage: 'de',
    transport: 'local',
    participants: [],
    transcript: [],
    cards: [],
    gaps: [],
    providers: [],
    demo: true,
    ...overrides
  };
}

function guidanceFixture(overrides: Partial<Guidance> = {}): Guidance {
  return {
    id: 'guide-1',
    sessionId: 'session-test',
    basedOnVersion: 8,
    modeEpoch: 2,
    action: 'answer',
    text: 'Use the approved house-guide answer.',
    sourceIds: ['source-1'],
    uncertainties: [],
    createdAt: '2026-01-01T10:01:00.000Z',
    status: 'pending',
    ...overrides
  };
}

describe('caption corrections', () => {
  it('hides superseded captions in the participant view while preserving them for inspection', () => {
    const original = transcriptItem({ id: 'old', text: 'The kitchen tap is broken.', timestamp: '2026-01-01T10:00:00.000Z' });
    const correction = transcriptItem({ id: 'new', text: 'I mean the shower is broken.', timestamp: '2026-01-01T10:00:03.000Z', revision: 1, supersedes: 'old' });

    const participantRows = buildCaptionRows([original, correction], false);
    expect(participantRows.map((row) => row.id)).toEqual(['new']);

    const inspectorRows = buildCaptionRows([original, correction], true);
    expect(inspectorRows.map((row) => row.id)).toEqual(['old', 'new']);
    expect(inspectorRows[0]?.superseded).toBe(true);
    expect(inspectorRows[0]?.correctedBy).toBe('new');
  });

  it('keeps original and translation labels distinct', () => {
    const original = transcriptItem({ id: 'source', kind: 'original', text: 'Bonjour' });
    const translation = transcriptItem({ id: 'rendition', kind: 'translation', role: 'human', language: 'de', text: 'Hallo', recipient: 'human' });
    const rows = buildCaptionRows([original, translation], false);
    expect(rows.find((row) => row.id === 'source')?.kindLabel).toBe('Original');
    expect(rows.find((row) => row.id === 'rendition')?.kindLabel).toBe('Translation');
  });

  it('coalesces word-by-word STT fragments into readable sentences while splitting on pauses, punctuation, and assistant turns', () => {
    const w1 = transcriptItem({ id: 'w1', text: 'basically', provider: 'gradium-stt', timestamp: '2026-01-01T10:00:01.000Z' });
    const w2 = transcriptItem({ id: 'w2', text: 'the', provider: 'gradium-stt', timestamp: '2026-01-01T10:00:01.300Z' });
    const w3 = transcriptItem({ id: 'w3', text: "heater's", provider: 'gradium-stt', timestamp: '2026-01-01T10:00:01.650Z' });
    const w4 = transcriptItem({ id: 'w4', text: 'broken', provider: 'gradium-stt', timestamp: '2026-01-01T10:00:01.950Z', final: false });
    const ai = transcriptItem({ id: 'ai1', role: 'arbio-station', kind: 'assistant', text: 'Let me check that.', provider: 'gemini-live', timestamp: '2026-01-01T10:00:02.500Z' });
    const w5 = transcriptItem({ id: 'w5', text: 'okay', provider: 'gradium-stt', timestamp: '2026-01-01T10:00:06.000Z' });
    const w6 = transcriptItem({ id: 'w6', text: 'thanks', provider: 'gradium-stt', timestamp: '2026-01-01T10:00:06.400Z' });

    const rows = buildCaptionRows([w1, w2, w3, w4, ai, w5, w6], false);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: 'w1', text: "basically the heater's broken", final: false });
    expect(rows[1]).toMatchObject({ id: 'ai1', text: 'Let me check that.' });
    expect(rows[2]).toMatchObject({ id: 'w5', text: 'okay thanks', final: true });
  });
});

describe('guidance currency', () => {
  it('rejects stale epochs and superseded conversation versions conservatively', () => {
    const snapshot = snapshotFixture({ version: 8, modeEpoch: 2 });
    expect(isGuidanceCurrent(guidanceFixture(), snapshot)).toBe(true);
    expect(isGuidanceCurrent(guidanceFixture({ modeEpoch: 1 }), snapshot)).toBe(false);
    expect(isGuidanceCurrent(guidanceFixture({ basedOnVersion: 7 }), snapshot)).toBe(false);
    expect(isGuidanceCurrent(guidanceFixture({ status: 'discarded' }), snapshot)).toBe(false);
  });

  it('explains why guidance must not be used', () => {
    const snapshot = snapshotFixture({ version: 9, modeEpoch: 3 });
    expect(guidanceStalenessReason(guidanceFixture({ modeEpoch: 2 }), snapshot)).toMatch(/mode change/i);
    expect(guidanceStalenessReason(guidanceFixture({ modeEpoch: 3, basedOnVersion: 8 }), snapshot)).toMatch(/conversation changed/i);
  });
});

describe('client reducer media state', () => {
  it('resets measured input whenever capture is not active', () => {
    const capturing = clientReducer(initialClientState, { type: 'input-level', level: 0.8 });
    const muted = clientReducer(capturing, { type: 'microphone', microphone: 'muted' });
    expect(muted.inputLevel).toBe(0);
  });

  it('counts untagged generated-output losses without inventing item linkage', () => {
    const once = clientReducer(initialClientState, { type: 'unaccounted-playback-loss' });
    const twice = clientReducer(once, { type: 'unaccounted-playback-loss' });
    expect(twice.unaccountedPlaybackLosses).toBe(2);
  });

  it('deduplicates guidance updates by id', () => {
    const first = clientReducer(initialClientState, { type: 'guidance', guidance: guidanceFixture() });
    const second = clientReducer(first, { type: 'guidance', guidance: guidanceFixture({ text: 'updated' }) });
    expect(second.guidance).toHaveLength(1);
    expect(second.guidance[0]?.text).toBe('updated');
  });
});
