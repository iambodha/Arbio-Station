import { beforeEach, describe, expect, it } from 'vitest';
import { ticketSchema } from '@arbio-station/contracts';
import { askQuestion, mockTickets, onCaseEvent, resetTickets } from './tickets';
import { mockHistory } from './history';
import { mockNotifications } from './notifications';
import { SEEDS } from './seeds';

const ANNA = 'rsv-3eeb36b503f1';
const annaCase = async () => (await mockTickets.listCases(ANNA)).find(c => c.question?.kind === 'allow_entry')!;

beforeEach(() => resetTickets());

describe('mock tickets', () => {
  it('all seed tickets pass ticketSchema', () => {
    expect(SEEDS.tickets.length).toBeGreaterThanOrEqual(6);
    for (const t of SEEDS.tickets) expect(() => ticketSchema.parse(t)).not.toThrow();
  });
  it('Anna waits on the guest with four options', async () => {
    const c = await annaCase();
    expect(c.stage).toBe('waiting_on_you');
    expect(c.question!.options.map(o => o.label)).toEqual(['Today 16:00', 'Monday 08:00', "I'll be home", "Don't enter"]);
    expect(c.ownerLabel).toBe('Our maintenance team');
  });
  it('answering Today 16:00 schedules; double answer adds one event only', async () => {
    const c = await annaCase();
    const before = c.updates.length;
    const a = { questionId: c.question!.id, optionId: c.question!.options[0]!.id };
    const r1 = await mockTickets.submitGuestAction(c.id, a);
    expect(r1.stage).toBe('scheduled');
    const r2 = await mockTickets.submitGuestAction(c.id, a);
    expect(r2.updates).toHaveLength(before + 1);
    expect(r2.question!.answeredOptionId).toBe(a.optionId);
  });
  it('confirm_fixed: no reopens, yes closes', async () => {
    const ask = (id: string) => askQuestion(id, { id: 'q-fix', kind: 'confirm_fixed', prompt: 'Is it fixed?', proposed: false, options: [{ id: 'yes', label: 'Yes, fixed' }, { id: 'no', label: 'Still not working' }] });
    const mk = () => mockTickets.createCase({ reservationId: ANNA, category: 'appliance', description: 'Kettle', photos: [], urgency: 'can_wait', selfFixTried: [] });
    const a = await mk(); expect(a.stage).toBe('reported'); ask(a.id);
    const no = await mockTickets.submitGuestAction(a.id, { questionId: 'q-fix', optionId: 'no' });
    expect(no.stage).toBe('in_progress'); expect(no.updates.at(-1)!.text).toBe('Reopened by guest');
    const b = await mk(); ask(b.id);
    expect((await mockTickets.submitGuestAction(b.id, { questionId: 'q-fix', optionId: 'yes' })).stage).toBe('resolved');
  });
  it('writes history, notification and fires the hook', async () => {
    const seen: string[] = []; onCaseEvent(id => seen.push(id));
    const c = await annaCase();
    await mockTickets.submitGuestAction(c.id, { questionId: c.question!.id, optionId: 'monday-0800' });
    onCaseEvent(null);
    expect(seen).toEqual([c.id]);
    expect((await mockHistory.list(ANNA))[0]!.type).toBe('decision');
    expect((await mockNotifications.list(ANNA)).length).toBeGreaterThan(1);
  });
});
