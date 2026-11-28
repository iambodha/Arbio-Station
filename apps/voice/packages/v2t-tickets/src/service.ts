import { randomUUID } from 'node:crypto';
import {
  caseIntakePayloadSchema,
  guestCaseSchema,
  guestTicketStatusViewSchema,
  parentTicketSchema,
  type ActionRisk,
  type ActionType,
  type CaseCategory,
  type CaseIntakePayload,
  type CaseScope,
  type GuestCase,
  type GuestTicketStatusView,
  type KbUpdateDraft,
  type ParentTicket,
  type ProposedAction,
  type SubTicket,
  type SubTicketDraft,
  type TicketStatus,
  type UrgencyLevel
} from '@arbio-station/voice-contracts';
import { findCorrelatedTicket, isTicketOpen } from './correlator.js';
import { buildAutoKbProposalFromTicket, draftKbUpdateFromTicket } from './kb-loop.js';
import { replayNextSituationEvent } from './replay.js';
import { TicketStore } from './store.js';
import {
  ActionNotFoundError,
  InvalidActionStateError,
  InvalidSubTicketTransitionError,
  KbDraftNotFoundError,
  KbQualityGateError,
  SLA_MINUTES_BY_URGENCY,
  SubTicketBlockedError,
  SubTicketNotFoundError,
  TICKET_LIMITS,
  TicketNotFoundError,
  URGENCY_RANK,
  type ActionDecisionResult,
  type ActionExecutor,
  type ApproveActionOptions,
  type GuestTicketQuery,
  type IngestResult,
  type KbProposalInput,
  type KbQualityChecker,
  type RejectActionOptions,
  type ResolveTicketOptions,
  type ResolveTicketResult,
  type SituationReplayOptions,
  type SituationReplayResult,
  type SituationTimelineEntry,
  type TicketEvent,
  type TicketListFilter,
  type TicketStoreOptions,
  type UpdateSubTicketInput,
  type UpdateSubTicketResult
} from './types.js';

export interface TicketServiceOptions {
  store?: TicketStore;
  dataDir?: string;
  storeOptions?: Omit<TicketStoreOptions, 'dataDir'>;
  actionExecutor?: ActionExecutor;
  kbQualityChecker?: KbQualityChecker;
  now?: () => Date;
  idGenerator?: (prefix: string) => string;
}

const CATEGORY_TITLES: Record<CaseCategory, string> = {
  access: 'Apartment access assistance',
  'heating-hot-water': 'Heating and hot water support',
  electricity: 'Electrical issue support',
  'water-leak': 'Water leak response',
  appliance: 'Appliance issue support',
  'internet-tv': 'Internet and TV support',
  cleanliness: 'Apartment cleanliness follow-up',
  supplies: 'Apartment supplies request',
  'noise-neighbours': 'Noise and building quiet hours follow-up',
  pests: 'Apartment comfort and inspection support',
  safety: 'Urgent safety support',
  booking: 'Reservation request',
  billing: 'Billing and stay inquiry',
  information: 'Stay information request',
  other: 'Guest support request'
};

const INITIAL_GUEST_STATUS_BY_CATEGORY: Record<CaseCategory, string> = {
  access: 'We have received your access report and our team is prioritizing getting you into the apartment.',
  'heating-hot-water': 'We have received your heating and hot water report and our team is coordinating a solution.',
  electricity: 'We have received your power issue report and our team is arranging a check.',
  'water-leak': 'We have received your water leak report and our team is arranging urgent assistance.',
  appliance: 'We have received your appliance report and our team is reviewing the next steps.',
  'internet-tv': 'We have received your internet and TV report and our team is investigating the connection.',
  cleanliness: 'Thank you for letting us know about the apartment condition. Our team is arranging follow-up.',
  supplies: 'We have received your supplies request and our team is coordinating delivery.',
  'noise-neighbours': 'We have received your noise report and our team is following up.',
  pests: 'We have received your report and our team is reviewing immediate options for your stay.',
  safety: 'We have received your urgent safety report and our team is responding immediately.',
  booking: 'We have received your booking request and our team is checking availability.',
  billing: 'We have received your billing inquiry and our team is reviewing it.',
  information: 'We have received your question and our team is preparing the details for you.',
  other: 'We have received your report and our support team is working on it.'
};

const SCOPE_RANK: Record<CaseScope, number> = {
  reservation: 0,
  unit: 1,
  building: 2,
  owner: 3,
  city: 4,
  supplier: 5,
  portfolio: 6
};

const NEVER_SAFE_AUTO_ACTION_TYPES: ReadonlySet<ActionType> = new Set<ActionType>([
  'approve-late-checkout',
  'reset-access-code',
  'relocate-guest',
  'block-calendar',
  'inform-owner',
  'dispatch-maintenance',
  'contact-vendor',
  'escalate-building-mgmt',
  'call-guest',
  'schedule-cleaning'
]);

const INTERNAL_TAG_RE = /\[category:[a-z-]+\]\s*/gi;
const EMAIL_REDACT_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const INTL_PHONE_REDACT_RE =
  /(?:\+|00)[1-9]\d{0,2}(?:[\s./-]*\(0\))?[\s./()-]*\d{1,4}[\s./()-]*\d{3,5}(?:[\s./()-]*\d{2,5})*/g;
const LOCAL_PHONE_REDACT_RE =
  /(?:\b0\d{1,4}[\s./-]\d{3,9}(?:[\s./-]\d{2,6})+\b|\b0\d{2,4}[\s./-]\d{4,9}\b|\(\s*0\d{1,4}\s*\)[\s./-]?\d{3,9}(?:[\s./-]\d{2,6})*\b|\b0\d{8,13}\b|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/g;
const EUR_QUOTE_REDACT_RE =
  /\b(?:quote|offer|surcharge|threshold)[^.!\n]{0,40}(?:€\s?\d[\d.,]*|\b\d[\d.,]*\s*(?:EUR\b|euros?\b|€))/gi;
const EUR_AMOUNT_REDACT_RE = /(?:€\s?\d[\d.,]*|\b\d[\d.,]*\s*(?:EUR\b|euros?\b|€))/gi;
const PERSONAL_TITLE_REDACT_RE =
  /\b(?:Frau|Herr|Mr\.?|Mrs\.?|Ms\.?|Dr\.?)(?:\s+(?:Dr\.?|Prof\.?))?\s+[A-ZÄÖÜ][a-zäöüß-]+/gu;

function clampIntakeActionRisk(action: ProposedAction, forceNoSafeAuto: boolean): ProposedAction {
  let risk: ActionRisk = action.risk;

  if (action.type === 'refund-review') {
    risk = 'human-only';
  } else if (NEVER_SAFE_AUTO_ACTION_TYPES.has(action.type) && risk === 'safe-auto') {
    risk = 'needs-approval';
  }

  if (forceNoSafeAuto && risk === 'safe-auto') {
    risk = 'needs-approval';
  }

  return risk === action.risk ? action : { ...action, risk };
}

function applyIntakePolicyFirewall(payload: CaseIntakePayload): CaseIntakePayload {
  const forceNoSafeAuto =
    payload.needsHumanTriage === true ||
    payload.conflictWarnings.length > 0 ||
    payload.case.urgency.level === 'P0' ||
    payload.case.urgency.level === 'P1';

  return {
    ...payload,
    case: {
      ...payload.case,
      proposedActions: payload.case.proposedActions.map((a) =>
        clampIntakeActionRisk(a, forceNoSafeAuto)
      )
    },
    subTicketDrafts: payload.subTicketDrafts.map((draft) => ({
      ...draft,
      proposedActions: draft.proposedActions.map((a) =>
        clampIntakeActionRisk(a, forceNoSafeAuto)
      )
    }))
  };
}

function defaultIdGenerator(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function clampText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function computeDueBy(urgency: UrgencyLevel, fromIso: string): string {
  const startMs = Date.parse(fromIso);
  const baseMs = Number.isNaN(startMs) ? Date.now() : startMs;
  return new Date(baseMs + SLA_MINUTES_BY_URGENCY[urgency] * 60_000).toISOString();
}

function sanitizeGuestText(text: string, maxLen = 500): string {
  const cleaned = text
    .replace(INTERNAL_TAG_RE, '')
    .replace(EMAIL_REDACT_RE, '[support-contact]')
    .replace(INTL_PHONE_REDACT_RE, '[phone-redacted]')
    .replace(LOCAL_PHONE_REDACT_RE, '[phone-redacted]')
    .replace(EUR_QUOTE_REDACT_RE, '[internal-review]')
    .replace(EUR_AMOUNT_REDACT_RE, '[amount-redacted]')
    .replace(PERSONAL_TITLE_REDACT_RE, '[property-contact]')
    .replace(/\s+/g, ' ')
    .trim();
  return clampText(cleaned || 'Our support team is actively working on your request.', maxLen);
}

function appendTimeline(ticket: ParentTicket, event: TicketEvent): void {
  ticket.timeline.push({
    ...event,
    text: clampText(event.text, 4_000)
  });
  if (ticket.timeline.length > TICKET_LIMITS.maxEventsPerTicket) {
    const first = ticket.timeline[0];
    if (first) {
      ticket.timeline = [first, ...ticket.timeline.slice(-(TICKET_LIMITS.maxEventsPerTicket - 1))];
    }
  }
}

function pushActionBounded(list: ProposedAction[], action: ProposedAction): boolean {
  if (list.some((existing) => existing.id === action.id)) return false;
  if (list.length < TICKET_LIMITS.maxProposedActions) {
    list.push(action);
    return true;
  }
  const replaceableIdx = list.findIndex((a) => a.status === 'expired' || a.status === 'rejected');
  if (replaceableIdx >= 0) {
    list[replaceableIdx] = action;
    return true;
  }
  return false;
}

function isSubTicketTerminal(subTicket: SubTicket): boolean {
  return subTicket.status === 'resolved' || subTicket.status === 'cancelled';
}

function getUnresolvedBlockerIds(ticket: ParentTicket, subTicket: SubTicket): string[] {
  const unresolved: string[] = [];
  for (const blockerId of subTicket.blockedByIds) {
    const blocker = ticket.subTickets.find((s) => s.id === blockerId);
    if (blocker && !isSubTicketTerminal(blocker)) {
      unresolved.push(blockerId);
    }
  }
  return unresolved;
}

function unblockDependentSubTickets(
  ticket: ParentTicket,
  resolvedSubTicket: SubTicket,
  actor: string,
  nowIso: string
): string[] {
  const unblockedIds: string[] = [];

  for (const sibling of ticket.subTickets) {
    if (sibling.id === resolvedSubTicket.id) continue;
    if (sibling.status !== 'blocked') continue;
    if (!sibling.blockedByIds.includes(resolvedSubTicket.id)) continue;

    const remainingBlockers = getUnresolvedBlockerIds(ticket, sibling);
    if (remainingBlockers.length === 0) {
      sibling.status = 'open';
      sibling.waitingOn = undefined;
      sibling.updatedAt = nowIso;
      if (sibling.notes.length < 50) {
        sibling.notes.push(
          clampText(
            `Automatically unblocked after ${resolvedSubTicket.team}/${resolvedSubTicket.key} was resolved.`,
            500
          )
        );
      }
      appendTimeline(ticket, {
        at: nowIso,
        actor: 'system',
        kind: 'note',
        text: `Auto-unblocked sub-ticket ${sibling.id} (${sibling.team}/${sibling.key}) after ${resolvedSubTicket.id} (${resolvedSubTicket.team}) was resolved by ${actor}.`,
        guestVisible: false
      });
      unblockedIds.push(sibling.id);
    }
  }

  return unblockedIds;
}

function checkAndNoteAllSubTicketsComplete(ticket: ParentTicket, nowIso: string): boolean {
  if (ticket.subTickets.length === 0) return false;
  const allComplete = ticket.subTickets.every(isSubTicketTerminal);
  if (allComplete && isTicketOpen(ticket)) {
    appendTimeline(ticket, {
      at: nowIso,
      actor: 'system',
      kind: 'note',
      text: 'All specialist sub-tickets are resolved or cancelled. Ready for Guest Communication to confirm with the guest and resolve the parent ticket.',
      guestVisible: false
    });
  }
  return allComplete;
}

function buildSubTicketsFromDrafts(
  parentTicketId: string,
  drafts: readonly SubTicketDraft[],
  existingSubTickets: readonly SubTicket[],
  nowIso: string,
  idGen: (prefix: string) => string
): SubTicket[] {
  const keyToSubTicket = new Map<string, { id: string; team: SubTicket['team']; terminal: boolean }>();
  for (const existing of existingSubTickets) {
    keyToSubTicket.set(existing.key, {
      id: existing.id,
      team: existing.team,
      terminal: isSubTicketTerminal(existing)
    });
  }

  const allocated = drafts.map((draft) => {
    const id = idGen('sub');
    keyToSubTicket.set(draft.key, { id, team: draft.team, terminal: false });
    return { id, draft };
  });

  const built: SubTicket[] = [];
  for (const { id, draft } of allocated) {
    const blockedByIds: string[] = [];
    let blockedByOwnerRelations = false;

    for (const blockerKey of draft.blockedByKeys) {
      const target = keyToSubTicket.get(blockerKey);
      if (!target || target.id === id) continue;
      if (!blockedByIds.includes(target.id) && blockedByIds.length < 10) {
        blockedByIds.push(target.id);
      }
      if (!target.terminal && target.team === 'owner-relations') {
        blockedByOwnerRelations = true;
      }
    }

    const hasUnresolvedBlocker = blockedByIds.some((blockerId) => {
      const target = [...keyToSubTicket.values()].find((entry) => entry.id === blockerId);
      return target !== undefined && !target.terminal;
    });

    const subTicket: SubTicket = {
      id,
      parentTicketId,
      key: draft.key,
      team: draft.team,
      title: clampText(draft.title, 500),
      summary: clampText(draft.summary, 4_000),
      ...(draft.suggestedOwner ? { owner: draft.suggestedOwner } : {}),
      ...(draft.ownerShiftStatus ? { ownerShiftStatus: draft.ownerShiftStatus } : {}),
      status: hasUnresolvedBlocker ? 'blocked' : 'open',
      urgency: draft.urgency,
      blockedByIds,
      ...(hasUnresolvedBlocker
        ? { waitingOn: blockedByOwnerRelations ? 'owner' : 'approval' }
        : {}),
      dueBy: computeDueBy(draft.urgency, nowIso),
      proposedActions: draft.proposedActions.slice(0, TICKET_LIMITS.maxProposedActions).map((a) => structuredClone(a)),
      evidenceRefs: draft.evidenceRefs.slice(0, 20),
      notes: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };

    built.push(subTicket);
  }

  return built;
}

export class TicketService {
  readonly store: TicketStore;
  private readonly actionExecutor?: ActionExecutor;
  private readonly kbQualityChecker?: KbQualityChecker;
  private readonly now: () => Date;
  private readonly idGen: (prefix: string) => string;

  constructor(options: TicketServiceOptions = {}) {
    this.store =
      options.store ??
      new TicketStore({
        ...(options.storeOptions ?? {}),
        ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {})
      });
    this.actionExecutor = options.actionExecutor;
    this.kbQualityChecker = options.kbQualityChecker;
    this.now = options.now ?? (() => new Date());
    this.idGen = options.idGenerator ?? defaultIdGenerator;
  }

  /**
   * Idempotent case intake: validates CaseIntakePayload, applies the direct intake policy firewall
   * so direct POST /api/cases and MCP arbio_submit_case can never bypass action risk clamps,
   * deduplicates by idempotencyKey, correlates against open tickets (same unit, same building, or
   * same city/supplier), or creates a new Guest Communication Parent Ticket with per-team Baby Tickets.
   */
  ingestCase(rawPayload: unknown): IngestResult {
    const parsedPayload = caseIntakePayloadSchema.parse(rawPayload);
    const payload = applyIntakePolicyFirewall(parsedPayload);

    // 1. Idempotency check
    const existingTicketId = this.store.getTicketIdByIdempotencyKey(payload.idempotencyKey);
    if (existingTicketId) {
      const existingTicket = this.store.getTicket(existingTicketId);
      if (existingTicket) {
        const existingCase =
          this.store.getCase(payload.case.id) ??
          (existingTicket.caseIds[0] ? this.store.getCase(existingTicket.caseIds[0]) : undefined) ??
          payload.case;
        return {
          ticket: existingTicket,
          case: existingCase,
          created: false,
          deduplicated: true,
          correlated: false
        };
      }
    }

    const nowIso = this.now().toISOString();
    const incomingBuildingId = payload.buildingOccupancy?.buildingId;

    return this.store.runTransaction(() => {
      const existingTickets = this.store.listTickets();
      const correlation = findCorrelatedTicket(
        existingTickets,
        payload.case,
        incomingBuildingId,
        { getCaseById: (id) => this.store.getCase(id) }
      );

      if (correlation) {
        return this.applyCorrelationUpdate(correlation.match, correlation.action, correlation.reason, payload, nowIso);
      }

      return this.createParentTicket(payload, nowIso);
    });
  }

  private createParentTicket(
    payload: ReturnType<typeof caseIntakePayloadSchema.parse>,
    nowIso: string
  ): IngestResult {
    const ticketId = this.idGen('tkt');
    const incomingCase = payload.case;
    const subTickets = buildSubTicketsFromDrafts(
      ticketId,
      payload.subTicketDrafts,
      [],
      nowIso,
      this.idGen
    ).slice(0, TICKET_LIMITS.maxSubTicketsPerTicket);

    const guestStatus = INITIAL_GUEST_STATUS_BY_CATEGORY[incomingCase.category];
    const safeTitle = clampText(`${CATEGORY_TITLES[incomingCase.category]} — ${incomingCase.city}`, 500);
    const dueBy = computeDueBy(incomingCase.urgency.level, nowIso);

    const provenanceSummary = payload.triageProvenance
      ? `engine=${payload.triageProvenance.engine} live=${payload.triageProvenance.live}`
      : 'engine=unspecified live=false';

    const internalSummary = payload.sourceSummary ?? incomingCase.summary;
    const createdEvent: TicketEvent = {
      at: nowIso,
      actor: 'arbio-station',
      kind: 'created',
      text: clampText(
        `[category:${incomingCase.category}] Created from case ${incomingCase.id} (unit ${incomingCase.unitId}, urgency ${incomingCase.urgency.level}, ${subTickets.length} sub-ticket(s), ${provenanceSummary}). ${internalSummary}`,
        4_000
      ),
      guestVisible: false
    };

    const guestAckEvent: TicketEvent = {
      at: nowIso,
      actor: 'arbio-station',
      kind: 'guest-update',
      text: guestStatus,
      guestVisible: true
    };

    const initialStatus: TicketStatus =
      payload.needsHumanTriage || subTickets.length === 0 ? 'new' : 'triaged';

    const ticket: ParentTicket = parentTicketSchema.parse({
      id: ticketId,
      title: safeTitle,
      caseIds: [incomingCase.id],
      unitId: incomingCase.unitId,
      ...(incomingCase.reservationId ? { reservationId: incomingCase.reservationId } : {}),
      city: incomingCase.city,
      scope: incomingCase.scope,
      // Parent Ticket ALWAYS belongs to Guest Communication ('guest-support').
      team: 'guest-support',
      status: initialStatus,
      urgency: structuredClone(incomingCase.urgency),
      dueBy,
      guestStatus,
      proposedActions: incomingCase.proposedActions
        .slice(0, TICKET_LIMITS.maxProposedActions)
        .map((a) => structuredClone(a)),
      linkedTicketIds: [],
      timeline: [createdEvent, guestAckEvent],
      subTickets,
      ...(payload.buildingOccupancy ? { buildingOccupancy: structuredClone(payload.buildingOccupancy) } : {}),
      conflictWarnings: payload.conflictWarnings.slice(0, 20).map((w) => structuredClone(w)),
      needsHumanTriage: payload.needsHumanTriage,
      ...(payload.triageProvenance ? { triageProvenance: structuredClone(payload.triageProvenance) } : {}),
      ...(payload.situationId ? { situationId: payload.situationId } : {}),
      replayedEventCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso
    });

    const updatedCase: GuestCase = guestCaseSchema.parse({
      ...incomingCase,
      ticketIds: incomingCase.ticketIds.includes(ticketId)
        ? incomingCase.ticketIds
        : [...incomingCase.ticketIds, ticketId].slice(0, 10),
      updatedAt: nowIso
    });

    const savedTicket = this.store.saveTicket(ticket);
    const savedCase = this.store.saveCase(updatedCase);
    this.store.setIdempotencyKey(payload.idempotencyKey, savedTicket.id);

    return {
      ticket: savedTicket,
      case: savedCase,
      created: true,
      deduplicated: false,
      correlated: false
    };
  }

  private applyCorrelationUpdate(
    matched: ParentTicket,
    action: 'update-unit' | 'widen-to-building' | 'widen-to-supplier',
    reason: string,
    payload: ReturnType<typeof caseIntakePayloadSchema.parse>,
    nowIso: string
  ): IngestResult {
    const ticket = structuredClone(matched);
    const incomingCase = payload.case;

    if (!ticket.caseIds.includes(incomingCase.id) && ticket.caseIds.length < 20) {
      ticket.caseIds.push(incomingCase.id);
    }

    // Merge building occupancy if provided
    if (payload.buildingOccupancy) {
      ticket.buildingOccupancy = structuredClone(payload.buildingOccupancy);
    }

    // Merge conflict warnings (deduplicated by ID)
    for (const warning of payload.conflictWarnings) {
      if (
        !ticket.conflictWarnings.some((w) => w.id === warning.id) &&
        ticket.conflictWarnings.length < 20
      ) {
        ticket.conflictWarnings.push(structuredClone(warning));
      }
    }

    if (payload.needsHumanTriage) {
      ticket.needsHumanTriage = true;
    }

    // Escalate urgency if incoming case is more severe
    if (URGENCY_RANK[incomingCase.urgency.level] < URGENCY_RANK[ticket.urgency.level]) {
      const prevLevel = ticket.urgency.level;
      ticket.urgency = structuredClone(incomingCase.urgency);
      ticket.dueBy = computeDueBy(ticket.urgency.level, nowIso);
      appendTimeline(ticket, {
        at: nowIso,
        actor: 'system',
        kind: 'urgency-changed',
        text: `Urgency raised from ${prevLevel} to ${ticket.urgency.level} after correlated case ${incomingCase.id}: ${incomingCase.urgency.reason}`,
        guestVisible: false
      });
    }

    // Merge new proposed actions from incoming case
    for (const incomingAction of incomingCase.proposedActions) {
      pushActionBounded(ticket.proposedActions, structuredClone(incomingAction));
    }

    // Merge new sub-ticket drafts that don't duplicate existing open sub-tickets by key or team
    const existingOpenKeys = new Set(
      ticket.subTickets.filter((s) => !isSubTicketTerminal(s)).map((s) => s.key)
    );
    const newDrafts = payload.subTicketDrafts.filter((d) => !existingOpenKeys.has(d.key));
    const addedPreExecutionGates: SubTicket[] = [];
    if (newDrafts.length > 0) {
      const builtNew = buildSubTicketsFromDrafts(
        ticket.id,
        newDrafts,
        ticket.subTickets,
        nowIso,
        this.idGen
      );
      for (let idx = 0; idx < builtNew.length; idx += 1) {
        const sub = builtNew[idx];
        const draft = newDrafts[idx];
        if (!sub || !draft) continue;
        if (ticket.subTickets.length < TICKET_LIMITS.maxSubTicketsPerTicket) {
          ticket.subTickets.push(sub);
          if (draft.requiredBeforeExecution) {
            addedPreExecutionGates.push(sub);
          }
        }
      }
    }

    if (action === 'update-unit') {
      appendTimeline(ticket, {
        at: nowIso,
        actor: 'arbio-station',
        kind: 'case-updated',
        text: `Linked follow-up case ${incomingCase.id} for unit ${incomingCase.unitId} (${reason}). ${incomingCase.summary}`,
        guestVisible: false
      });
    } else if (action === 'widen-to-building') {
      const prevScope = ticket.scope;
      if (SCOPE_RANK[ticket.scope] < SCOPE_RANK.building) {
        ticket.scope = 'building';
      }
      const buildingLabel =
        payload.buildingOccupancy?.buildingName ??
        payload.buildingOccupancy?.buildingId ??
        ticket.buildingOccupancy?.buildingId ??
        'same building';

      appendTimeline(ticket, {
        at: nowIso,
        actor: 'system',
        kind: 'scope-changed',
        text: `Widened scope from ${prevScope} to ${ticket.scope} (${buildingLabel}): linked second unit ${incomingCase.unitId} via case ${incomingCase.id}. ${reason}`,
        guestVisible: false
      });

      const hasBuildingMgmt = ticket.subTickets.some(
        (s) => s.team === 'building-management' && s.status !== 'cancelled'
      );
      if (!hasBuildingMgmt && ticket.subTickets.length < TICKET_LIMITS.maxSubTicketsPerTicket) {
        const escalateAction: ProposedAction = {
          id: this.idGen('act'),
          type: 'escalate-building-mgmt',
          team: 'building-management',
          risk: 'needs-approval',
          status: 'proposed',
          label: `Escalate building-wide ${incomingCase.category} issue to building management`,
          draft: clampText(
            `Multiple units (${ticket.unitId}, ${incomingCase.unitId}) in ${buildingLabel} are reporting ${incomingCase.category}. Please inspect shared building infrastructure urgently.`,
            4_000
          )
        };
        ticket.subTickets.push({
          id: this.idGen('sub'),
          parentTicketId: ticket.id,
          key: 'building-management',
          team: 'building-management',
          title: clampText(`Building-wide ${incomingCase.category} escalation (${buildingLabel})`, 500),
          summary: clampText(
            `Auto-spawned after second unit (${incomingCase.unitId}) in ${buildingLabel} reported matching ${incomingCase.category} issue alongside unit ${ticket.unitId}.`,
            4_000
          ),
          status: 'open',
          urgency: ticket.urgency.level,
          blockedByIds: [],
          dueBy: computeDueBy(ticket.urgency.level, nowIso),
          proposedActions: [escalateAction],
          evidenceRefs: [incomingCase.id, ticket.unitId, incomingCase.unitId],
          notes: [],
          createdAt: nowIso,
          updatedAt: nowIso
        });
      }
    } else if (action === 'widen-to-supplier') {
      const prevScope = ticket.scope;
      if (SCOPE_RANK[ticket.scope] < SCOPE_RANK.supplier) {
        ticket.scope = 'supplier';
      }

      appendTimeline(ticket, {
        at: nowIso,
        actor: 'system',
        kind: 'scope-changed',
        text: `Widened scope from ${prevScope} to ${ticket.scope} across ${ticket.city}: linked additional unit ${incomingCase.unitId} via case ${incomingCase.id}. ${reason}`,
        guestVisible: false
      });

      const hasVendor = ticket.subTickets.some(
        (s) => s.team === 'vendor' && s.status !== 'cancelled'
      );
      if (!hasVendor && ticket.subTickets.length < TICKET_LIMITS.maxSubTicketsPerTicket) {
        const contactVendorAction: ProposedAction = {
          id: this.idGen('act'),
          type: 'contact-vendor',
          team: 'vendor',
          risk: 'needs-approval',
          status: 'proposed',
          label: `Escalate multi-unit ${incomingCase.category} outage to external provider`,
          draft: clampText(
            `Multiple units in ${ticket.city} (${ticket.unitId}, ${incomingCase.unitId}) are experiencing ${incomingCase.category} disruption. Please confirm outage status and restoration ETA.`,
            4_000
          )
        };
        ticket.subTickets.push({
          id: this.idGen('sub'),
          parentTicketId: ticket.id,
          key: 'vendor',
          team: 'vendor',
          title: clampText(`Supplier/provider outage coordination in ${ticket.city}`, 500),
          summary: clampText(
            `Auto-spawned after multiple units in ${ticket.city} reported matching ${incomingCase.category} / supplier issue.`,
            4_000
          ),
          status: 'open',
          urgency: ticket.urgency.level,
          blockedByIds: [],
          dueBy: computeDueBy(ticket.urgency.level, nowIso),
          proposedActions: [contactVendorAction],
          evidenceRefs: [incomingCase.id, ticket.unitId, incomingCase.unitId],
          notes: [],
          createdAt: nowIso,
          updatedAt: nowIso
        });
      }
    }

    // Retroactively block non-terminal maintenance/vendor sibling sub-tickets whenever a correlated
    // follow-up introduces a pre-execution gate (e.g., owner-relations requiredBeforeExecution: true).
    if (addedPreExecutionGates.length > 0) {
      for (const gateSub of addedPreExecutionGates) {
        if (isSubTicketTerminal(gateSub)) continue;
        for (const sibling of ticket.subTickets) {
          if (sibling.id === gateSub.id) continue;
          if (sibling.team !== 'maintenance' && sibling.team !== 'vendor') continue;
          if (isSubTicketTerminal(sibling)) continue;

          const alreadyBlocked = sibling.blockedByIds.includes(gateSub.id);
          if (!alreadyBlocked && sibling.blockedByIds.length < 10) {
            sibling.blockedByIds.push(gateSub.id);
          }

          if (
            sibling.status === 'open' ||
            sibling.status === 'assigned' ||
            sibling.status === 'in-progress' ||
            sibling.status === 'waiting'
          ) {
            const prevStatus = sibling.status;
            sibling.status = 'blocked';
            sibling.waitingOn = 'owner';
            sibling.updatedAt = nowIso;
            if (sibling.notes.length < 50) {
              sibling.notes.push(
                clampText(
                  `Retroactively blocked pending ${gateSub.team}/${gateSub.key} (${gateSub.id}) pre-execution approval.`,
                  500
                )
              );
            }
            appendTimeline(ticket, {
              at: nowIso,
              actor: 'system',
              kind: 'status',
              text: `Retroactively blocked sub-ticket ${sibling.id} (${sibling.team}/${sibling.key}) from ${prevStatus} -> blocked pending ${gateSub.id} (${gateSub.team}/${gateSub.key}).`,
              guestVisible: false
            });
          } else if (!alreadyBlocked) {
            sibling.waitingOn = 'owner';
            sibling.updatedAt = nowIso;
          }
        }
      }
    }

    // Enforce no-safe-auto invariant across the entire ticket whenever correlation raises urgency
    // to P0/P1, adds conflict warnings, or locks needsHumanTriage.
    if (
      ticket.needsHumanTriage ||
      ticket.conflictWarnings.length > 0 ||
      ticket.urgency.level === 'P0' ||
      ticket.urgency.level === 'P1'
    ) {
      ticket.proposedActions = ticket.proposedActions.map((a) => clampIntakeActionRisk(a, true));
      for (const sub of ticket.subTickets) {
        sub.proposedActions = sub.proposedActions.map((a) => clampIntakeActionRisk(a, true));
      }
    }

    ticket.updatedAt = nowIso;

    const updatedCase: GuestCase = guestCaseSchema.parse({
      ...incomingCase,
      ticketIds: incomingCase.ticketIds.includes(ticket.id)
        ? incomingCase.ticketIds
        : [...incomingCase.ticketIds, ticket.id].slice(0, 10),
      updatedAt: nowIso
    });

    const savedTicket = this.store.saveTicket(ticket);
    const savedCase = this.store.saveCase(updatedCase);
    this.store.setIdempotencyKey(payload.idempotencyKey, savedTicket.id);

    return {
      ticket: savedTicket,
      case: savedCase,
      created: false,
      deduplicated: false,
      correlated: true,
      correlationAction: action
    };
  }

  private locateAction(
    ticket: ParentTicket,
    actionId: string,
    subTicketId?: string
  ): { action: ProposedAction; subTicket?: SubTicket } {
    if (subTicketId) {
      const subTicket = ticket.subTickets.find((s) => s.id === subTicketId);
      if (!subTicket) throw new SubTicketNotFoundError(ticket.id, subTicketId);
      const action = subTicket.proposedActions.find((a) => a.id === actionId);
      if (!action) throw new ActionNotFoundError(ticket.id, actionId);
      return { action, subTicket };
    }

    // Search Baby Tickets first so approval actions living on specialist sub-tickets
    // automatically bind their subTicket context (enabling auto-unblocking without passing subTicketId).
    for (const subTicket of ticket.subTickets) {
      const action = subTicket.proposedActions.find((a) => a.id === actionId);
      if (action) return { action, subTicket };
    }

    const parentAction = ticket.proposedActions.find((a) => a.id === actionId);
    if (parentAction) return { action: parentAction };

    throw new ActionNotFoundError(ticket.id, actionId);
  }

  /**
   * Human-in-the-loop one-click approval for a ProposedAction on a Parent Ticket or Baby Ticket.
   * Transitions `proposed -> approved -> executed`, applies optional `editedDraft`,
   * emits guest-visible updates for guest-facing actions, and automatically unblocks downstream
   * Baby Tickets when an `owner-relations` `inform-owner` approval action completes.
   */
  approveAction(
    ticketId: string,
    actionId: string,
    options: ApproveActionOptions
  ): ActionDecisionResult {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const { action, subTicket } = this.locateAction(ticket, actionId, options.subTicketId);

    if (action.status === 'executed' || action.status === 'rejected' || action.status === 'expired') {
      throw new InvalidActionStateError(action.id, action.status);
    }

    // Hard policy guard: human-only actions (such as refund-review) must NEVER run through automated 1-click execution.
    if (action.risk === 'human-only' || action.type === 'refund-review') {
      const err = new InvalidActionStateError(action.id, 'human-only');
      err.message = `Action ${action.id} (${action.type}) has risk "human-only" and cannot be executed via automated one-click approval; staff must handle it manually outside automated execution.`;
      throw err;
    }

    // Hard blocking guard: staff cannot bypass owner-relations / pre-execution blockers by approving a blocked Baby Ticket's action.
    if (subTicket) {
      const unresolvedBlockers = getUnresolvedBlockerIds(ticket, subTicket);
      if (subTicket.status === 'blocked' || unresolvedBlockers.length > 0) {
        const blockerIds =
          unresolvedBlockers.length > 0
            ? unresolvedBlockers
            : subTicket.blockedByIds.length > 0
              ? subTicket.blockedByIds
              : ['blocked'];
        throw new SubTicketBlockedError(subTicket.id, blockerIds);
      }
    }

    const nowIso = options.at ?? this.now().toISOString();
    let draftEdited = false;

    if (options.editedDraft !== undefined) {
      const trimmedDraft = options.editedDraft.trim();
      if (trimmedDraft.length > 0) {
        action.draft = clampText(trimmedDraft, 4_000);
        draftEdited = true;
      }
    }

    // Step 1: proposed -> approved
    action.status = 'approved';
    action.approvedBy = clampText(options.actor, 120);
    action.decidedAt = nowIso;

    // Step 2: approved -> executed (honest provenance on simulated local dispatch vs custom executor)
    const executor = options.actionExecutor ?? this.actionExecutor;
    let live = false;
    let executionDetail = 'Simulated local dispatch (no live external channel configured)';

    if (executor) {
      const execResult = executor({
        ticket: structuredClone(ticket),
        subTicket: subTicket ? structuredClone(subTicket) : undefined,
        action: structuredClone(action),
        actor: options.actor,
        at: nowIso
      });
      if (execResult.executed) {
        action.status = 'executed';
      }
      live = execResult.live;
      executionDetail = execResult.detail;
    } else {
      action.status = 'executed';
    }

    const scopeNote = subTicket ? ` on sub-ticket ${subTicket.team}/${subTicket.key}` : '';
    const editNote = draftEdited ? ' (draft edited by operator)' : '';
    appendTimeline(ticket, {
      at: nowIso,
      actor: clampText(options.actor, 120),
      kind: 'action',
      text: `Approved & ${action.status} action [${action.type}] "${action.label}"${scopeNote}${editNote}. ${executionDetail} (live=${live}).`,
      guestVisible: false
    });

    // Guest-facing actions sanitize guestMessage BEFORE updating guestStatus and appending a guestVisible: true event
    if (
      action.status === 'executed' &&
      (action.type === 'message-guest' || action.type === 'relocate-guest')
    ) {
      const rawGuestMessage = action.draft ?? action.label;
      const sanitizedTimelineMessage = sanitizeGuestText(rawGuestMessage, 4_000);
      ticket.guestStatus = clampText(sanitizedTimelineMessage, 500);
      appendTimeline(ticket, {
        at: nowIso,
        actor: clampText(options.actor, 120),
        kind: 'guest-update',
        text: sanitizedTimelineMessage,
        guestVisible: true
      });
    }

    // Auto-unblocking when an owner-relations approval action completes
    let unblockedSubTicketIds: string[] = [];
    if (
      subTicket &&
      action.status === 'executed' &&
      subTicket.team === 'owner-relations' &&
      action.type === 'inform-owner'
    ) {
      subTicket.status = 'resolved';
      subTicket.waitingOn = undefined;
      subTicket.updatedAt = nowIso;
      if (subTicket.notes.length < 50) {
        subTicket.notes.push(
          clampText(`Owner approval action "${action.label}" executed by ${options.actor}.`, 500)
        );
      }
      unblockedSubTicketIds = unblockDependentSubTickets(ticket, subTicket, options.actor, nowIso);
      checkAndNoteAllSubTicketsComplete(ticket, nowIso);
    } else if (subTicket) {
      subTicket.updatedAt = nowIso;
    }

    if (ticket.status === 'new' || ticket.status === 'triaged') {
      ticket.status = 'in-progress';
    }

    ticket.updatedAt = nowIso;
    const savedTicket = this.store.saveTicket(ticket);

    // Retrieve cloned references from saved ticket
    const savedSubTicket = subTicket
      ? savedTicket.subTickets.find((s) => s.id === subTicket.id)
      : undefined;
    const savedAction = savedSubTicket
      ? savedSubTicket.proposedActions.find((a) => a.id === action.id)!
      : savedTicket.proposedActions.find((a) => a.id === action.id)!;

    return {
      ticket: savedTicket,
      action: savedAction,
      ...(savedSubTicket ? { subTicket: savedSubTicket } : {}),
      unblockedSubTicketIds,
      live,
      executionDetail
    };
  }

  /**
   * Human-in-the-loop rejection of a ProposedAction on a Parent Ticket or Baby Ticket.
   */
  rejectAction(
    ticketId: string,
    actionId: string,
    options: RejectActionOptions
  ): ActionDecisionResult {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const { action, subTicket } = this.locateAction(ticket, actionId, options.subTicketId);

    if (action.status === 'executed' || action.status === 'rejected') {
      throw new InvalidActionStateError(action.id, action.status);
    }

    const nowIso = options.at ?? this.now().toISOString();
    action.status = 'rejected';
    action.approvedBy = clampText(options.actor, 120);
    action.decidedAt = nowIso;

    const scopeNote = subTicket ? ` on sub-ticket ${subTicket.team}/${subTicket.key}` : '';
    const reasonNote = options.reason ? ` Reason: ${options.reason}` : '';
    appendTimeline(ticket, {
      at: nowIso,
      actor: clampText(options.actor, 120),
      kind: 'action',
      text: `Rejected action [${action.type}] "${action.label}"${scopeNote}.${reasonNote}`,
      guestVisible: false
    });

    if (subTicket) {
      subTicket.updatedAt = nowIso;
    }
    ticket.updatedAt = nowIso;

    const savedTicket = this.store.saveTicket(ticket);
    const savedSubTicket = subTicket
      ? savedTicket.subTickets.find((s) => s.id === subTicket.id)
      : undefined;
    const savedAction = savedSubTicket
      ? savedSubTicket.proposedActions.find((a) => a.id === action.id)!
      : savedTicket.proposedActions.find((a) => a.id === action.id)!;

    return {
      ticket: savedTicket,
      action: savedAction,
      ...(savedSubTicket ? { subTicket: savedSubTicket } : {}),
      unblockedSubTicketIds: [],
      live: false
    };
  }

  /**
   * Updates ownership, status, waitingOn, or notes on a specialist Baby Ticket.
   * Enforces blocker guards unless `forceUnblock: true`, auto-unblocks downstream siblings
   * on resolution, and notifies Guest Comm when all Baby Tickets complete.
   */
  updateSubTicket(
    ticketId: string,
    subTicketId: string,
    input: UpdateSubTicketInput
  ): UpdateSubTicketResult {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const subTicket = ticket.subTickets.find((s) => s.id === subTicketId);
    if (!subTicket) throw new SubTicketNotFoundError(ticketId, subTicketId);

    const nowIso = input.at ?? this.now().toISOString();
    const prevStatus = subTicket.status;
    let statusChanged = false;

    if (input.status !== undefined && input.status !== prevStatus) {
      const target = input.status;

      // Disallow moving directly from cancelled to active work without reopening
      if (prevStatus === 'cancelled' && target !== 'open') {
        throw new InvalidSubTicketTransitionError(subTicket.id, prevStatus, target);
      }

      // Enforce unresolved blockers when leaving 'blocked' state (unless forceUnblock: true)
      const unresolvedBlockers = getUnresolvedBlockerIds(ticket, subTicket);
      if (
        prevStatus === 'blocked' &&
        target !== 'blocked' &&
        target !== 'cancelled' &&
        unresolvedBlockers.length > 0 &&
        !input.forceUnblock
      ) {
        throw new SubTicketBlockedError(subTicket.id, unresolvedBlockers);
      }

      if (prevStatus === 'blocked' && unresolvedBlockers.length > 0 && input.forceUnblock) {
        subTicket.waitingOn = undefined;
        appendTimeline(ticket, {
          at: nowIso,
          actor: clampText(input.actor, 120),
          kind: 'status',
          text: `Operator force-unblocked sub-ticket ${subTicket.id} (${subTicket.team}/${subTicket.key}) from blocked -> ${target}, overriding unresolved blocker(s): ${unresolvedBlockers.join(', ')}.`,
          guestVisible: false
        });
      } else {
        appendTimeline(ticket, {
          at: nowIso,
          actor: clampText(input.actor, 120),
          kind: 'status',
          text: `Sub-ticket ${subTicket.id} (${subTicket.team}/${subTicket.key}) transitioned ${prevStatus} -> ${target}.`,
          guestVisible: false
        });
      }

      subTicket.status = target;
      statusChanged = true;

      if (target === 'resolved' || target === 'cancelled') {
        subTicket.waitingOn = undefined;
      }
    }

    if (input.owner !== undefined) {
      subTicket.owner = clampText(input.owner, 120);
      if (input.status === undefined && subTicket.status === 'open' && subTicket.owner.length > 0) {
        subTicket.status = 'assigned';
      }
    }

    if (input.waitingOn !== undefined) {
      subTicket.waitingOn = input.waitingOn === null ? undefined : input.waitingOn;
    }

    if (input.note !== undefined && input.note.trim().length > 0) {
      const trimmedNote = clampText(input.note, 500);
      if (subTicket.notes.length >= 50) {
        subTicket.notes = [...subTicket.notes.slice(-49), trimmedNote];
      } else {
        subTicket.notes.push(trimmedNote);
      }
      appendTimeline(ticket, {
        at: nowIso,
        actor: clampText(input.actor, 120),
        kind: 'note',
        text: `[${subTicket.team}/${subTicket.key}] ${trimmedNote}`,
        guestVisible: false
      });
    }

    let unblockedSubTicketIds: string[] = [];
    if (statusChanged && subTicket.status === 'resolved') {
      unblockedSubTicketIds = unblockDependentSubTickets(ticket, subTicket, input.actor, nowIso);
    }

    const allSubTicketsComplete = statusChanged && isSubTicketTerminal(subTicket)
      ? checkAndNoteAllSubTicketsComplete(ticket, nowIso)
      : ticket.subTickets.length > 0 && ticket.subTickets.every(isSubTicketTerminal);

    subTicket.updatedAt = nowIso;
    ticket.updatedAt = nowIso;

    const savedTicket = this.store.saveTicket(ticket);
    const savedSubTicket = savedTicket.subTickets.find((s) => s.id === subTicket.id)!;

    return {
      ticket: savedTicket,
      subTicket: savedSubTicket,
      unblockedSubTicketIds,
      allSubTicketsComplete
    };
  }

  /**
   * Resolves (or closes) a Parent Ticket, posts a guest-visible resolution update,
   * and optionally drafts a human-gated `KbUpdateDraft` (always `'pending-approval'`).
   */
  async resolveTicket(
    ticketId: string,
    options: ResolveTicketOptions
  ): Promise<ResolveTicketResult> {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const nowIso = options.at ?? this.now().toISOString();
    const targetStatus = options.status ?? 'resolved';
    const prevStatus = ticket.status;

    ticket.status = targetStatus;
    ticket.waitingOn = undefined;

    const sanitizedGuestTimelineMessage = sanitizeGuestText(
      options.guestMessage ??
        'Your issue has been resolved. Please let us know if you need anything else during your stay.',
      4_000
    );
    ticket.guestStatus = clampText(sanitizedGuestTimelineMessage, 500);

    appendTimeline(ticket, {
      at: nowIso,
      actor: clampText(options.actor, 120),
      kind: 'status',
      text: clampText(
        `Ticket transitioned ${prevStatus} -> ${targetStatus}.${options.resolutionSummary ? ` Summary: ${options.resolutionSummary}` : ''}`,
        4_000
      ),
      guestVisible: false
    });

    appendTimeline(ticket, {
      at: nowIso,
      actor: clampText(options.actor, 120),
      kind: 'guest-update',
      text: sanitizedGuestTimelineMessage,
      guestVisible: true
    });

    ticket.updatedAt = nowIso;

    let kbDraft: KbUpdateDraft | undefined;
    const kbProposal =
      options.kbProposal ??
      (options.autoDraftKb
        ? buildAutoKbProposalFromTicket(ticket, options.resolutionSummary)
        : undefined);

    if (kbProposal) {
      kbDraft = await draftKbUpdateFromTicket(
        ticket,
        kbProposal,
        options.qualityChecker ?? this.kbQualityChecker,
        {
          now: () => new Date(nowIso),
          idGenerator: this.idGen
        }
      );
    }

    const result = this.store.runTransaction(() => {
      const savedTicket = this.store.saveTicket(ticket);
      const savedDraft = kbDraft ? this.store.saveKbDraft(kbDraft) : undefined;
      return { ticket: savedTicket, ...(savedDraft ? { kbDraft: savedDraft } : {}) };
    });

    return result;
  }

  /**
   * Replays a late-breaking situation event onto a stored Parent Ticket and persists the update.
   */
  replaySituationEvent(
    ticketId: string,
    situationEventText: string | SituationTimelineEntry,
    options: SituationReplayOptions = {}
  ): SituationReplayResult {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const replayed = replayNextSituationEvent(ticket, situationEventText, {
      ...options,
      idGenerator: options.idGenerator ?? this.idGen
    });

    const saved = this.store.saveTicket(replayed.ticket);
    return {
      ticket: saved,
      event: replayed.event,
      mutations: replayed.mutations
    };
  }

  /**
   * Strict guest-safe projection of Parent Tickets.
   * SECURITY INVARIANT: ONLY `guestVisible === true` timeline events are included.
   * NEVER exposes Baby Tickets, internal notes, owner details, conflict warnings,
   * building occupancy internals, or cost quotes.
   */
  getGuestTicketViews(query: GuestTicketQuery = {}): GuestTicketStatusView[] {
    const tickets = this.store.listTickets().filter((ticket) => {
      if (query.ticketId && ticket.id !== query.ticketId) return false;
      if (query.reservationId && ticket.reservationId !== query.reservationId) return false;
      if (query.unitId && ticket.unitId !== query.unitId) return false;
      return true;
    });

    tickets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return tickets.map((ticket) => {
      const visibleEvents = ticket.timeline
        .filter((event) => event.guestVisible === true)
        .slice(-50)
        .map((event) => ({
          at: event.at,
          actor: event.actor,
          kind: event.kind,
          text: sanitizeGuestText(event.text, 4_000),
          guestVisible: true as const
        }));

      const view: GuestTicketStatusView = {
        ticketId: ticket.id,
        title: sanitizeGuestText(ticket.title),
        status: ticket.status,
        urgencyLevel: ticket.urgency.level,
        guestStatus: sanitizeGuestText(ticket.guestStatus),
        updatedAt: ticket.updatedAt,
        ...(ticket.dueBy ? { dueBy: ticket.dueBy } : {}),
        visibleEvents
      };

      return guestTicketStatusViewSchema.parse(view);
    });
  }

  listTickets(filter: TicketListFilter = {}): ParentTicket[] {
    const statusSet = filter.status
      ? new Set(Array.isArray(filter.status) ? filter.status : [filter.status])
      : undefined;
    const urgencySet = filter.urgency
      ? new Set(Array.isArray(filter.urgency) ? filter.urgency : [filter.urgency])
      : undefined;
    const normalizedCity = filter.city?.trim().toLowerCase();

    return this.store
      .listTickets()
      .filter((ticket) => {
        if (filter.openOnly && !isTicketOpen(ticket)) return false;
        if (statusSet && !statusSet.has(ticket.status)) return false;
        if (filter.team && ticket.team !== filter.team) return false;
        if (
          filter.subTicketTeam &&
          !ticket.subTickets.some((s) => s.team === filter.subTicketTeam)
        ) {
          return false;
        }
        if (urgencySet && !urgencySet.has(ticket.urgency.level)) return false;
        if (filter.unitId && ticket.unitId !== filter.unitId) return false;
        if (filter.buildingId && ticket.buildingOccupancy?.buildingId !== filter.buildingId) {
          return false;
        }
        if (normalizedCity && ticket.city.trim().toLowerCase() !== normalizedCity) return false;
        if (filter.reservationId && ticket.reservationId !== filter.reservationId) return false;
        if (filter.situationId && ticket.situationId !== filter.situationId) return false;
        if (
          filter.needsHumanTriage !== undefined &&
          ticket.needsHumanTriage !== filter.needsHumanTriage
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const rankDiff = URGENCY_RANK[a.urgency.level] - URGENCY_RANK[b.urgency.level];
        if (rankDiff !== 0) return rankDiff;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }

  getTicket(id: string): ParentTicket | undefined {
    return this.store.getTicket(id);
  }

  getCase(id: string): GuestCase | undefined {
    return this.store.getCase(id);
  }

  listCases(filter: { unitId?: string; reservationId?: string; ticketId?: string } = {}): GuestCase[] {
    return this.store
      .listCases()
      .filter((c) => {
        if (filter.unitId && c.unitId !== filter.unitId) return false;
        if (filter.reservationId && c.reservationId !== filter.reservationId) return false;
        if (filter.ticketId && !c.ticketIds.includes(filter.ticketId)) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createKbDraft(
    ticketId: string,
    input: KbProposalInput,
    qualityChecker?: KbQualityChecker
  ): Promise<KbUpdateDraft> {
    const ticket = this.store.getTicket(ticketId);
    if (!ticket) throw new TicketNotFoundError(ticketId);

    const draft = await draftKbUpdateFromTicket(
      ticket,
      input,
      qualityChecker ?? this.kbQualityChecker,
      { now: this.now, idGenerator: this.idGen }
    );
    return this.store.saveKbDraft(draft);
  }

  listKbDrafts(status?: KbUpdateDraft['status']): KbUpdateDraft[] {
    return this.store
      .listKbDrafts()
      .filter((d) => (status ? d.status === status : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getKbDraft(id: string): KbUpdateDraft | undefined {
    return this.store.getKbDraft(id);
  }

  approveKbDraft(
    id: string,
    actor: string,
    options: { at?: string; forceAllowNonPiiGateFailure?: boolean } = {}
  ): KbUpdateDraft {
    const draft = this.store.getKbDraft(id);
    if (!draft) throw new KbDraftNotFoundError(id);

    if (draft.status !== 'pending-approval') {
      throw new InvalidActionStateError(draft.id, draft.status);
    }

    // Hard PII safety invariant: drafts with PII/secrets can NEVER be approved as-is.
    if (!draft.qualityGate.piiClean) {
      throw new KbQualityGateError(
        `Cannot approve KB draft ${draft.id}: PII/secret gate failed (${draft.qualityGate.notes.join(' ')})`
      );
    }

    if (!draft.qualityGate.passed && !options.forceAllowNonPiiGateFailure) {
      throw new KbQualityGateError(
        `Cannot approve KB draft ${draft.id}: quality gate failed (${draft.qualityGate.notes.join(' ')})`
      );
    }

    const nowIso = options.at ?? this.now().toISOString();
    draft.status = 'approved';
    draft.approvedBy = clampText(actor, 120);
    draft.decidedAt = nowIso;

    return this.store.saveKbDraft(draft);
  }

  rejectKbDraft(
    id: string,
    actor: string,
    reason?: string,
    options: { at?: string } = {}
  ): KbUpdateDraft {
    const draft = this.store.getKbDraft(id);
    if (!draft) throw new KbDraftNotFoundError(id);

    if (draft.status !== 'pending-approval') {
      throw new InvalidActionStateError(draft.id, draft.status);
    }

    const nowIso = options.at ?? this.now().toISOString();
    draft.status = 'rejected';
    draft.approvedBy = clampText(actor, 120);
    draft.decidedAt = nowIso;

    if (reason && reason.trim().length > 0 && draft.qualityGate.notes.length < 10) {
      draft.qualityGate.notes.push(clampText(`Rejected by ${actor}: ${reason.trim()}`, 500));
    }

    return this.store.saveKbDraft(draft);
  }
}

export function createTicketService(options: TicketServiceOptions = {}): TicketService {
  return new TicketService(options);
}
