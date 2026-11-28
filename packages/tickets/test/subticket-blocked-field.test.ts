import { describe, expect, it } from 'vitest';
import { lena, makeWorld, openAnna, run } from './fixtures.js';

describe('BlockSubticket records the blocker as a field (NEEDS-lane-A §1)', () => {
  it('SubticketStatusChanged carries blockedBy and a plain reason', async () => {
    const world = await makeWorld();
    const c = await openAnna(world);
    const a = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'organise_technician',
        owningTeam: 'guest_comm_de_at',
        description: 'Technician',
      },
    });
    const b = await run(world, {
      type: 'OpenSubticket',
      caseId: c.id,
      actor: lena,
      subticket: {
        kind: 'contact_guest',
        owningTeam: 'guest_comm_de_at',
        description: 'Tell the guest the time',
      },
    });
    const blocker = a.case.subtickets[0]?.id ?? '';
    const blocked = b.case.subtickets[1]?.id ?? '';
    const r = await run(world, {
      type: 'BlockSubticket',
      caseId: c.id,
      actor: lena,
      subticketId: blocked,
      blockedBy: { kind: 'subticket', ref: blocker },
      reason: 'Needs the technician time first',
    });
    const event = r.events.find((e) => e.type === 'SubticketStatusChanged');
    expect(event?.type === 'SubticketStatusChanged' && event.payload).toMatchObject({
      to: 'blocked',
      reason: 'Needs the technician time first',
      blockedBy: { kind: 'subticket', ref: blocker },
    });
    expect(r.case.subtickets[1]?.blockedBy).toEqual({ kind: 'subticket', ref: blocker });
  });
});
