import { describe, expect, it } from 'vitest';
import * as api from '../src/index.js';

describe('lane A public surface (src/exports/lane-a.ts)', () => {
  it('exports the tree, shift and incident helpers', () => {
    for (const name of [
      'childCaseRef',
      'parentSummaryOf',
      'hasLiveChildCases',
      'shiftPromptFor',
      'shiftEndStep',
      'handoverEscalationStep',
      'dutyIntervals',
      'isOnDuty',
      'shiftEndToPrompt',
      'encodeBlockReason',
      'decodeBlockReason',
      'approvingHuman',
      'proposeIncidentChildCase',
      'incidentChildKey',
      // step-0 names lane A implements
      'deriveNextActor',
      'deriveSubticketNextActor',
      'deriveBlockingChild',
    ]) {
      expect(api, name).toHaveProperty(name);
    }
  });
});
