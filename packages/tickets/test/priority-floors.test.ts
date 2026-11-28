import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config/index.js';
import type { PriorityAssessment } from '../src/domain/priority.js';
import { checkRepair } from '../src/priority/repair.js';
import { makeWorld, openAnna, run, system } from './fixtures.js';

const DANIEL = 'rsv-198d6c3f0eda';

const lowAssessment = (ticketId: string, previous: PriorityAssessment['previousPriority']) => ({
  ticketId,
  priority: 'low' as const,
  previousPriority: previous,
  reasons: [{ code: 'free_unit_same_building', text: 'A free unit nearby', sources: [] }],
  relocation: null,
  assessedAt: '2026-11-28T09:00:00.000Z',
});

describe('building-aware priority never lowers below the floors (review finding 1)', () => {
  it('a lockout (access) is not a repair that can wait for a move', async () => {
    const world = await makeWorld('2026-11-28T22:47:00.000Z');
    const lockout = await openAnna(world, {
      reservationId: DANIEL,
      conversationId: 'conv-daniel',
      category: 'access',
      title: 'Door does not open',
      suggestedPriority: 'urgent',
    });
    expect(checkRepair(lockout, defaultConfig)).toMatchObject({ repair: false });
    expect(lockout.priority).toBe('urgent');
  });

  it('an assessment of "low" keeps vulnerable guests without heating urgent', async () => {
    const world = await makeWorld();
    const c = await openAnna(world, {
      category: 'heating_hot_water',
      vulnerableGuests: true,
      suggestedPriority: 'urgent',
    });
    const r = await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: c.id,
      actor: system,
      assessment: lowAssessment(c.id, c.priority),
    });
    expect(r.case.priority).toBe('urgent');
  });

  it('an assessment of "low" keeps a safety case urgent and an access case at least high', async () => {
    const world = await makeWorld();
    const safety = await openAnna(world, {
      conversationId: 'conv-safety',
      category: 'safety',
      title: 'Smoke detector beeps',
      suggestedPriority: 'urgent',
    });
    const s = await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: safety.id,
      actor: system,
      assessment: lowAssessment(safety.id, safety.priority),
    });
    expect(s.case.priority).toBe('urgent');
    const access = await openAnna(world, {
      reservationId: DANIEL,
      conversationId: 'conv-access',
      category: 'access',
      title: 'Keypad blinks',
      suggestedPriority: 'high',
    });
    const a = await run(world, {
      type: 'ApplyPriorityAssessment',
      caseId: access.id,
      actor: system,
      assessment: lowAssessment(access.id, access.priority),
    });
    expect(a.case.priority).toBe('high');
  });
});
