// TODO(connect): Myron
import { ticketSchema } from '@arbio-station/voice-contracts';
import type { CaseCategory, Team, Ticket } from '@arbio-station/voice-contracts';
import { now } from '../../domain/clock';
import { findReservation } from '../../domain/data';
import { resolveUnit } from '../../domain/resolveUnit';
import { mapTicketToGuestStage } from '../../domain/stage';
import type { GuestAction, GuestCaseView, GuestQuestion, GuestWindow, NewCaseInput, TicketServiceClient, UploadRef } from '../types';
import { latency, createStore } from './store';
import { SEEDS } from './seeds';
import { updateBy } from './deadline';
import { addHistory } from './history';
import { addNotification } from './notifications';

type State = { tickets: Ticket[]; questions: Record<string, GuestQuestion>; meta: Record<string, { category: CaseCategory; photos: UploadRef[] }> };
const store = createStore<State>('arbio.tickets', () => {
  const s = structuredClone({ tickets: SEEDS.tickets, questions: SEEDS.questions, meta: SEEDS.meta as State['meta'] });
  s.tickets.forEach(t => ticketSchema.parse(t)); // seeds must satisfy the shared contract
  return s;
});
export const resetTickets = () => store.reset();

/** Optional hook: Task 9 wires the Markdown writer here. Called after every write. */
let caseEventHook: ((caseId: string) => void) | null = null;
export const onCaseEvent = (fn: ((caseId: string) => void) | null) => { caseEventHook = fn; };

const OWNER: Record<Team, string> = {
  maintenance: 'Our maintenance team', cleaning: 'Our cleaning partner', 'guest-support': 'Arbio guest team',
  'local-ops': 'Our local team', vendor: 'A technician we work with', 'owner-relations': 'Arbio guest team', finance: 'Arbio guest team',
  'building-management': 'Our building team', 'central-ops': 'Arbio guest team', finops: 'Arbio guest team',
  'guest-experience': 'Arbio guest team', 'property-management': 'Our local team',
};

function view(s: State, t: Ticket): GuestCaseView {
  const visible = t.timeline.filter(e => e.guestVisible);
  return {
    id: t.id, reservationId: t.reservationId ?? '', title: t.title, category: s.meta[t.id]?.category ?? 'other',
    stage: mapTicketToGuestStage(t), ownerLabel: OWNER[t.team],
    nextMoment: t.dueBy && t.status !== 'closed' && t.status !== 'resolved' ? { text: t.guestStatus, at: t.dueBy } : null,
    createdAt: t.timeline[0]!.at, updatedAt: t.timeline.at(-1)!.at,
    updates: visible.map(e => ({ at: e.at, text: e.text.replace(/^\[on_the_way\]\s*/, '') })), photos: s.meta[t.id]?.photos ?? [],
    question: s.questions[t.id] ?? null, urgent: t.urgency.level === 'P0' || t.urgency.level === 'P1',
  };
}
const find = (s: State, id: string) => {
  const t = s.tickets.find(x => x.id === id);
  if (!t) throw new Error(`case not found: ${id}`);
  return t;
};
const event = (text: string, kind: Ticket['timeline'][number]['kind'] = 'guest-update'): Ticket['timeline'][number] =>
  ({ at: now().toISOString(), actor: 'guest', kind, text, guestVisible: true });

/** Commit a changed ticket; every write records history, a notification and fires the hook. */
function commit(s: State, t: Ticket, note: { title: string; body: string; type: 'issue' | 'decision' }): GuestCaseView {
  store.set({ ...s, tickets: s.tickets.map(x => (x.id === t.id ? t : x)) });
  const rid = t.reservationId ?? '';
  addHistory(rid, { type: note.type, title: note.title, detail: note.body, link: `/issues/${t.id}` });
  addNotification(rid, { kind: 'stage', title: note.title, body: note.body, link: `/issues/${t.id}` });
  caseEventHook?.(t.id);
  return view(store.get(), t);
}

const SLOTS: Record<string, string> = { 'today-1600': 'today 16:00', 'monday-0800': 'Monday 08:00' };
const zoneOf = (unitId: string) => { try { return resolveUnit(unitId).timeZone; } catch { return 'Europe/Berlin'; } };
const dayLabel = (day: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

/** Wall-clock day + HH:mm in `tz` → the instant. */
function zoned(day: string, hhmm: string, tz: string): Date {
  const guess = Date.parse(`${day}T${hhmm}:00Z`);
  const wall = Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium' }).format(guess).replace(' ', 'T')}Z`);
  return new Date(guess - (wall - guess));
}

/** When an entry answer starts, if it names a time (a slot or a proposed window). */
function entryStart(optionId: string, win: GuestWindow | undefined, tz: string): { day: string; from: string } | null {
  if (win) return { day: win.day, from: win.from };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now());
  if (optionId === 'today-1600') return { day: today, from: '16:00' };
  if (optionId !== 'monday-0800') return null;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
  return { day: d.toISOString().slice(0, 10), from: '08:00' };
}

function applyAnswer(t: Ticket, q: GuestQuestion, optionId: string, note?: string, win?: GuestWindow): Ticket {
  const opt = q.options.find(o => o.id === optionId);
  const label = opt?.label ?? optionId;
  const by = updateBy(t.unitId);
  const n = note ? ` Your note: ${note}` : '';
  const upd = (patch: Partial<Ticket>, text: string, kind: Ticket['timeline'][number]['kind'] = 'guest-update'): Ticket =>
    ({ ...t, ...patch, timeline: [...t.timeline, event(text + n, kind)] });
  switch (q.kind) {
    case 'allow_entry': {
      // proposed only: a slot is not "scheduled" until staff confirm it
      const text = SLOTS[optionId] ? `You chose ${SLOTS[optionId]} (proposed). We confirm the time by ${by}.`
        : opt?.kind === 'other' ? (win ? `You suggested ${dayLabel(win.day)}, ${win.from}–${win.to} (proposed). We confirm by ${by}.` : `You suggested another time (proposed). We confirm by ${by}.`)
        : optionId === 'home' ? `You will be home. We confirm the visit time by ${by}.`
        : `Understood, nobody will enter without you. We'll ask again by ${by}.`;
      return upd({ status: 'waiting', waitingOn: 'vendor', guestStatus: text }, text);
    }
    case 'confirm_fixed':
      // only an explicit "yes" closes; anything else fails toward reopen
      return opt?.kind === 'accept'
        ? upd({ status: 'closed', waitingOn: undefined, guestStatus: 'Fixed. Thank you for confirming.' }, 'Confirmed fixed by guest.', 'status')
        : upd({ status: 'in-progress', waitingOn: undefined, guestStatus: `We reopened this. We'll update you by ${by}.` }, 'Reopened by guest', 'status');
    default:
      return opt?.kind === 'decline'
        ? upd({ status: 'in-progress', waitingOn: undefined, guestStatus: `You declined this offer. We'll suggest another option by ${by}.` }, `You declined this offer. We'll suggest another option by ${by}.`)
        : upd({ status: 'waiting', waitingOn: 'approval', guestStatus: `Thanks, you chose: ${label}. We confirm by ${by}.` }, `You chose: ${label}. We confirm by ${by}.`);
  }
}

/** Simulated staff: confirms a proposed entry time a few seconds after the guest answers, so the demo shows a live stage change. */
export const CONFIRM_AFTER_MS = 10_000;
// ponytail: an in-page timer; a reload inside the 10 s loses the confirmation. The real ticket service confirms server-side.
function scheduleConfirm(caseId: string, questionId: string, optionId: string, start: { day: string; from: string }) {
  setTimeout(() => {
    const s = store.get();
    const q = s.questions[caseId], t = s.tickets.find(x => x.id === caseId);
    if (!t || q?.id !== questionId || q.answeredOptionId !== optionId) return; // demo was reset or answered differently
    const text = `Technician confirmed for ${dayLabel(start.day)} ${start.from}.`;
    commit(s, {
      ...t, status: 'waiting', waitingOn: 'vendor', dueBy: zoned(start.day, start.from, zoneOf(t.unitId)).toISOString(), guestStatus: 'Technician confirmed, arriving',
      timeline: [...t.timeline, { at: now().toISOString(), actor: 'arbio-station', kind: 'guest-update', text, guestVisible: true }],
    }, { type: 'issue', title: t.title, body: text });
  }, CONFIRM_AFTER_MS);
}

/** Staff/system side: put a question to the guest (not part of the guest-facing client interface). */
export function askQuestion(caseId: string, q: GuestQuestion): void {
  const s = store.get();
  store.set({ ...s, questions: { ...s.questions, [caseId]: q } });
  caseEventHook?.(caseId);
}

const TEAM: Partial<Record<CaseCategory, Team>> = { cleanliness: 'cleaning', supplies: 'cleaning', 'noise-neighbours': 'guest-support', information: 'guest-support', booking: 'guest-support', billing: 'guest-support', access: 'local-ops' };
const LEVEL = { emergency: 'P0', urgent: 'P1', today: 'P2', can_wait: 'P3' } as const;

export const mockTickets: TicketServiceClient = {
  async listCases(reservationId) {
    await latency();
    const s = store.get();
    return s.tickets.filter(t => t.reservationId === reservationId).map(t => view(s, t));
  },
  async getCase(caseId) {
    await latency();
    const s = store.get();
    const t = s.tickets.find(x => x.id === caseId);
    return t ? view(s, t) : null;
  },
  async submitGuestAction(caseId, action: GuestAction) {
    await latency();
    const s = store.get();
    const t = find(s, caseId);
    const q = s.questions[caseId];
    if (!q || q.id !== action.questionId) throw new Error('unknown question');
    if (q.answeredOptionId) return view(s, t); // idempotent: second tap is a no-op
    if (!q.options.some(o => o.id === action.optionId)) throw new Error('unknown option');
    const isOther = q.options.find(o => o.id === action.optionId)?.kind === 'other';
    const win = isOther ? action.window : undefined;
    const next = applyAnswer(t, q, action.optionId, action.note, win);
    const answered: GuestQuestion = { ...q, answeredOptionId: action.optionId, answeredAt: now().toISOString(), ...(win && { answeredWindow: win }) };
    store.set({ ...s, questions: { ...s.questions, [caseId]: answered } });
    const start = q.kind === 'allow_entry' ? entryStart(action.optionId, win, zoneOf(t.unitId)) : null;
    if (start) scheduleConfirm(caseId, q.id, action.optionId, start);
    return commit(store.get(), next, { type: 'decision', title: q.prompt, body: next.timeline.at(-1)!.text });
  },
  async createCase(input: NewCaseInput) {
    await latency();
    const s = store.get();
    const at = now().toISOString();
    const id = `tkt-new-${s.tickets.length + 1}-${now().getTime()}`;
    const level = LEVEL[input.urgency];
    const unitId = findReservation(input.reservationId)?.unitResourceId;
    if (!unitId) throw new Error(`reservation not found: ${input.reservationId}`);
    const t = ticketSchema.parse({
      id, title: input.description.trim().slice(0, 80) || 'New report', caseIds: [`case-${id}`], unitId, reservationId: input.reservationId,
      city: resolveUnit(unitId).city.city || 'Berlin', scope: 'unit', team: TEAM[input.category] ?? 'maintenance', status: 'new',
      urgency: { level, baseLevel: level, modifiers: [], reason: 'Reported by guest' },
      guestStatus: `We received your report. We'll update you by ${updateBy(unitId)}.`, proposedActions: [], linkedTicketIds: [],
      timeline: [{ at, actor: 'guest', kind: 'created', text: `We received your report. We'll update you by ${updateBy(unitId)}.`, guestVisible: true }],
    });
    store.set({ ...s, tickets: [...s.tickets, t], meta: { ...s.meta, [id]: { category: input.category, photos: input.photos } } });
    addHistory(input.reservationId, { type: 'issue', title: t.title, link: `/issues/${id}` });
    addNotification(input.reservationId, { kind: 'stage', title: 'We received your report', body: t.title, link: `/issues/${id}` });
    caseEventHook?.(id);
    return view(store.get(), t);
  },
  async reopenCase(caseId, note) {
    await latency();
    const s = store.get();
    const t = find(s, caseId);
    return commit(s, { ...t, status: 'in-progress', waitingOn: undefined, guestStatus: `We reopened this. We'll update you by ${updateBy(t.unitId)}.`,
      timeline: [...t.timeline, event(`Reopened by guest${note ? `: ${note}` : ''}. We'll update you by ${updateBy(t.unitId)}.`, 'status')] }, { type: 'issue', title: `Reopened: ${t.title}`, body: note });
  },
};
