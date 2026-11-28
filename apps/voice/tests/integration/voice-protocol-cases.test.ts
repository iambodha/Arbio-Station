import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { caseScenarioFileSchema } from '@arbio-station/voice-protocol';

const file = resolve(import.meta.dirname, '../../fixtures/cases/case-scenarios.json');

describe('case scenario dataset', () => {
  const data = caseScenarioFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

  it('parses against the shared contract', () => {
    expect(data.scenarios.length).toBeGreaterThanOrEqual(10);
  });

  it('only references playbooks that exist', () => {
    const ids = new Set(data.playbooks.map((p) => p.id));
    for (const s of data.scenarios) {
      const pb = s.expectedCase.playbook;
      if (pb) expect(ids.has(pb.playbookId), `${s.id} → ${pb.playbookId}`).toBe(true);
    }
  });

  it('links every escalated case to its expected ticket', () => {
    for (const s of data.scenarios) {
      if (s.expectedCase.status !== 'escalated') continue;
      expect(s.expectedTicket, s.id).toBeDefined();
      expect(s.expectedCase.ticketIds).toContain(s.expectedTicket!.id);
      expect(s.expectedTicket!.caseIds).toContain(s.expectedCase.id);
    }
  });

  it('keeps money and guest calls out of automatic execution', () => {
    for (const s of data.scenarios) {
      for (const a of s.expectedCase.proposedActions) {
        if (a.type === 'refund-review' || a.type === 'approve-late-checkout' || a.type === 'reset-access-code') {
          expect(a.risk, `${s.id}/${a.id}`).not.toBe('safe-auto');
        }
      }
    }
  });
});
