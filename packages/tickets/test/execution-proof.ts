import type { ExecutionProof } from '@arbio-station/contracts-core';
import type { Actor } from '../src/domain/common.js';

/** Explicit deterministic evidence for hand-mapped scenario effects; no production adapter. */
export const executionProof = (actor: Actor): ExecutionProof =>
  actor.source === 'staff'
    ? {
        kind: 'human_assertion',
        assertion: {
          assertedBy: actor.staffId,
          assertedAt: '2026-11-28T06:00:00.000Z',
          kind: 'performed_manually',
          statement: 'I performed this scenario action manually.',
          providerRef: null,
          evidenceIds: [],
          attachmentIds: [],
        },
      }
    : {
        kind: 'receipt',
        receipt: {
          adapterId: 'test.simulator',
          adapterMode: 'simulated',
          providerRef: 'scenario-effect',
          receivedAt: '2026-11-28T06:00:00.000Z',
          status: 'completed',
          result: null,
          evidenceId: null,
        },
      };
