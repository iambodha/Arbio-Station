/**
 * Confirm before a ticket (docs/product/CONTRACTS.md §3b). The agent proposes; only the guest's
 * yes (a tap, or a spoken yes the agent records) queues anything for the Arbio API.
 *
 * awaiting_confirmation → (yes) sending → sent (real API ticket id) | failed (retrying while the
 * outbox keeps trying) ; (no) declined.
 *
 * Proposals live in memory; what was confirmed lives in the persistent outbox, so a restart loses
 * at most the card state, never the guest's report.
 */
import { randomBytes } from 'node:crypto';
import type { GuestCaseInput, IntakeResult, IntentInput } from '@arbio-station/api-client';
import type { Language, TicketProposal } from '@arbio-station/voice-protocol';
import type { CodeGuard } from './arbio/codeGuard.ts';
import { REQUEST_INTENT, type TicketRequest } from './arbio/intents.ts';
import type { Outbox, OutboxItem } from './outbox.ts';

export type TicketCategory = GuestCaseInput['category'];

export interface ProposalInput {
  summary: string;
  /** The same in the guest's language, shown on their screen (falls back to `summary`). */
  guestSummary?: string;
  category: TicketCategory;
  details?: string;
  urgent?: boolean;
  request?: TicketRequest;
  requestedTime?: string;
  requestedDate?: string;
  selfHelpTried?: string[];
}

export interface ProposalContext {
  sessionId: string;
  reservationId: string;
  unitId: string;
  language: Language;
}

interface Entry {
  proposal: TicketProposal;
  context: ProposalContext;
  input: ProposalInput;
  reportedAt: string;
  announcedRetry: boolean;
}

/** What the agent or the transcript is told when the status moves on. */
export type ProposalNotice = 'sent' | 'retrying' | 'failed';

export interface ProposalBookOptions {
  outbox: Outbox;
  guard: CodeGuard;
  onChange: (sessionId: string, proposal: TicketProposal) => void;
  onNotice: (sessionId: string, notice: ProposalNotice, proposal: TicketProposal) => void;
  now?: () => number;
}

const MAX_PER_SESSION = 20;
const MAX_SESSIONS = 2_000;

/** Category headline for staff, e.g. "Heating / hot water: no hot water in the bathroom". */
const CATEGORY_LABEL: Readonly<Record<TicketCategory, string>> = {
  heating_hot_water: 'Heating / hot water', water: 'Water', power: 'Power', access: 'Access', cleaning: 'Cleaning',
  equipment: 'Equipment', internet: 'Internet', safety: 'Safety', pests: 'Pests', mould_damp: 'Mould / damp', noise: 'Noise',
  double_booking: 'Double booking', stay_change: 'Stay change', compensation: 'Compensation', relocation: 'Relocation',
  parking: 'Parking', item_request: 'Item request', other: 'Guest report',
};

/** A suggestion only: the core applies its own priority floors. */
const DEFAULT_PRIORITY: Readonly<Partial<Record<TicketCategory, GuestCaseInput['suggestedPriority']>>> = {
  safety: 'urgent', access: 'high', heating_hot_water: 'high', water: 'high', power: 'high',
  cleaning: 'medium', equipment: 'medium', internet: 'medium', pests: 'medium', mould_damp: 'medium', noise: 'medium',
};

/** Requests that are a stay change for the team, sent as API intents rather than a problem case. */
const INTENT_ONLY: ReadonlySet<TicketRequest> = new Set(['late_checkout', 'early_checkin', 'extension']);

const GUEST_REQUEST_KIND: Readonly<Partial<Record<TicketRequest, 'late_checkout' | 'early_checkin' | 'extension' | 'relocation' | 'hotel' | 'compensation'>>> = {
  late_checkout: 'late_checkout', early_checkin: 'early_checkin', extension: 'extension',
  relocation: 'relocation', hotel: 'hotel', compensation: 'compensation',
};

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

export class ProposalBook {
  private readonly bySession = new Map<string, Entry[]>();
  private readonly now: () => number;

  constructor(private readonly options: ProposalBookOptions) {
    this.now = options.now ?? Date.now;
  }

  private iso(): string { return new Date(this.now()).toISOString(); }

  list(sessionId: string): TicketProposal[] {
    return (this.bySession.get(sessionId) ?? []).map(entry => ({ ...entry.proposal }));
  }

  /** Real API ticket ids opened from this session (for the conversation link). */
  ticketIds(sessionId: string): string[] {
    return [...new Set((this.bySession.get(sessionId) ?? []).map(entry => entry.proposal.ticketId).filter((id): id is string => Boolean(id)))];
  }

  /** Staff-facing summaries of what was sent, for the end-of-conversation summary. */
  summaries(sessionId: string): { summary: string; status: TicketProposal['status']; ticketId: string | null }[] {
    return (this.bySession.get(sessionId) ?? []).map(entry => ({
      summary: entry.input.summary, status: entry.proposal.status, ticketId: entry.proposal.ticketId
    }));
  }

  get(sessionId: string, proposalId: string): TicketProposal | undefined {
    const entry = this.find(sessionId, proposalId);
    return entry ? { ...entry.proposal } : undefined;
  }

  private find(sessionId: string, proposalId: string | undefined): Entry | undefined {
    const entries = this.bySession.get(sessionId) ?? [];
    if (proposalId) return entries.find(entry => entry.proposal.id === proposalId);
    return [...entries].reverse().find(entry => entry.proposal.status === 'awaiting_confirmation');
  }

  /**
   * A new proposal awaiting the guest's answer. If one is already waiting in this session it is
   * updated in place (same id), so the guest never sees two cards for one issue.
   */
  propose(context: ProposalContext, raw: ProposalInput): TicketProposal {
    const guard = (text: string) => this.options.guard.forStorage(context.sessionId, text);
    const input: ProposalInput = {
      ...raw,
      summary: clip(guard(raw.summary.trim()), 500),
      ...(raw.guestSummary ? { guestSummary: clip(guard(raw.guestSummary.trim()), 500) } : {}),
      ...(raw.details ? { details: clip(guard(raw.details.trim()), 1_500) } : {}),
      ...(raw.selfHelpTried ? { selfHelpTried: raw.selfHelpTried.map(step => clip(guard(step), 300)).slice(0, 10) } : {}),
    };
    const title = clip(`${CATEGORY_LABEL[input.category] ?? 'Guest report'}: ${input.summary.replace(/[.!?]+$/, '')}`, 140);
    const waiting = this.find(context.sessionId, undefined);
    if (waiting) {
      waiting.input = input;
      waiting.context = context;
      waiting.proposal = { ...waiting.proposal, title, summary: input.guestSummary ?? input.summary, category: input.category, updatedAt: this.iso() };
      this.options.onChange(context.sessionId, { ...waiting.proposal });
      return { ...waiting.proposal };
    }
    const proposal: TicketProposal = {
      id: `prp_${randomBytes(9).toString('base64url')}`,
      title,
      summary: input.guestSummary ?? input.summary,
      category: input.category,
      status: 'awaiting_confirmation',
      ticketId: null,
      retrying: false,
      updatedAt: this.iso(),
    };
    let entries = this.bySession.get(context.sessionId);
    if (!entries) {
      if (this.bySession.size >= MAX_SESSIONS) {
        const oldest = this.bySession.keys().next().value;
        if (oldest !== undefined) this.bySession.delete(oldest);
      }
      entries = [];
      this.bySession.set(context.sessionId, entries);
    }
    entries.push({ proposal, context, input, reportedAt: this.iso(), announcedRetry: false });
    while (entries.length > MAX_PER_SESSION) entries.shift();
    this.options.onChange(context.sessionId, { ...proposal });
    return { ...proposal };
  }

  /**
   * The guest's answer (tap or spoken). Only `confirm: true` queues anything. Answering a proposal
   * that is no longer waiting changes nothing (a second yes never sends twice).
   */
  answer(sessionId: string, proposalId: string | undefined, confirm: boolean): { ok: true; proposal: TicketProposal } | { ok: false; reason: 'not_found' | 'not_waiting'; proposal?: TicketProposal } {
    const entry = this.find(sessionId, proposalId);
    if (!entry) return { ok: false, reason: 'not_found' };
    if (entry.proposal.status !== 'awaiting_confirmation') return { ok: false, reason: 'not_waiting', proposal: { ...entry.proposal } };
    if (!confirm) {
      this.update(entry, { status: 'declined' });
      return { ok: true, proposal: { ...entry.proposal } };
    }
    // Persist first: from here on a crash cannot lose what the guest confirmed.
    this.enqueue(entry);
    this.update(entry, { status: 'sending' });
    return { ok: true, proposal: { ...entry.proposal } };
  }

  private enqueue(entry: Entry): void {
    const { context, input, proposal } = entry;
    const meta = { sessionId: context.sessionId, proposalId: proposal.id };
    const request = input.request;
    if (request && INTENT_ONLY.has(request)) {
      this.options.outbox.enqueue({ kind: 'intent', body: this.intent(entry, request), meta });
      return;
    }
    this.options.outbox.enqueue({ kind: 'guest_case', body: this.guestCase(entry), meta });
    if (request === 'backup_access') {
      // The lock-out case above is the ticket; this intent lets the API release backup access.
      this.options.outbox.enqueue({ kind: 'intent', body: this.intent(entry, request), meta: { sessionId: context.sessionId } });
    }
  }

  private guestCase(entry: Entry): GuestCaseInput {
    const { context, input, proposal } = entry;
    const requestKind = input.request ? GUEST_REQUEST_KIND[input.request] : undefined;
    const summary = [input.summary, input.details].filter(Boolean).join('\n\n');
    return {
      schemaVersion: 1,
      extractionId: `voice-${proposal.id}`,
      conversationId: context.sessionId,
      reservationId: context.reservationId,
      unitId: context.unitId,
      reportedAt: entry.reportedAt,
      language: context.language,
      category: input.category,
      title: proposal.title,
      summary: clip(summary, 4_000),
      suggestedPriority: input.urgent ? 'urgent' : DEFAULT_PRIORITY[input.category] ?? 'medium',
      symptoms: input.details ? [clip(input.details, 500)] : [],
      selfHelpTried: input.selfHelpTried ?? [],
      guestRequests: requestKind
        ? [{
            kind: requestKind,
            ...(input.requestedTime ? { requestedTime: input.requestedTime } : {}),
            ...(input.requestedDate ? { requestedDate: input.requestedDate } : {}),
          }]
        : [],
      vulnerableGuests: false,
      reviewThreat: false,
      confidence: 0.8,
      guestConfirmed: true,
    };
  }

  private intent(entry: Entry, request: TicketRequest): IntentInput {
    const { context, input, proposal } = entry;
    return {
      schemaVersion: 1,
      intentId: `voice-${proposal.id}-${request}`,
      kind: REQUEST_INTENT[request],
      channel: 'voice',
      botId: 'arbio-station-voice',
      reservationId: context.reservationId,
      conversationId: context.sessionId,
      occurredAt: entry.reportedAt,
      details: {
        ...(input.requestedTime ? { requestedTime: input.requestedTime } : {}),
        ...(input.requestedDate ? { requestedDate: input.requestedDate } : {}),
        text: clip([input.summary, input.details].filter(Boolean).join(' '), 1_000),
      },
      confidence: 0.9,
    };
  }

  private update(entry: Entry, patch: Partial<TicketProposal>): void {
    entry.proposal = { ...entry.proposal, ...patch, updatedAt: this.iso() };
    this.options.onChange(entry.context.sessionId, { ...entry.proposal });
  }

  /** Outbox hook: the API answered. */
  delivered(item: OutboxItem, result: unknown): void {
    const { sessionId, proposalId } = item.meta;
    if (!proposalId || (item.kind !== 'guest_case' && item.kind !== 'intent')) return;
    const entry = this.find(sessionId, proposalId);
    const ticketId = typeof (result as IntakeResult | null)?.ticketId === 'string' ? (result as IntakeResult).ticketId : null;
    const n = (result as IntakeResult | null)?.ticketNumber;
    const ticketNumber = typeof n === 'number' ? n : null;
    if (!entry) return;
    this.update(entry, { status: 'sent', ticketId, ticketNumber, retrying: false });
    this.options.onNotice(sessionId, 'sent', { ...entry.proposal });
  }

  /** Outbox hook: an attempt failed (`willRetry` false: the API refused it for good). */
  failed(item: OutboxItem, willRetry: boolean): void {
    const { sessionId, proposalId } = item.meta;
    if (!proposalId) return;
    const entry = this.find(sessionId, proposalId);
    if (!entry || entry.proposal.status === 'sent') return;
    this.update(entry, { status: 'failed', retrying: willRetry });
    if (!willRetry) { this.options.onNotice(sessionId, 'failed', { ...entry.proposal }); return; }
    if (!entry.announcedRetry) {
      // Said once: the guest is not told about every retry.
      entry.announcedRetry = true;
      this.options.onNotice(sessionId, 'retrying', { ...entry.proposal });
    }
  }

  forget(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}

/** What the guest is told and shown: "C-1042", else the raw id. */
export const proposalRef = (p: Pick<TicketProposal, 'ticketId' | 'ticketNumber'>): string | null =>
  p.ticketNumber ? `C-${p.ticketNumber}` : p.ticketId;

/** Guest-language lines for the transcript when no live voice can say them. */
export const PROPOSAL_LINES: Readonly<Record<ProposalNotice | 'sent_no_id', Readonly<Record<Language, (ticketId: string) => string>>>> = {
  sent: {
    en: id => `I've sent this to the Arbio team. Your ticket number is ${id}; you'll see updates under Issues.`,
    de: id => `Ich habe das an das Arbio-Team geschickt. Ihre Ticketnummer ist ${id}; Updates sehen Sie unter Probleme.`,
    fr: id => `J'ai envoyé cela à l'équipe Arbio. Votre numéro de ticket est ${id} ; vous verrez les mises à jour sous Problèmes.`,
    it: id => `Ho inviato la segnalazione al team Arbio. Il numero del ticket è ${id}; vedrai gli aggiornamenti in Problemi.`,
  },
  sent_no_id: {
    en: () => `I've sent your request to the Arbio team. They will get back to you in the app.`,
    de: () => `Ich habe Ihre Anfrage an das Arbio-Team geschickt. Sie hören in der App von ihnen.`,
    fr: () => `J'ai envoyé votre demande à l'équipe Arbio. Elle vous répondra dans l'application.`,
    it: () => `Ho inviato la tua richiesta al team Arbio. Ti risponderanno nell'app.`,
  },
  retrying: {
    en: () => `It hasn't gone through to the Arbio team yet. I keep trying and will tell you once it has.`,
    de: () => `Es ist noch nicht beim Arbio-Team angekommen. Ich versuche es weiter und sage Ihnen Bescheid, sobald es geklappt hat.`,
    fr: () => `Ce n'est pas encore parvenu à l'équipe Arbio. Je continue d'essayer et je vous préviens dès que c'est fait.`,
    it: () => `Non è ancora arrivato al team Arbio. Continuo a provare e ti avviso appena è fatto.`,
  },
  failed: {
    en: () => `I couldn't send this to the Arbio team. Please use Report a problem in the app; in an emergency call 112.`,
    de: () => `Ich konnte das nicht an das Arbio-Team senden. Bitte nutzen Sie „Problem melden“ in der App; im Notfall rufen Sie 112 an.`,
    fr: () => `Je n'ai pas pu envoyer cela à l'équipe Arbio. Utilisez « Signaler un problème » dans l'application ; en cas d'urgence appelez le 112.`,
    it: () => `Non sono riuscito a inviarlo al team Arbio. Usa "Segnala un problema" nell'app; in caso di emergenza chiama il 112.`,
  },
};

/** English instruction to the live model (never shown to the guest as is). */
export function modelNotice(notice: ProposalNotice, proposal: TicketProposal): string {
  const head = '[ARBIO SYSTEM NOTICE, not said by the guest]';
  if (notice === 'sent') {
    return proposal.ticketId
      ? `${head} The Arbio team received the report "${proposal.title}". Its ticket number is ${proposalRef(proposal)}. Tell the guest this ticket number once (say the letter C and then the number), briefly, in their language, and that updates appear under Issues in the app.`
      : `${head} The Arbio team received the request "${proposal.title}". Tell the guest once, briefly, in their language, that it reached the team and they will answer in the app.`;
  }
  if (notice === 'retrying') {
    return `${head} The report "${proposal.title}" has not reached the Arbio team yet; the system keeps retrying. Tell the guest honestly, once, that it has not gone through yet and that you keep trying. Do not invent a ticket number.`;
  }
  return `${head} The report "${proposal.title}" could not be sent. Tell the guest honestly, once, and ask them to use Report a problem in the app; in an emergency they call 112.`;
}
