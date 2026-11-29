import { proposalRef } from './proposals.ts';
/**
 * The voice agent's tools. Apartment facts come only from the Arbio API with the session's guest
 * token; tickets only from the guest's confirmed proposals. Every result passes the code guard
 * again in the core before it reaches Gemini (see `ContextPort.guardModelText`).
 */
import type { GuestGuide, GuestStay } from '@arbio-station/api-client';
import type { SessionRecord } from '@arbio-station/core';
import type { Language, SourceReference, VoiceToolRequest, VoiceToolResult } from '@arbio-station/voice-protocol';
import type { CodeGuard } from './arbio/codeGuard.ts';
import { guardDeepDroppingCodes } from './arbio/codeGuard.ts';
import type { GuestDirectory } from './arbio/guests.ts';
import { guestAskedFor, type TicketRequest } from './arbio/intents.ts';
import type { Concierge } from './concierge.ts';
import type { ProposalBook, ProposalInput, TicketCategory } from './proposals.ts';

export interface VoiceToolsDeps {
  guests: GuestDirectory;
  proposals: ProposalBook;
  concierge: Concierge;
  guard: CodeGuard;
  record: (sessionId: string) => SessionRecord | undefined;
  now?: () => number;
  /** How long to wait for the guest's words to reach the transcript (speech-to-text lags the model). */
  transcriptWaitMs?: number;
}

const result = (status: VoiceToolResult['status'], message: string, extra: Partial<VoiceToolResult> = {}): VoiceToolResult =>
  ({ status, retryable: false, message, ...extra });

const NO_STAY = 'No apartment information is available in this conversation (no verified stay, or Arbio cannot be reached). Say you cannot check it right now; do not guess.';

const WIFI_WORDS = /\b(wi-?fi|wlan|w-lan|wireless|internet|network|netzwerk|réseau|rete|ssid|password|passwort|kennwort|mot\s+de\s+passe|parola\s+d'ordine)\b/iu;
const ARRIVAL_WORDS = /\b(check[\s-]?in|arriv|ankunft|anreise|einchecken|entr(y|ance)|eingang|door|tür|porte|porta|key|schlüssel|clé|chiav|get\s+in|hinein|rein|access|zugang|accès|accesso)/iu;
const AFFIRMATIVE = /\b(yes|yeah|yep|sure|please\s+do|go\s+ahead|send\s+it|do\s+it|ok(?:ay)?|ja|jawohl|gerne|klar|mach\s+das|schick(?:en)?|oui|d'accord|vas-y|envoie|envoyez|certo|va\s+bene|manda(?:lo)?|invia(?:lo)?)\b|^\s*(?:please|bitte|s[iì])\b/iu;
/** A "no" anywhere in the answer wins over a "yes" (e.g. "no, please don't"). */
const NEGATIVE = /\b(no|nope|not|don'?t|do\s+not|never|cancel|stop|nein|nicht|non|pas|annule|annuler|niente|annulla)\b/iu;
export const isClearYes = (text: string): boolean => AFFIRMATIVE.test(text) && !NEGATIVE.test(text);
/** Words of a real problem or request (the opposite of concierge chatter). */
const PROBLEM_WORDS = /\b(broken|not\s+working|doesn'?t\s+work|won'?t|leak|flood|cold|no\s+hot\s+water|no\s+heating|dirty|smell|noise|noisy|loud|locked|stuck|damage|mould|mold|insect|bug|cockroach|mice|power|electric|fuse|alarm|smoke|gas|late\s+check|early\s+check|extend|towel|supplies|missing|kaputt|funktioniert\s+nicht|undicht|kalt|schmutzig|laut|lärm|ausgesperrt|cassé|ne\s+marche\s+pas|fuite|froid|sale|bruit|rotto|non\s+funziona|perdita|freddo|sporco|rumore)/iu;
const CONCIERGE_WORDS = /\b(weather|wetter|météo|meteo|restaurant|ristorante|cafe|café|coffee|bar|museum|sightseeing|things\s+to\s+do|recommend|empfehl|conseill|consigli|tram|metro|bus|train|event|concert|shop|supermarket|pharmacy)\b/iu;

const normalize = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const STOP = new Set(['the', 'and', 'for', 'how', 'what', 'where', 'when', 'does', 'with', 'der', 'die', 'das', 'und', 'wie', 'wo', 'ist', 'les', 'des', 'est', 'une', 'che', 'per', 'del', 'della', 'apartment', 'wohnung', 'appartement', 'appartamento']);
const tokens = (text: string): string[] => [...new Set(normalize(text).split(' ').filter(token => token.length >= 3 && !STOP.has(token)))];

const SOURCE_ID = /[^A-Za-z0-9._:-]+/g;

/** Guide entries as speakable, displayable house sources, ranked by word overlap with the query. */
export function rankGuide(guide: GuestGuide, query: string, unitId: string, language: Language, limit = 3): SourceReference[] {
  const queryTokens = tokens(query);
  if (queryTokens.length === 0) return [];
  const scored = guide.entries.map(entry => {
    const title = new Set(tokens(entry.title));
    const body = new Set(tokens(`${entry.body} ${entry.category.replace(/_/g, ' ')}`));
    let score = 0;
    for (const token of queryTokens) {
      if (title.has(token)) score += 3;
      else if (body.has(token)) score += 1;
      else if ([...title, ...body].some(word => word.startsWith(token) || token.startsWith(word))) score += 0.5;
    }
    if (entry.language.slice(0, 2) === language) score += 0.25;
    return { entry, score };
  }).filter(item => item.score >= 1).sort((a, b) => b.score - a.score).slice(0, limit);
  return scored.map(({ entry }) => ({
    id: `guide:${entry.id}`.replace(SOURCE_ID, '-').slice(0, 100),
    title: entry.title.slice(0, 120) || 'House guide',
    unitId,
    version: 'arbio-api',
    excerpt: entry.body.slice(0, 600),
    kind: 'house' as const,
    maySpeak: true,
    mayDisplay: true,
  }));
}

/** Date and time in the unit's own time zone (never a fixed offset). */
export function localNow(timeZone: string, nowMs: number): { date: string; time: string; weekday: string } {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long'
  }).formatToParts(new Date(nowMs));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}`, weekday: get('weekday') };
}

export function isValidTimeZone(timeZone: string | undefined): timeZone is string {
  if (!timeZone) return false;
  try { new Intl.DateTimeFormat('en-GB', { timeZone }); return true; } catch { return false; }
}

const daysBetween = (fromDate: string, toDate: string): number =>
  Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000);

const relativeDay = (today: string, date: string): string => {
  const diff = daysBetween(today, date.slice(0, 10));
  if (!Number.isFinite(diff)) return '';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  return diff > 0 ? `in ${diff} days` : `${-diff} days ago`;
};

export function createVoiceTools(deps: VoiceToolsDeps) {
  const now = deps.now ?? Date.now;
  const waitMs = deps.transcriptWaitMs ?? 1_500;

  /** The guest's own words (newest last), optionally only those after a moment. */
  function guestWords(sessionId: string, sinceIso?: string, limit = 6): string[] {
    const record = deps.record(sessionId);
    if (!record) return [];
    const since = sinceIso ? Date.parse(sinceIso) - 1_000 : 0;
    return record.transcript
      .filter(item => item.role === 'guest' && item.kind === 'original' && !item.supersededBy && Date.parse(item.timestamp) >= since)
      .slice(-limit)
      .map(item => item.text);
  }

  async function eventually(check: () => boolean): Promise<boolean> {
    if (check()) return true;
    const deadline = now() + waitMs;
    while (now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
      if (check()) return true;
    }
    return false;
  }

  const modelSafe = (sessionId: string, value: VoiceToolResult): VoiceToolResult =>
    guardDeepDroppingCodes(value, text => deps.guard.forModel(sessionId, text));

  async function unitContext(sessionId: string, unitId: string, language: Language, query: string): Promise<VoiceToolResult> {
    if (!query) return result('error', 'Please provide a concise query for apartment information.');
    const [stay, guide] = await Promise.all([deps.guests.stay(sessionId), deps.guests.guide(sessionId)]);
    if (!stay && !guide) return result('not_found', NO_STAY, { sources: [] });
    await deps.guests.guardReady(sessionId);
    const sources = guide ? rankGuide(guide, query, unitId, language) : [];
    const data: Record<string, unknown> = {};
    if (stay) {
      const unit = stay.unit;
      data.apartment = {
        name: unit.name,
        ...(unit.floor ? { floor: unit.floor } : {}),
        ...(unit.address ? { address: unit.address } : {}),
        city: unit.city,
        checkInTime: stay.stay.checkInTime,
        checkOutTime: stay.stay.checkOutTime,
        houseRules: unit.houseRules.slice(0, 10),
        amenities: unit.amenities.slice(0, 20).map(item => ({ name: item.name, status: item.status }))
      };
      if (ARRIVAL_WORDS.test(query) && unit.checkInSteps.length > 0) data.checkInSteps = unit.checkInSteps.slice(0, 10);
      if (WIFI_WORDS.test(query)) {
        // The Wi-Fi password only when the guest asked for the Wi-Fi (their own words, not the model's).
        const asked = await eventually(() => guestWords(sessionId, undefined, 4).some(text => WIFI_WORDS.test(text)));
        if (asked && unit.wifi) data.wifi = { network: unit.wifi.ssid, password: unit.wifi.password };
        else if (!asked) data.wifi = 'Only share the Wi-Fi when the guest asks for it.';
        else data.wifi = 'No Wi-Fi details are on file for this apartment.';
      }
      data.accessCodes = 'Never read out door, key-box or backup codes: the guest sees their access in the Arbio app.';
    }
    const hasFacts = sources.length > 0 || Object.keys(data).length > 0;
    if (!hasFacts) return result('not_found', 'The apartment information does not cover this. Say you cannot confirm it; do not guess.', { sources: [] });
    return modelSafe(sessionId, result('ok', 'Apartment information from Arbio. Answer only from it, in the guest\'s language.', { data, sources }));
  }

  async function stayStatus(sessionId: string): Promise<VoiceToolResult> {
    const stay: GuestStay | null = await deps.guests.stay(sessionId);
    if (!stay) return result('not_found', NO_STAY);
    const zone = isValidTimeZone(stay.unit.timeZone) ? stay.unit.timeZone : 'UTC';
    const today = localNow(zone, now());
    return modelSafe(sessionId, result('ok', `Stay details. Dates and times are the apartment's local time (${zone}).`, {
      data: {
        localNow: today,
        timeZone: zone,
        stay: {
          status: stay.stay.status,
          checkIn: stay.stay.checkIn.slice(0, 10),
          checkInRelative: relativeDay(today.date, stay.stay.checkIn),
          checkInTime: stay.stay.checkInTime,
          checkOut: stay.stay.checkOut.slice(0, 10),
          checkOutRelative: relativeDay(today.date, stay.stay.checkOut),
          checkOutTime: stay.stay.checkOutTime,
          nights: stay.stay.nights,
          guests: stay.guest.guests
        },
        apartment: { name: stay.unit.name, city: stay.unit.city }
      }
    }));
  }

  async function ticketStatus(sessionId: string): Promise<VoiceToolResult> {
    const tickets = await deps.guests.tickets(sessionId);
    if (!tickets) return result('not_found', NO_STAY);
    if (tickets.tickets.length === 0) return result('ok', 'Arbio has no open issues for this stay.', { data: { tickets: [] } });
    return modelSafe(sessionId, result('ok', 'Issues Arbio has for this stay, with their real ticket numbers. Never promise what staff will do or when.', {
      data: {
        tickets: tickets.tickets.slice(0, 10).map(ticket => ({
          ticketNumber: ticket.number ? `C-${ticket.number}` : ticket.ticketId,
          headline: ticket.headline,
          status: ticket.status,
          ...(ticket.nextStep ? { nextStep: ticket.nextStep } : {}),
          ...(ticket.timeWindow ? { timeWindow: ticket.timeWindow.text } : {}),
          ...(ticket.question ? { waitingForGuest: ticket.question.text } : {}),
          updatedAt: ticket.updatedAt
        }))
      }
    }));
  }

  async function proposeTicket(sessionId: string, args: Record<string, unknown>): Promise<VoiceToolResult> {
    const record = deps.record(sessionId);
    if (!record || record.status !== 'active') return result('error', 'This conversation has ended.');
    if (record.verification !== 'guest_token' || !record.reservationId) {
      return result('error', 'This conversation is not linked to a verified stay, so nothing can be sent. Ask the guest to use Report a problem in the app.');
    }
    const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
    const category = typeof args.category === 'string' ? (args.category as TicketCategory) : 'other';
    if (!summary) return result('error', 'A short summary is needed.');
    const details = typeof args.details === 'string' ? args.details : '';
    const words = guestWords(sessionId, undefined, 10);
    if (words.length === 0 && !(await eventually(() => guestWords(sessionId).length > 0))) {
      return result('error', 'The guest has not described anything yet. Listen first.');
    }
    // Concierge questions are answered, never sent to the team.
    const text = `${summary} ${details} ${guestWords(sessionId, undefined, 10).join(' ')}`;
    if (!args.request && CONCIERGE_WORDS.test(`${summary} ${details}`) && !PROBLEM_WORDS.test(text)) {
      return result('error', 'This sounds like a question or a local tip, not something for the Arbio team. Answer it yourself; do not propose a ticket.');
    }
    let request = typeof args.request === 'string' ? (args.request as TicketRequest) : undefined;
    let note = '';
    if (request && !(await eventually(() => guestAskedFor(request!, guestWords(sessionId, undefined, 10))))) {
      // The model cannot invent a request (e.g. a hotel from "is there a hotel bar nearby").
      note = ` The guest did not ask for "${request}" in their own words, so it is not part of the report.`;
      request = undefined;
    }
    const input: ProposalInput = {
      summary,
      category,
      ...(typeof args.guestSummary === 'string' && args.guestSummary.trim() ? { guestSummary: args.guestSummary } : {}),
      ...(details ? { details } : {}),
      ...(args.urgent === true ? { urgent: true } : {}),
      ...(request ? { request } : {}),
      ...(request && typeof args.requestedTime === 'string' ? { requestedTime: args.requestedTime } : {}),
      ...(request && typeof args.requestedDate === 'string' ? { requestedDate: args.requestedDate } : {}),
      ...(Array.isArray(args.selfHelpTried) ? { selfHelpTried: args.selfHelpTried.filter((step): step is string => typeof step === 'string') } : {})
    };
    const proposal = deps.proposals.propose(
      { sessionId, reservationId: record.reservationId, unitId: record.unitId, language: record.language },
      input
    );
    return result('ok', `Shown to the guest, NOT sent yet. Ask once, in their language, whether to send it to the Arbio team (for example "Shall I send this to the Arbio team?"). Only after a clear yes or no call answer_ticket_proposal.${note}`, {
      data: { proposalId: proposal.id, status: proposal.status, title: proposal.title }
    });
  }

  async function answerProposal(sessionId: string, args: Record<string, unknown>): Promise<VoiceToolResult> {
    const confirm = args.confirm === true;
    const proposalId = typeof args.proposalId === 'string' ? args.proposalId : undefined;
    const current = proposalId ? deps.proposals.get(sessionId, proposalId) : deps.proposals.list(sessionId).reverse().find(item => item.status === 'awaiting_confirmation');
    if (!current) return result('not_found', 'There is no report waiting for the guest\'s answer. If they want something sent, use propose_ticket first.');
    if (current.status !== 'awaiting_confirmation') {
      return result('ok', `This report is already ${current.status === 'declined' ? 'declined' : current.status}; nothing more to do.${current.ticketId ? ` Its ticket number is ${proposalRef(current)}.` : ''}`, { data: { proposalId: current.id, status: current.status } });
    }
    if (confirm) {
      // A spoken yes must be the guest's own words, said after the report was shown.
      const saidYes = await eventually(() => {
        // The latest answer counts: a later "no" cancels an earlier "yes".
        const last = guestWords(sessionId, current.updatedAt, 3).at(-1);
        return last !== undefined && isClearYes(last);
      });
      if (!saidYes) {
        return result('error', 'The guest has not clearly said yes yet. Ask again, or let them tap Send on the screen. Nothing was sent.');
      }
    }
    let answered: ReturnType<ProposalBook['answer']>;
    try {
      answered = deps.proposals.answer(sessionId, current.id, confirm);
    } catch {
      return result('error', 'The report could not be queued. Tell the guest it did not go through and ask them to use Report a problem in the app.');
    }
    if (!answered.ok) return result('not_found', 'That report is no longer waiting for an answer.');
    return confirm
      ? result('ok', 'Queued for the Arbio team. Tell the guest only that you are sending it now. Do not say a ticket number until the system tells you the real one.', { data: { proposalId: current.id, status: answered.proposal.status } })
      : result('ok', 'Not sent. Acknowledge briefly and keep helping.', { data: { proposalId: current.id, status: answered.proposal.status } });
  }

  async function execute(input: { sessionId: string; unitId: string; reservationId?: string; request: VoiceToolRequest }): Promise<VoiceToolResult> {
    const { sessionId, unitId, request } = input;
    const args = request.args ?? {};
    const language = deps.record(sessionId)?.language ?? 'en';
    switch (request.name) {
      case 'get_unit_context':
      case 'get_house_context':
        return unitContext(sessionId, unitId, language, typeof args.query === 'string' ? args.query.trim() : '');
      case 'get_stay_status':
        return stayStatus(sessionId);
      case 'get_ticket_status':
        return ticketStatus(sessionId);
      case 'propose_ticket':
        return proposeTicket(sessionId, args);
      case 'answer_ticket_proposal':
        return answerProposal(sessionId, args);
      case 'search_public_web':
        return modelSafe(sessionId, await deps.concierge.searchWeb(args, await deps.guests.stay(sessionId)));
      case 'inspect_public_page':
        return modelSafe(sessionId, await deps.concierge.inspectPage(args));
      case 'pin_guest_card':
        return modelSafe(sessionId, deps.concierge.pinCard(args));
      default:
        return result('error', 'That tool is not available. Do not guess.');
    }
  }

  /** `ContextRepository.search` for the core (get_house_context and the supervisor's sources). */
  async function search(query: string, unitId: string, sessionId?: string): Promise<SourceReference[]> {
    if (!sessionId) return [];
    const guide = await deps.guests.guide(sessionId);
    if (!guide) return [];
    await deps.guests.guardReady(sessionId);
    const language = deps.record(sessionId)?.language ?? 'en';
    return rankGuide(guide, query, unitId, language).map(source => ({
      ...source, excerpt: deps.guard.forModel(sessionId, source.excerpt), title: deps.guard.forModel(sessionId, source.title)
    }));
  }

  return { execute, search };
}

export type VoiceTools = ReturnType<typeof createVoiceTools>;
