import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CaseIdSchema,
  ConversationStreamEventSchema,
  canTransition,
  eventEnvelope,
  isMintedId,
  ProblemDetailsSchema,
  ReservationIdSchema,
  SubmitTurnRequestSchema,
  TurnAckSchema,
  UtcTimestampSchema,
} from '../src/index.js';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });

describe('browser safety', () => {
  it('src/ imports nothing but zod and itself (no node:*, no process/Buffer)', () => {
    for (const file of files(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/from '([^']+)'/g)) {
        const spec = m[1] ?? '';
        expect(spec === 'zod' || spec.startsWith('.'), `${file}: ${spec}`).toBe(true);
      }
      expect(/\bprocess\.|\bBuffer\b|require\(/.test(text), file).toBe(false);
    }
  });
});

describe('ids and primitives', () => {
  it('accepts minted, legacy and external ids where documented', () => {
    expect(CaseIdSchema.safeParse('cas_01jdq7m3k2a9x8c7v6b5n4m3k2').success).toBe(true);
    expect(CaseIdSchema.safeParse('cas-000000000001').success).toBe(true);
    expect(CaseIdSchema.safeParse('cas_SHOUT').success).toBe(false);
    expect(ReservationIdSchema.safeParse('rsv-3eeb36b503f1').success).toBe(true);
    expect(ReservationIdSchema.safeParse('rsv_3eeb36b503f1').success).toBe(false);
    expect(isMintedId('case', 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2')).toBe(true);
    expect(isMintedId('case', 'cas-000000000001')).toBe(false);
  });

  it('only accepts UTC timestamps with Z', () => {
    expect(UtcTimestampSchema.safeParse('2026-11-28T09:00:00.000Z').success).toBe(true);
    expect(UtcTimestampSchema.safeParse('2026-11-28T10:00:00+01:00').success).toBe(false);
  });
});

describe('voice turn contract (S2)', () => {
  const turn = {
    schemaVersion: 1,
    turnId: 'trn_01jdq7m3k2a9x8c7v6b5n4m3k2',
    revision: 1,
    speaker: 'guest',
    text: { original: 'Die Heizung ist kalt und das Türschloss piept', language: 'de' },
    final: true,
    observedAt: '2026-11-28T09:00:00.000Z',
    asr: { provider: 'gradium', confidence: 0.92 },
    audio: { startMs: 1200, endMs: 4800 },
  };

  it('accepts a raw final turn and rejects smuggled local triage', () => {
    expect(SubmitTurnRequestSchema.safeParse(turn).success).toBe(true);
    expect(
      SubmitTurnRequestSchema.safeParse({ ...turn, category: 'heating_hot_water' }).success,
    ).toBe(false);
    expect(
      SubmitTurnRequestSchema.safeParse({ ...turn, ticketId: 'cas-000000000001' }).success,
    ).toBe(false);
  });

  it('acks with multiple case ids for a multi-intent turn', () => {
    const ack = TurnAckSchema.parse({
      accepted: true,
      conversationId: 'cnv_01jdq7m3k2a9x8c7v6b5n4m3k2',
      turnId: turn.turnId,
      revision: 1,
      duplicate: false,
      acceptedAt: '2026-11-28T09:00:00.120Z',
      runId: 'run_01jdq7m3k2a9x8c7v6b5n4m3k2',
      caseIds: ['cas_01jdq7m3k2a9x8c7v6b5n4m3k2', 'cas_01jdq7m3k2a9x8c7v6b5n4m3k3'],
      problemIds: ['prb_01jdq7m3k2a9x8c7v6b5n4m3k2', 'prb_01jdq7m3k2a9x8c7v6b5n4m3k3'],
      nextCursor: 'cnv:42',
      acknowledgement: { text: 'Danke, ich kümmere mich darum.', language: 'de' },
    });
    expect(ack.caseIds).toHaveLength(2);
  });

  it('stream frames are {id, type, occurredAt, data}', () => {
    const frame = ConversationStreamEventSchema.parse({
      ...eventEnvelope('cnv:43', 'action.execution_unknown'),
      occurredAt: '2026-11-28T09:01:00.000Z',
      data: {
        actionId: 'act_01jdq7m3k2a9x8c7v6b5n4m3k2',
        caseId: 'cas_01jdq7m3k2a9x8c7v6b5n4m3k2',
        state: 'unknown',
        guestSummary: 'Wir prüfen gerade, ob der Techniker die Anfrage erhalten hat.',
        at: '2026-11-28T09:01:00.000Z',
      },
    });
    expect(frame.type).toBe('action.execution_unknown');
  });
});

describe('problem details (RFC 9457)', () => {
  it('parses the skeleton 501 body', () => {
    expect(
      ProblemDetailsSchema.parse({
        type: 'not_implemented',
        title: 'Not implemented',
        status: 501,
        requestId: 'req-12345678',
        operationId: 'claimCase',
      }).type,
    ).toBe('not_implemented');
    expect(canTransition('verifying', 'resolved')).toBe(true);
  });
});
