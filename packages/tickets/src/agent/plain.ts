import type { CoreConfig } from '../config/index.js';
import type { ArbioDataSource } from '../data/source.js';
import type {
  BasedOn,
  OptionLabel,
  Proposal,
  ProposalStep,
  SuggestedBy,
} from '../domain/agent.js';
import type { Action, Case } from '../domain/case.js';
import type { ActorRef } from '../domain/common.js';
import type { ActionType, Category, Priority, TeamId, WorkKind } from '../domain/enums.js';
import { PRIORITY_RANK } from '../domain/enums.js';
import type { Reason, SourceRef } from '../domain/priority.js';
import { REPAIR_CATEGORIES } from '../priority/repair.js';
import { formatLocal, formatLocalDate, plural } from '../priority/text.js';

export { SEVERITY_SENTENCE, severitySentence } from '../priority/text.js';
import { type TimeZone, toLocal } from '../shared/time.js';
import type { GuestMessageTemplate } from './proposal-kit.js';

/**
 * Plain-language text for decision cards (docs/product/AGENTIC_UX.md): one headline, one why,
 * readable "based on" labels and one sentence per option. Deterministic templates, English.
 * Never file names, ids, config keys or rule references. Guest FIRST names are fine here:
 * cards are staff-only (free text from outside is still redacted by the caller).
 */

export const TEAM_LABEL: Readonly<Record<TeamId, string>> = {
  guest_comm_de_at: 'Guest Communication',
  property_management_de: 'Property Management Berlin',
  property_management_at: 'Property Management Vienna',
  guest_experience: 'Guest Experience',
  central_ops: 'Central Ops',
  finops: 'FinOps',
};

/** "the heating", as in "repair the heating". */
export const PROBLEM_NOUN: Readonly<Record<Category, string>> = {
  heating_hot_water: 'the heating',
  water: 'the water',
  power: 'the power',
  access: 'the door access',
  cleaning: 'the cleaning',
  equipment: 'the broken equipment',
  internet: 'the wifi',
  safety: 'the safety problem',
  pests: 'the pests',
  mould_damp: 'the damp',
  noise: 'the noise',
  double_booking: 'the double booking',
  stay_change: 'the booking change',
  compensation: 'the compensation',
  relocation: 'the move',
  parking: 'the parking',
  item_request: 'the item request',
  other: 'the problem',
};

export interface PlainContext {
  readonly ticket: Case;
  readonly data: ArbioDataSource;
  readonly now: Date;
  readonly config: CoreConfig;
}

const cap = (s: string) => (s.length === 0 ? s : s[0]?.toUpperCase() + s.slice(1));
const lowerFirst = (s: string) =>
  s.length > 1 && /[A-Z][a-z]/.test(s.slice(0, 2)) ? s[0]?.toLowerCase() + s.slice(1) : s;

export const clipText = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/**
 * Strips rule references a person does not need: "(HOW_WE_WORK §10.4–10.5)", "§7.3",
 * "HOW_WE_WORK", config keys in parentheses. Keeps the sentence.
 */
export const cleanText = (text: string): string =>
  text
    .replace(/\s*\([^()]*(?:HOW_WE_WORK|§|\.json|config)[^()]*\)/g, '')
    .replace(/\bHOW_WE_WORK(?:\.md)?\s*/g, '')
    .replace(/§\s?[\d.]+(?:[–-][\d.]+)?/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

const firstNameOf = (data: ArbioDataSource, reservationId: string | null | undefined) => {
  if (!reservationId) return null;
  const name = data.reservation(reservationId)?.guest.firstName?.trim();
  return name && name.length > 0 ? name : null;
};

/** The guest a set of steps is about: first reservation named in a step, else the reporter. */
const guestOfSteps = (steps: readonly ProposalStep[], ticket: Case): string | null => {
  for (const s of steps) {
    if (s.kind === 'guest_message') return s.reservationId;
    if (s.kind === 'propose_action' && typeof s.params.reservationId === 'string') {
      return s.params.reservationId;
    }
  }
  return (
    ticket.affectedReservations.find((r) => r.relation === 'reporter' || r.relation === 'in_stay')
      ?.reservationId ??
    ticket.affectedReservations[0]?.reservationId ??
    null
  );
};

const unitNameOf = (data: ArbioDataSource, unitId: unknown): string | null =>
  typeof unitId === 'string' ? (data.unit(unitId)?.profile.name ?? null) : null;

const ticketUnit = (c: PlainContext) => unitNameOf(c.data, c.ticket.refs.unitIds[0]) ?? 'the flat';

const tzOf = (c: PlainContext, unitId?: unknown): TimeZone =>
  c.data.resolveUnit(typeof unitId === 'string' ? unitId : (c.ticket.refs.unitIds[0] ?? ''))
    ?.timeZone ?? 'Europe/Berlin';

/** "tonight", "today", "tomorrow" or "from Tue 1 Dec". */
const whenText = (at: unknown, c: PlainContext, unitId?: unknown): string => {
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return 'now';
  const tz = tzOf(c, unitId);
  const when = new Date(at);
  const today = toLocal(c.now, tz).date;
  const day = toLocal(when, tz).date;
  const tomorrow = toLocal(new Date(c.now.getTime() + 86_400_000), tz).date;
  if (day <= today) return Number(toLocal(c.now, tz).time.slice(0, 2)) >= 16 ? 'tonight' : 'today';
  if (day === tomorrow) return 'tomorrow';
  return `from ${formatLocal(when, tz, false)}`;
};

const isRepairCategory = (c: PlainContext) => REPAIR_CATEGORIES.includes(c.ticket.category);

const URGENCY_WORD: Readonly<Record<Priority, string>> = {
  urgent: 'now',
  high: 'today',
  medium: 'this week',
  low: 'after the stay',
};

// -------------------------------------------------------------------------------------------
// Steps → sentences
// -------------------------------------------------------------------------------------------

const GUEST_MESSAGE_SENTENCE: Readonly<Record<GuestMessageTemplate, (g: string) => string>> = {
  received: (g) => `Tell ${g} we have the message and are on it`,
  working: (g) => `Tell ${g} we are working on it`,
  bookingChange: (g) => `Tell ${g} about the booking change`,
  moveOffer: (g) => `Offer ${g} the move`,
  needAnswer: (g) => `Ask ${g} a short question`,
  fixedConfirm: (g) => `Ask ${g} to confirm it works again`,
  resolved: (g) => `Tell ${g} it is sorted`,
  readyAt: (g) => `Tell ${g} when the flat is ready`,
};

const WORK_SENTENCE: Readonly<
  Record<WorkKind, (x: { guest: string; unit: string; team: string; problem: string }) => string>
> = {
  contact_guest: ({ guest, team }) => `Ask ${team} to contact ${guest}`,
  organise_technician: ({ problem }) => `Send a technician for ${problem}`,
  repair: ({ problem }) => `Repair ${problem}`,
  contact_building_management: () => 'Call the building management',
  call_building_management_again: () => 'Call the building management again',
  pm_lead_decision: () => 'Ask the Property Management lead to decide',
  replace_lock_battery: ({ unit }) => `Replace the lock battery at ${unit}`,
  fix_calendar: ({ unit }) => `Fix the calendar of ${unit}`,
  find_replacement_unit: ({ guest }) => `Find another flat for ${guest}`,
  decide_compensation: ({ guest }) => `Decide on compensation for ${guest}`,
  move_cleaning: ({ unit }) => `Move the cleaning of ${unit}`,
  resolve_cleaning_conflict: ({ unit }) => `Sort out the cleaning clash at ${unit}`,
  reassign_cleaner: ({ unit }) => `Give the cleaning of ${unit} to another cleaner`,
  replace_equipment: ({ unit }) => `Replace the broken equipment in ${unit}`,
  inform_owner: ({ unit }) => `Tell the owner of ${unit}`,
  check_on_site: ({ unit }) => `Check ${unit} on site`,
  update_guest_info: ({ unit }) => `Update the guest information for ${unit}`,
  other: ({ team }) => `Give ${team} a task`,
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** One action as an imperative sentence (no full stop), e.g. "Offer Anna 120 EUR as an apology". */
export const actionSentence = (
  type: ActionType,
  amountEur: number | null,
  params: Readonly<Record<string, unknown>>,
  c: PlainContext,
  guestName?: string,
): string => {
  const guest =
    guestName ?? firstNameOf(c.data, str(params.reservationId)) ?? 'the guest';
  const unit = unitNameOf(c.data, params.unitId) ?? ticketUnit(c);
  const money = amountEur !== null ? `${amountEur} EUR` : null;
  switch (type) {
    case 'send_guest_message':
      return `Send ${guest} a message`;
    case 'share_self_help_tip':
      return `Send ${guest} a self-help tip`;
    case 'create_job': {
      // Guest requests name the job ("Bring a baby cot to Lindenhof Loft 31").
      if (params.jobType === 'deliver_item' && str(params.name)) return String(params.name);
      if (params.jobType === 'extra_cleaning') return `Plan an extra cleaning of ${unit}`;
      return `Create a job for ${unit}`;
    }
    case 'resend_access_code':
      return `Re-send ${guest} the access code`;
    case 'send_backup_key_code':
      return `Send ${guest} the backup key box code`;
    case 'remote_unlock':
      return `Open the door for ${guest} remotely`;
    case 'dispatch_field_ops':
      return `Send field ops to ${unit}`;
    case 'book_technician': {
      const visit = str(params.visitAt);
      return `Book the technician${money ? ` for ${money}` : ''}${
        visit && !Number.isNaN(Date.parse(visit))
          ? ` (${formatLocal(new Date(visit), tzOf(c))})`
          : ''
      }`;
    }
    case 'replace_equipment':
      return `Replace the broken equipment in ${unit}`;
    case 'change_to_flat':
      return `Make the change to ${unit}`;
    case 'approve_late_checkout': {
      const t = str(params.newCheckOutTime);
      return `Let ${guest} check out late${t ? ` at ${t}` : ''}`;
    }
    case 'approve_early_checkin': {
      const t = str(params.newCheckInTime);
      return `Let ${guest} check in early${t ? ` at ${t}` : ''}`;
    }
    case 'extend_stay': {
      const d = str(params.newDepartureDate);
      return `Extend ${guest}'s stay${d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? ` to ${formatLocalDate(d)}` : ''}`;
    }
    case 'offer_compensation':
      return `Offer ${guest} ${money ?? 'compensation'} as an apology`;
    case 'refund':
      return `Refund ${guest}${money ? ` ${money}` : ''}`;
    case 'relocate_guest': {
      const to = unitNameOf(c.data, params.toUnitId) ?? 'another flat';
      return `Move ${guest} to ${to} ${whenText(params.from, c, params.toUnitId)}`;
    }
    case 'book_hotel': {
      const nights = num(params.nights);
      return `Book a hotel for ${guest}${nights ? ` for ${plural(nights, 'night')}` : ''}`;
    }
    case 'block_calendar':
      return `Block ${unit} in the calendar`;
    case 'cancel_reservation':
      return `Cancel ${guest}'s booking`;
    case 'contact_owner':
      return `Ask the owner of ${unit} for approval`;
    case 'release_backup_code':
      return `Give ${guest} the backup access code`;
  }
};

const prioritySentence = (to: Priority, c: PlainContext): string => {
  const from = c.ticket.priority;
  if (PRIORITY_RANK[to] > PRIORITY_RANK[from]) return `Raise the priority to ${to}`;
  if (PRIORITY_RANK[to] < PRIORITY_RANK[from]) return `Lower the priority to ${to}`;
  return `Keep the priority at ${to}`;
};

/** One step as an imperative sentence (no full stop). */
export const stepSentence = (step: ProposalStep, c: PlainContext, guestName?: string): string => {
  const guest =
    guestName ?? firstNameOf(c.data, guestOfSteps([step], c.ticket)) ?? 'the guest';
  switch (step.kind) {
    case 'open_ticket':
      return `Open a ticket for ${TEAM_LABEL[step.proposal.owningTeam]}: ${lowerFirst(
        cleanText(step.proposal.title),
      )}`;
    case 'open_subticket': {
      const s = step.subticket;
      const sentence = WORK_SENTENCE[s.kind]({
        guest,
        unit: ticketUnit(c),
        team: TEAM_LABEL[s.owningTeam],
        problem: PROBLEM_NOUN[c.ticket.category],
      });
      if (s.kind === 'organise_technician' || s.kind === 'repair') {
        return `${sentence} ${URGENCY_WORD[s.priority ?? 'high']}`;
      }
      return sentence;
    }
    case 'set_owner':
      return `Hand the ticket to ${TEAM_LABEL[step.team]}`;
    case 'set_priority':
      return prioritySentence(step.assessment.priority, c);
    case 'propose_action':
      return actionSentence(step.actionType, step.amountEur, step.params, c, guestName);
    case 'guest_message': {
      const say = GUEST_MESSAGE_SENTENCE[step.templateKey as GuestMessageTemplate];
      return say ? say(guest) : `Send ${guest} a message`;
    }
  }
};

// -------------------------------------------------------------------------------------------
// Reasons → one short clause and one "why" sentence
// -------------------------------------------------------------------------------------------

interface WhyContext {
  readonly guest: string;
  /** The free flat a move would use (from the steps), if any. */
  readonly freeUnit: string | null;
  readonly priority: Priority;
}

const has = (reasons: readonly Reason[], test: (code: string) => boolean) =>
  reasons.some((r) => test(r.code));
const isFree = (code: string) => code.startsWith('free_unit');
const isArrival = (code: string) => code.startsWith('arrival_within');

/** The clause after the colon in a headline: "nobody is in the flat for the next 24 h". */
const shortWhy = (reasons: readonly Reason[], c: PlainContext, w: WhyContext): string | null => {
  const first = reasons[0]?.code;
  if (!first) return null;
  const hours = c.config.priority.arrivalSoonHours;
  if (first === 'safety_floor') return 'it is a safety problem';
  if (first === 'flat_empty') return `nobody is in the flat for the next ${hours} h`;
  if (isFree(first)) return `${w.freeUnit ?? 'another flat'} is free for a move`;
  if (isArrival(first)) {
    return has(reasons, isFree)
      ? 'the next guest arrives in this flat soon'
      : `a guest arrives within ${hours} h`;
  }
  if (first === 'no_free_unit') {
    return has(reasons, (x) => x === 'guest_in_flat')
      ? `${w.guest} is in the flat and no other flat is free`
      : 'a guest arrives soon and no other flat is free';
  }
  if (first === 'guest_in_flat') return `${w.guest} is in the flat`;
  return null;
};

/** One "why" sentence from the reasons. */
const whySentence = (reasons: readonly Reason[], c: PlainContext, w: WhyContext): string | null => {
  const first = reasons[0];
  if (!first) return null;
  const hours = c.config.priority.arrivalSoonHours;
  const code = first.code;
  const possessive = w.guest === 'the guest' ? "the guest's" : `${w.guest}'s`;
  if (code === 'safety_floor') {
    return `It is a safety problem, so it is never lower than ${w.priority}.`;
  }
  if (code === 'flat_empty') {
    return `Nobody is in the flat and nobody arrives in the next ${hours} h, so the repair can wait until it suits the technician.`;
  }
  if (isFree(code)) {
    return `${w.freeUnit ?? 'Another flat'} is free for ${possessive} stay, so the repair can wait until after the stay.`;
  }
  if (isArrival(code)) {
    return has(reasons, isFree)
      ? `The next guest arrives in this flat soon, so the repair stays ${w.priority} even if ${w.guest} moves.`
      : `A guest arrives within ${hours} h, so the flat has to work by then.`;
  }
  if (code === 'no_free_unit') {
    return has(reasons, (x) => x === 'guest_in_flat')
      ? `${cap(w.guest)} is in the flat and no other flat nearby is free for the stay, so the repair cannot wait.`
      : 'A guest arrives soon and no other flat nearby is free, so the repair has to be done before check-in.';
  }
  if (code === 'guest_in_flat') return `${cap(w.guest)} is in the flat now.`;
  const text = cleanText(first.text);
  return text.length > 0 ? cap(text) : null;
};

// -------------------------------------------------------------------------------------------
// Sources → readable "based on" labels
// -------------------------------------------------------------------------------------------

const PLAYBOOK_TOPIC: Readonly<Record<string, string>> = {
  '1': 'late check-out',
  '2': 'early check-in',
  '3': 'longer stays',
  '4': 'parking',
  '5': 'items for guests',
  '6': 'guests who cannot get in',
  '7': 'repairs',
  '8': 'wifi problems',
  '9': 'flats that are not clean',
  '10': 'moving a guest',
  '11': 'building emergencies',
};

const playbookLabel = (section: string): string => {
  if (section.startsWith('§7.2')) return 'Arbio playbook: repairs can wait until the guest leaves';
  const chapter = /§\s?(\d+)/.exec(section)?.[1];
  const topic = chapter ? PLAYBOOK_TOPIC[chapter] : undefined;
  return topic ? `Arbio playbook: ${topic}` : 'Arbio playbook';
};

const ruleLabel = (key: string, c: PlainContext): string => {
  if (key.startsWith('priority.severityByCategory')) return 'Arbio rule: how serious each problem is';
  if (key === 'priority.arrivalSoonHours') {
    return `Arbio rule: an arrival within ${c.config.priority.arrivalSoonHours} h counts as soon`;
  }
  if (key === 'priority.relocationStartWithinHours') {
    return 'Arbio rule: a move only to a flat that is free soon';
  }
  if (key.startsWith('priorityFloors')) return 'Arbio rule: safety problems are never low';
  if (key === 'sla' || key.startsWith('sla.')) return 'Arbio rule: answer times';
  if (key.startsWith('actions.')) return 'Arbio rule: who approves this';
  return 'Arbio rule';
};

const OCCUPANCY_CODES = ['flat_empty', 'guest_in_flat', 'no_free_unit', 'guest_leaves_today'];

const KIND_ORDER: readonly BasedOn['kind'][] = [
  'unit',
  'reservation',
  'conversation',
  'occupancy',
  'job',
  'rule',
  'knowledge',
  'other',
];

const sourceLabel = (s: SourceRef, c: PlainContext): BasedOn | null => {
  switch (s.file) {
    case 'units.json': {
      const name = unitNameOf(c.data, s.id) ?? s.note;
      return name ? { kind: 'unit', label: `Unit: ${name}` } : null;
    }
    case 'properties.json':
      return { kind: 'unit', label: 'Building details' };
    case 'reservations.json': {
      // Other guests' bookings only matter as occupancy (which flats are free).
      if (!c.ticket.refs.reservationIds.includes(s.id)) {
        return { kind: 'occupancy', label: 'Building occupancy' };
      }
      const name = firstNameOf(c.data, s.id);
      return { kind: 'reservation', label: name ? `Booking: ${name}` : 'Booking' };
    }
    case 'conversations.json':
      return { kind: 'conversation', label: 'Call with the guest' };
    case 'knowledge.json':
      return { kind: 'knowledge', label: 'Arbio knowledge base' };
    case 'people.json':
      return { kind: 'other', label: 'Team directory' };
    case 'cleaning_and_repairs.json':
      return { kind: 'job', label: 'Cleaning plan' };
    case 'smart_locks.json':
      return { kind: 'other', label: 'Smart lock' };
    case 'emails.json':
      return { kind: 'other', label: 'Email' };
    case 'situations.json':
      return { kind: 'other', label: 'Known situation' };
    case 'HOW_WE_WORK.md':
      return { kind: 'knowledge', label: playbookLabel(s.id) };
    case 'config':
      return { kind: 'rule', label: ruleLabel(s.id, c) };
    case 'event': {
      const note = s.note ?? '';
      if (note === 'extracted guest request' || note.startsWith('guest_requests_')) {
        return { kind: 'conversation', label: 'What the guest asked for' };
      }
      if (note.startsWith('facts.')) return { kind: 'conversation', label: 'What the guest reported' };
      if (note === 'new booking' || note === 'cancellation' || note.includes('occupancy')) {
        return { kind: 'occupancy', label: 'Building occupancy' };
      }
      if (note.includes('detector') || /_/.test(note)) {
        return { kind: 'other', label: 'Station check of the calendar and devices' };
      }
      return { kind: 'other', label: 'Ticket history' };
    }
  }
};

/** Readable, de-duplicated labels for what a card rests on (no ids, files or keys). */
export const basedOnOf = (
  sources: readonly SourceRef[],
  reasons: readonly Reason[],
  c: PlainContext,
): BasedOn[] => {
  const out = new Map<string, BasedOn>();
  const add = (b: BasedOn | null) => {
    if (b && !out.has(b.label)) out.set(b.label, b);
  };
  const unit = unitNameOf(c.data, c.ticket.refs.unitIds[0]);
  if (unit) add({ kind: 'unit', label: `Unit: ${unit}` });
  for (const s of sources) add(sourceLabel(s, c));
  if (c.ticket.linkedConversationIds.length > 0) {
    add({ kind: 'conversation', label: 'Call with the guest' });
  }
  if (reasons.some((r) => OCCUPANCY_CODES.includes(r.code) || isFree(r.code) || isArrival(r.code))) {
    add({ kind: 'occupancy', label: 'Building occupancy' });
  }
  return [...out.values()]
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
    .slice(0, 8);
};

export const suggestedByOf = (plannerId: string): SuggestedBy =>
  plannerId.startsWith('llm:')
    ? { kind: 'ai', model: plannerId.slice('llm:'.length) }
    : { kind: 'rules' };

export const suggestedByActor = (actor: ActorRef): SuggestedBy =>
  actor.source === 'bot' && actor.actorId?.startsWith('llm:')
    ? suggestedByOf(actor.actorId)
    : { kind: 'rules' };

// -------------------------------------------------------------------------------------------
// Proposal / action → headline, why, option sentences
// -------------------------------------------------------------------------------------------

type ActionStep = Extract<ProposalStep, { kind: 'propose_action' }>;
const isAction = (s: ProposalStep): s is ActionStep => s.kind === 'propose_action';
const isTech = (s: ProposalStep) =>
  s.kind === 'open_subticket' &&
  (s.subticket.kind === 'organise_technician' || s.subticket.kind === 'repair');

const whyContextOf = (steps: readonly ProposalStep[], c: PlainContext): WhyContext => {
  const move = steps.find(
    (s): s is ActionStep => isAction(s) && s.actionType === 'relocate_guest',
  );
  const prio = steps.find((s) => s.kind === 'set_priority');
  return {
    guest: firstNameOf(c.data, guestOfSteps(steps, c.ticket)) ?? 'the guest',
    freeUnit:
      unitNameOf(c.data, move?.params.toUnitId) ??
      (prio?.kind === 'set_priority' ? (prio.assessment.relocation?.name ?? null) : null),
    priority: prio?.kind === 'set_priority' ? prio.assessment.priority : c.ticket.priority,
  };
};

/**
 * One sentence for a set of steps (a card option). Main step first:
 * a move ("Move Anna to Balcony 21 tonight; repair the heating after the stay"), else a
 * technician with the short why, else the first action, else a priority change with why.
 */
export const stepsSentence = (
  steps: readonly ProposalStep[],
  reasons: readonly Reason[],
  c: PlainContext,
  opts: { readonly inPlace?: boolean } = {},
): string => {
  const w = whyContextOf(steps, c);
  const move = steps.find((s): s is ActionStep => isAction(s) && s.actionType === 'relocate_guest');
  if (move) {
    const s = stepSentence(move, c);
    return isRepairCategory(c) ? `${s}; repair ${PROBLEM_NOUN[c.ticket.category]} after the stay` : s;
  }
  const tech = steps.find(isTech);
  if (tech) {
    const s = stepSentence(tech, c);
    if (opts.inPlace) return `Keep ${w.guest} in the flat and ${lowerFirst(s)}`;
    const why = shortWhy(reasons, c, w);
    return why ? `${s}: ${why}` : s;
  }
  const action = steps.find(isAction);
  if (action) return stepSentence(action, c);
  const prio = steps.find((s) => s.kind === 'set_priority');
  if (prio) {
    const why = shortWhy(reasons, c, w);
    const s = stepSentence(prio, c);
    return why ? `${s}: ${why}` : s;
  }
  const main = steps.find((s) => s.kind !== 'guest_message') ?? steps[0];
  return main ? stepSentence(main, c) : 'Confirm';
};

/** Short button label for an option ("Move the guest", "Send a technician"). */
export const optionShortLabel = (steps: readonly ProposalStep[], c: PlainContext): string => {
  const move = steps.find((s): s is ActionStep => isAction(s) && s.actionType === 'relocate_guest');
  if (move) return 'Move the guest';
  if (steps.some(isTech)) return 'Send a technician';
  const action = steps.find(isAction);
  if (action) return clipText(stepSentence(action, c, 'the guest'), 40);
  const first =
    steps.find((s) => s.kind !== 'guest_message' && s.kind !== 'open_ticket') ??
    steps.find((s) => s.kind !== 'guest_message') ??
    steps[0];
  if (first?.kind === 'open_subticket' && first.subticket.kind === 'contact_guest') {
    return 'Tell the guest';
  }
  if (first?.kind === 'open_subticket' && first.subticket.kind === 'other') return 'Open the task';
  return first ? clipText(stepSentence(first, c, 'the guest'), 40) : 'Confirm';
};

export interface PlainCard {
  readonly headline: string;
  readonly why: string;
  readonly basedOn: BasedOn[];
  readonly suggestedBy: SuggestedBy;
  readonly optionLabels: OptionLabel[];
}

const sentence = (s: string) => {
  const t = s.trim();
  return /[.!?…]$/.test(t) ? t : `${t}.`;
};

/** Replaces the "{guest}" placeholder an LLM writes (it never sees names) with the first name. */
export const fillGuest = (text: string, guest: string): string =>
  text.replaceAll('{guest}', guest).replace(/^the guest/, 'The guest');

export const plainProposal = (
  p: Proposal,
  c: PlainContext,
  /** Cleans text from outside (an LLM headline): redaction with the ticket's guest names. */
  scrub: (text: string) => string = (t) => t,
): PlainCard => {
  const w = whyContextOf(p.steps, c);
  const hasMove = p.steps.some((s) => isAction(s) && s.actionType === 'relocate_guest');
  const external = (text: string | undefined) =>
    text && text.trim().length > 0 ? fillGuest(cleanText(scrub(text)), w.guest) : null;
  const headline =
    external(p.headline) ?? stepsSentence(p.steps, p.reasons, c);
  const why =
    external(p.why) ??
    whySentence(p.reasons, c, w) ??
    cap(cleanText(p.summary.split('\n')[0] ?? ''));
  const optionLabels: OptionLabel[] = [
    {
      id: 'recommended',
      label: optionShortLabel(p.steps, c),
      plain: sentence(external(p.optionPlain?.recommended) ?? headline),
    },
    ...p.alternatives.map((a) => ({
      id: a.id,
      label: clipText(cleanText(a.label), 60),
      plain: sentence(
        external(p.optionPlain?.[a.id]) ??
          stepsSentence(a.steps, p.reasons, c, { inPlace: hasMove && a.steps.some(isTech) }),
      ),
    })),
  ];
  return {
    headline: clipText(headline, 120),
    why: clipText(sentence(why), 300),
    basedOn: basedOnOf(p.sources, p.reasons, c),
    suggestedBy: suggestedByOf(p.plannerId),
    optionLabels,
  };
};

export const plainAction = (a: Action, c: PlainContext): PlainCard => {
  const headline = actionSentence(a.type, a.amount?.amount ?? null, a.params, c);
  const sources: SourceRef[] = [];
  if (typeof a.params.reservationId === 'string') {
    sources.push({ file: 'reservations.json', id: a.params.reservationId, note: null });
  }
  if (typeof a.params.toUnitId === 'string') {
    sources.push({ file: 'units.json', id: a.params.toUnitId, note: null });
  }
  sources.push({ file: 'config', id: `actions.${a.type}`, note: null });
  const why = cleanText(a.reason);
  return {
    headline: clipText(headline, 120),
    why: clipText(sentence(why.length > 0 ? cap(why) : 'Station suggested it for this ticket'), 300),
    basedOn: basedOnOf(sources, [], c),
    suggestedBy: suggestedByActor(a.proposedBy),
    optionLabels: [
      { id: 'approve', label: 'Approve', plain: sentence(`Approve: ${lowerFirst(headline)}`) },
      {
        id: 'reject',
        label: 'Reject',
        plain: 'Reject: nothing is done, and whoever proposed it sees your reason.',
      },
    ],
  };
};

// -------------------------------------------------------------------------------------------
// Learning loop → plain sentences
// -------------------------------------------------------------------------------------------

/** Short noun phrase for an action type ("moving the guest"), for learning sentences. */
export const ACTION_GERUND: Readonly<Record<ActionType, string>> = {
  send_guest_message: 'sending the guest a message',
  share_self_help_tip: 'sending a self-help tip',
  create_job: 'creating a job',
  resend_access_code: 're-sending the access code',
  send_backup_key_code: 'sending the backup key box code',
  remote_unlock: 'opening the door remotely',
  dispatch_field_ops: 'sending field ops',
  book_technician: 'booking the technician',
  replace_equipment: 'replacing equipment',
  change_to_flat: 'changing the flat',
  approve_late_checkout: 'a late check-out',
  approve_early_checkin: 'an early check-in',
  extend_stay: 'extending the stay',
  offer_compensation: 'offering compensation',
  refund: 'a refund',
  relocate_guest: 'moving the guest',
  book_hotel: 'booking a hotel',
  block_calendar: 'blocking the calendar',
  cancel_reservation: 'cancelling the booking',
  contact_owner: 'asking the owner',
  release_backup_code: 'giving the backup code',
};

const categoryText = (c: Category) => PROBLEM_NOUN[c].replace(/^the /, '');

/** "You handed heating tickets to Guest Communication 3 times. Make it the default owner?" */
export const ruleSuggestionPlain = (s: {
  readonly occurrences: number;
  readonly proposedChange:
    | { readonly kind: 'action_tier'; readonly actionType: ActionType; readonly tier: string }
    | { readonly kind: 'default_owner'; readonly category: Category; readonly team: TeamId }
    | { readonly kind: 'priority_floor'; readonly category: Category; readonly minimum: Priority }
    | {
        readonly kind: 'compensation_share';
        readonly severity: 'minor' | 'major' | 'severe';
        readonly share: number;
      };
}): string => {
  const n = plural(s.occurrences, 'time');
  const c = s.proposedChange;
  switch (c.kind) {
    case 'default_owner':
      return `You handed ${categoryText(c.category)} tickets to ${TEAM_LABEL[c.team]} ${n}. Make ${TEAM_LABEL[c.team]} the default owner?`;
    case 'priority_floor':
      return `You raised ${categoryText(c.category)} tickets to ${c.minimum} ${n}. Never go below ${c.minimum} for them?`;
    case 'compensation_share':
      return `You set the compensation to ${Math.round(c.share * 100)}% of the nightly rate ${n} for ${c.severity} problems. Make it Station's default?`;
    case 'action_tier':
      return `You decided the same way on ${ACTION_GERUND[c.actionType]} ${n}. Change how it is approved?`;
  }
};

const TIER_WORDS: Readonly<Record<string, string>> = {
  safe_auto: 'Station does it on its own',
  one_tap: 'one tap by a person',
  human_only: 'a person does it',
};

/** An approved policy change as a rule in plain words ("heating tickets are never below high"). */
export const policyChangePlain = (
  c: Parameters<typeof ruleSuggestionPlain>[0]['proposedChange'],
): string => {
  switch (c.kind) {
    case 'default_owner':
      return `${categoryText(c.category)} tickets go to ${TEAM_LABEL[c.team]} by default`;
    case 'priority_floor':
      return `${categoryText(c.category)} tickets are never below ${c.minimum}`;
    case 'compensation_share':
      return `compensation for ${c.severity} problems is ${Math.round(c.share * 100)}% of the nightly rate`;
    case 'action_tier':
      return `${ACTION_GERUND[c.actionType]}: ${TIER_WORDS[c.tier] ?? c.tier}`;
  }
};

/** "You confirmed 'moving the guest' unchanged 5 of 5 times. Let Station do it on its own?" */
export const autonomySuggestionPlain = (a: {
  readonly actionType: ActionType;
  readonly acceptanceRate: number;
  readonly decisions: number;
}): string => {
  const n = Math.round(a.acceptanceRate * a.decisions);
  // Guest requests: the core keeps the feasibility check, so only feasible ones run on their own.
  const request = REQUEST_AUTONOMY[a.actionType];
  if (request) {
    return `You approved ${n} of ${a.decisions} ${request} unchanged. Let Station approve feasible ${request} on its own? Ones that do not fit still come to you.`;
  }
  return `You confirmed '${ACTION_GERUND[a.actionType]}' unchanged ${n} of ${a.decisions} times. Let Station do it on its own from now on?`;
};

const REQUEST_AUTONOMY: Partial<Record<ActionType, string>> = {
  approve_late_checkout: 'late check-outs',
  approve_early_checkin: 'early check-ins',
  extend_stay: 'extensions',
};
