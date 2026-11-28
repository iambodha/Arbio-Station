import { beforeEach, describe, expect, it } from 'vitest';
import { ticketSchema } from '@arbio-station/contracts';
import { resetAllStores } from './store';
import { askQuestion, mockTickets, onCaseEvent } from './tickets';
import { mockHistory } from './history';
import { mockNotifications } from './notifications';
import { SEEDS } from './seeds';

const ANNA = 'rsv-3eeb36b503f1';
const annaCase = async () => (await mockTickets.listCases(ANNA)).find(c => c.question?.kind === 'allow_entry')!;

beforeEach(() => resetAllStores());

describe('mock tickets', () => {
  it('all seed tickets pass ticketSchema', () => {
    expect(SEEDS.tickets.length).toBeGreaterThanOrEqual(6);
    for (const t of SEEDS.tickets) expect(() => ticketSchema.parse(t)).not.toThrow();
  });
  it('Anna waits on the guest with five options', async () => {
    const c = await annaCase();
    expect(c.stage).toBe('waiting_on_you');
    expect(c.question!.options.map(o => o.label)).toEqual(['Today 16:00', 'Monday 08:00', "I'll be home", "Don't enter", 'Other time']);
    expect(c.ownerLabel).toBe('Our maintenance team');
  });
  it('answering Today 16:00 is only proposed; double answer adds one event, one history row, one notification', async () => {
    const c = await annaCase();
    const before = c.updates.length;
    const h0 = (await mockHistory.list(ANNA)).length, n0 = (await mockNotifications.list(ANNA)).length;
    const a = { questionId: c.question!.id, optionId: c.question!.options[0]!.id };
    const r1 = await mockTickets.submitGuestAction(c.id, a);
    expect(r1.stage).toBe('in_progress');
    expect(r1.updates.at(-1)!.text).toMatch(/proposed.*by \d\d:\d\d/);
    const r2 = await mockTickets.submitGuestAction(c.id, a);
    expect(r2.updates).toHaveLength(before + 1);
    const h = await mockHistory.list(ANNA), n = await mockNotifications.list(ANNA);
    expect(h).toHaveLength(h0 + 1); expect(n).toHaveLength(n0 + 1);
    expect(h[0]!.type).toBe('decision'); expect(n[0]!.link).toBe(`/issues/${c.id}`);
    expect(r2.question!.answeredOptionId).toBe(a.optionId);
  });
  it('confirm_fixed: no reopens, yes closes', async () => {
    const ask = (id: string) => askQuestion(id, { id: 'q-fix', kind: 'confirm_fixed', prompt: 'Is it fixed?', proposed: false, options: [{ id: 'yes', label: 'Yes, fixed', kind: 'accept' }, { id: 'no', label: 'Still not working', kind: 'decline' }] });
    const mk = () => mockTickets.createCase({ reservationId: ANNA, category: 'appliance', description: 'Kettle', photos: [], urgency: 'can_wait', selfFixTried: [] });
    const a = await mk(); expect(a.stage).toBe('reported'); ask(a.id);
    const no = await mockTickets.submitGuestAction(a.id, { questionId: 'q-fix', optionId: 'no' });
    expect(no.stage).toBe('in_progress'); expect(no.updates.at(-1)!.text).toBe('Reopened by guest');
    const b = await mk(); ask(b.id);
    expect((await mockTickets.submitGuestAction(b.id, { questionId: 'q-fix', optionId: 'yes' })).stage).toBe('resolved');
  });
  it('declining an offer reads naturally and never says "Decline."', async () => {
    const [o] = (await mockTickets.listCases('rsv-4008fed7aa7f'));
    const r = await mockTickets.submitGuestAction(o!.id, { questionId: o!.question!.id, optionId: 'decline' });
    expect(r.updates.at(-1)!.text).toMatch(/^You declined this offer\. .* by \d\d:\d\d/);
  });
  it('new cases promise an update time', async () => {
    const c = await mockTickets.createCase({ reservationId: ANNA, category: 'appliance', description: 'x', photos: [], urgency: 'can_wait', selfFixTried: [] });
    expect(c.updates[0]!.text).toMatch(/by \d\d:\d\d/);
  });
  it('writes history, notification and fires the hook', async () => {
    const seen: string[] = []; onCaseEvent(id => seen.push(id));
    const c = await annaCase();
    await mockTickets.submitGuestAction(c.id, { questionId: c.question!.id, optionId: 'monday-0800' });
    onCaseEvent(null);
    expect(seen).toEqual([c.id]);
    const h = await mockHistory.list(ANNA), n = await mockNotifications.list(ANNA);
    expect(h).toHaveLength(3); expect(h[0]!.type).toBe('decision');
    expect(n).toHaveLength(2); expect(n[0]!.kind).toBe('stage');
  });
});
