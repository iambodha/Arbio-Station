/**
 * Regression tests for the W2 review (R-W2-intelligence.md), one describe block per finding.
 * The reviewer's reproductions are encoded here as-is. All key-shaped strings are synthetic
 * markers assembled at runtime; no real credential is used.
 */
import { describe, expect, it } from 'vitest';
import {
  createIntelligenceService,
  createRecordingActionPort,
  sanitizeText,
  sequentialIds,
} from '../../src/agent/index.js';
import { redactString } from '../../src/logging/redact.js';
import { scenario, staffCtx, voiceCtx, worldOf } from './fixtures.js';
import { noLlm } from './plans.js';

const s09 = scenario('S09');

/** Synthetic provider-key markers (never real keys). */
const OPENAI_MARKER = ['sk', 'proj', 'SYNTHETICtestMARKER000001'].join('-');
const GOOGLE_MARKER = `AIza${'SyntheticTestMarker'.padEnd(35, '0')}`;
const BEARER_MARKER = 'syntheticBearerMarker0001';

describe('review #2: provider keys are masked in prompts and in every run/step error path', () => {
  it('the shared redactor masks unlabelled provider keys, labelled api keys and bearer tokens', () => {
    const text = `keys ${OPENAI_MARKER} and ${GOOGLE_MARKER}; GEMINI_API_KEY=plainvalue123; "apiKey": "anothervalue456"; Authorization: Bearer ${BEARER_MARKER}`;
    const out = redactString(text);
    for (const leak of [
      OPENAI_MARKER,
      GOOGLE_MARKER,
      'plainvalue123',
      'anothervalue456',
      BEARER_MARKER,
    ]) {
      expect(out).not.toContain(leak);
    }
    expect(out).toContain('[KEY]');
    expect(sanitizeText(`try ${OPENAI_MARKER} please`).text).toBe('try [KEY] please');
  });

  it('a non-LLM dependency error carrying a key never reaches run.outcome.error or the trace', async () => {
    const ports = worldOf([s09]);
    const service = createIntelligenceService({
      ...ports,
      context: {
        ...ports.context,
        async rankEvidence() {
          throw new Error(`upstream rejected key ${OPENAI_MARKER} (token Bearer ${BEARER_MARKER})`);
        },
      },
      gateway: noLlm(),
      actions: createRecordingActionPort(),
      ids: sequentialIds(),
    });
    const handle = await service.startRun(voiceCtx(), {
      subject: { caseId: s09.caseId },
      purpose: 'plan',
      trigger: { kind: 'manual', ref: null, instruction: `use ${GOOGLE_MARKER} for the lookup` },
    });
    const { run, steps } = await handle.done;
    expect(run.status).toBe('failed');
    const frames = [];
    for await (const f of service.streamRun(staffCtx(), handle.runId)) frames.push(f);
    const persisted = JSON.stringify({
      run,
      steps,
      frames,
      view: await service.getRun(staffCtx(), run.id),
    });
    for (const leak of [OPENAI_MARKER, GOOGLE_MARKER, BEARER_MARKER]) {
      expect(persisted).not.toContain(leak);
    }
    expect(run.outcome.error?.message).toContain('[KEY]');
    expect(steps.find((s) => s.kind === 'error')?.summary).toContain('[KEY]');
  });
});
