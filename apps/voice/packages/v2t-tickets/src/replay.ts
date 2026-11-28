import { randomUUID } from 'node:crypto';
import {
  parentTicketSchema,
  type CaseScope,
  type ParentTicket,
  type ProposedAction,
  type SubTicket,
  type Team,
  type UrgencyLevel,
  type UrgencyModifier
} from '@arbio-station/voice-contracts';
import {
  SLA_MINUTES_BY_URGENCY,
  TICKET_LIMITS,
  URGENCY_RANK,
  type SituationReplayOptions,
  type SituationReplayResult,
  type SituationTimelineEntry,
  type TicketEvent
} from './types.js';

const SCOPE_ORDER: readonly CaseScope[] = [
  'reservation',
  'unit',
  'building',
  'owner',
  'city',
  'supplier',
  'portfolio'
];

const BOILER_OR_QUOTE_RE =
  /\b(boiler|quote|4[,.]380|replacement|ignition\s*electrode|no\s*safe\s*temporary\s*fix|weekend\s*surcharge|180\s*eur)\b/i;

const BUILDING_WIDEN_RE =
  /\b(second\s*flat|balcony\s*21|studio\s*11|another\s*unit|same\s*front\s*building|central\s*heating|building\s*management)\b/i;

const BOOKING_CONFLICT_RE =
  /\b(booked|no\s*longer\s*free|new\s*(?:airbnb|expedia|booking)|expedia\s*booking)\b/i;
const AIRBNB_BOOKING_FALLBACK_RE = /\bairbnb\b/i;
const AIRBNB_NON_BOOKING_RE = /\b(review|open\s+a\s+case|dispute)\b/i;

const LOCKOUT_OR_BATTERY_RE =
  /\b(battery\s*(?:critical|dead|low)|smart\s*lock.*battery|battery.*5%|dead\s*lock|locked\s*out|lock\s*not\s*reachable|blinks?\s*red|door\s*(?:of\s*the\s*apartment\s*)?does\s*not\s*open|standing\s*(?:outside|in\s*the\s*staircase)|code\s*for\s*the\s*house\s*door\s*does\s*not\s*work)\b|\b(battery|dead)\b/i;

const PEST_OR_OWNER_RE =
  /\b(pest|bed\s*bugs?|bedbug|schädlings|mattress\s*seam|nobody\s*enters|owner)\b/i;

const SUPPLIER_OUTAGE_RE =
  /\b(fiber\s*outage|provider'?s\s*status\s*page|isp\s*outage|area\s*outage)\b/i;

const REFUND_REQUEST_RE =
  /\b(money\s*back|refund|compensation|pay\s*for\s*it|40%|148\s*eur)\b/i;

const RELOCATION_REQUEST_RE =
  /\b(hotel\s*for\s*tonight|move\s*to\s*another\s*apartment|no\s*safe\s*temporary\s*fix|will\s*not\s*stay\s*another\s*night)\b/i;

const SAFETY_ALARM_RE = /\b(smoke\s*(?:detector|alarm)|rauchmelder|gas\s*smell)\b/i;

const OPERATIONAL_EXECUTION_TEAMS: ReadonlySet<Team> = new Set<Team>([
  'maintenance',
  'cleaning',
  'vendor',
  'local-ops',
  'property-management'
]);

function defaultIdGenerator(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function clampText(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function computeDueBy(urgency: UrgencyLevel, fromIso: string): string {
  const baseMs = Date.parse(fromIso);
  const startMs = Number.isNaN(baseMs) ? Date.now() : baseMs;
  const minutes = SLA_MINUTES_BY_URGENCY[urgency];
  return new Date(startMs + minutes * 60_000).toISOString();
}

function raiseUrgencyOneStep(current: UrgencyLevel): UrgencyLevel {
  if (current === 'P3') return 'P1';
  if (current === 'P2') return 'P1';
  if (current === 'P1') return 'P0';
  return 'P0';
}

function addModifier(ticket: ParentTicket, modifier: UrgencyModifier): void {
  if (!ticket.urgency.modifiers.includes(modifier) && ticket.urgency.modifiers.length < 12) {
    ticket.urgency.modifiers.push(modifier);
  }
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

function hasActiveAction(
  ticket: ParentTicket,
  type: ProposedAction['type'],
  team?: Team
): boolean {
  const matches = (a: ProposedAction): boolean =>
    a.type === type &&
    (a.status === 'proposed' || a.status === 'approved') &&
    (team === undefined || a.team === team);
  if (ticket.proposedActions.some(matches)) return true;
  return ticket.subTickets.some((s) => s.proposedActions.some(matches));
}

function ensureSubTicket(
  ticket: ParentTicket,
  spec: {
    key: string;
    team: Team;
    title: string;
    summary: string;
    urgency: UrgencyLevel;
    action?: ProposedAction;
    evidenceRef: string;
    at: string;
    idGenerator: (prefix: string) => string;
  }
): { subTicket: SubTicket; created: boolean } {
  const existing = ticket.subTickets.find(
    (s) => s.team === spec.team && s.status !== 'cancelled'
  );
  if (existing) {
    if (existing.status === 'resolved') {
      existing.status = 'open';
    }
    if (spec.action && !existing.proposedActions.some((a) => a.type === spec.action!.type && (a.status === 'proposed' || a.status === 'approved'))) {
      pushActionBounded(existing.proposedActions, spec.action);
    }
    if (URGENCY_RANK[spec.urgency] < URGENCY_RANK[existing.urgency]) {
      existing.urgency = spec.urgency;
      existing.dueBy = computeDueBy(spec.urgency, spec.at);
    }
    existing.updatedAt = spec.at;
    return { subTicket: existing, created: false };
  }

  const created: SubTicket = {
    id: spec.idGenerator('sub'),
    parentTicketId: ticket.id,
    key: spec.key,
    team: spec.team,
    title: clampText(spec.title, 500),
    summary: clampText(spec.summary, 4_000),
    status: 'open',
    urgency: spec.urgency,
    blockedByIds: [],
    dueBy: computeDueBy(spec.urgency, spec.at),
    proposedActions: spec.action ? [spec.action] : [],
    evidenceRefs: [clampText(spec.evidenceRef, 500)],
    notes: [],
    createdAt: spec.at,
    updatedAt: spec.at
  };

  if (ticket.subTickets.length < TICKET_LIMITS.maxSubTicketsPerTicket) {
    ticket.subTickets.push(created);
  }
  return { subTicket: created, created: true };
}

function isNarrowerScope(current: CaseScope, target: CaseScope): boolean {
  return SCOPE_ORDER.indexOf(current) < SCOPE_ORDER.indexOf(target);
}

/**
 * Replays a late-breaking operational situation event (from `situations.json` `whatCanStillHappen`)
 * onto a Parent Ticket: appends an internal timeline event, increments `replayedEventCount`,
 * and applies domain mutations (escalation, scope widening, expiring stale relocations,
 * owner-relations blocking, calendar blocking, etc.).
 *
 * Returns a validated new ParentTicket clone (never mutates the input reference in place).
 */
export function replayNextSituationEvent(
  ticket: ParentTicket,
  situationEventText: string | SituationTimelineEntry,
  options: SituationReplayOptions = {}
): SituationReplayResult {
  const next = structuredClone(ticket);
  const idGen = options.idGenerator ?? defaultIdGenerator;

  const rawEntry: SituationTimelineEntry =
    typeof situationEventText === 'string'
      ? { text: situationEventText }
      : situationEventText;

  const text = rawEntry.text.trim();
  const at = options.at ?? rawEntry.at ?? new Date().toISOString();
  const actor =
    options.actor ??
    (rawEntry.by ? `replay:${rawEntry.by}` : 'system');
  const kindPrefix = options.kind ?? rawEntry.kind;
  const formattedText = kindPrefix ? `[${kindPrefix}] ${text}` : text;

  const addedEvent: TicketEvent = {
    at,
    actor: clampText(actor, 120),
    kind: 'note',
    text: clampText(formattedText, 4_000),
    guestVisible: false
  };

  appendTimeline(next, addedEvent);
  next.replayedEventCount = (next.replayedEventCount ?? 0) + 1;

  const mutations: string[] = [];

  const applyUrgencyChange = (targetLevel: UrgencyLevel, reason: string): void => {
    if (URGENCY_RANK[targetLevel] < URGENCY_RANK[next.urgency.level]) {
      const prevLevel = next.urgency.level;
      next.urgency.level = targetLevel;
      next.urgency.reason = clampText(reason, 500);
      next.dueBy = computeDueBy(targetLevel, at);
      appendTimeline(next, {
        at,
        actor: 'system',
        kind: 'urgency-changed',
        text: `Urgency raised from ${prevLevel} to ${targetLevel}: ${reason}`,
        guestVisible: false
      });
      mutations.push(`urgency:${prevLevel}->${targetLevel}`);
    }
  };

  // 1. Boiler / quote / 4,380 / replacement / ignition electrode / weekend surcharge
  if (BOILER_OR_QUOTE_RE.test(text)) {
    const newLevel = raiseUrgencyOneStep(next.urgency.level);
    addModifier(next, 'repeat-issue');
    applyUrgencyChange(newLevel, `Late-breaking heating/quote development: ${clampText(text, 220)}`);

    const informAction: ProposedAction = {
      id: idGen('act'),
      type: 'inform-owner',
      team: 'owner-relations',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Escalate urgent repair/boiler quote to owner for approval',
      draft: clampText(
        `Urgent heating update for unit ${next.unitId}: ${text}. Please confirm approval so our technician can proceed immediately.`,
        4_000
      )
    };

    const { subTicket, created } = ensureSubTicket(next, {
      key: 'owner-relations',
      team: 'owner-relations',
      title: 'Owner approval for heating/boiler repair quote',
      summary: `Late-breaking boiler/quote update requires owner approval: ${text}`,
      urgency: next.urgency.level,
      action: hasActiveAction(next, 'inform-owner', 'owner-relations') ? undefined : informAction,
      evidenceRef: `replay:${next.replayedEventCount}`,
      at,
      idGenerator: idGen
    });

    if (created) {
      mutations.push(`subticket-created:${subTicket.team}`);
    }
    if (!hasActiveAction(next, 'inform-owner')) {
      pushActionBounded(next.proposedActions, { ...informAction, id: idGen('act') });
    }
    mutations.push('action-proposed:inform-owner');
  }

  // 2. Second flat / Balcony 21 / Studio 11 / another unit / central heating -> widen to building
  if (BUILDING_WIDEN_RE.test(text)) {
    if (isNarrowerScope(next.scope, 'building')) {
      const prevScope = next.scope;
      next.scope = 'building';
      appendTimeline(next, {
        at,
        actor: 'system',
        kind: 'scope-changed',
        text: `Widened ticket scope from ${prevScope} to building after late-breaking event: ${clampText(text, 300)}`,
        guestVisible: false
      });
      mutations.push(`scope:${prevScope}->building`);
    }

    const escalateAction: ProposedAction = {
      id: idGen('act'),
      type: 'escalate-building-mgmt',
      team: 'building-management',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Escalate building-wide issue to Hausverwaltung / building management',
      draft: clampText(
        `Building-level issue impacting multiple units (initial unit ${next.unitId}): ${text}. Requesting immediate building management intervention.`,
        4_000
      )
    };

    const { subTicket, created } = ensureSubTicket(next, {
      key: 'building-management',
      team: 'building-management',
      title: 'Coordinate building-wide escalation with building management',
      summary: `Multi-unit or central building infrastructure impact detected: ${text}`,
      urgency: next.urgency.level,
      action: escalateAction,
      evidenceRef: `replay:${next.replayedEventCount}`,
      at,
      idGenerator: idGen
    });

    if (created) {
      mutations.push(`subticket-created:${subTicket.team}`);
    }
  }

  // 3. Booked / no longer free / Airbnb -> expire stale relocation actions and propose fresh option
  const isBookingConflict =
    BOOKING_CONFLICT_RE.test(text) ||
    (AIRBNB_BOOKING_FALLBACK_RE.test(text) && !AIRBNB_NON_BOOKING_RE.test(text));

  if (isBookingConflict) {
    let expiredCount = 0;
    const expireRelocations = (actions: ProposedAction[]): void => {
      for (const action of actions) {
        if (
          action.type === 'relocate-guest' &&
          (action.status === 'proposed' || action.status === 'approved')
        ) {
          action.status = 'expired';
          expiredCount += 1;
        }
      }
    };

    expireRelocations(next.proposedActions);
    for (const sub of next.subTickets) {
      expireRelocations(sub.proposedActions);
    }

    const freshRelocation: ProposedAction = {
      id: idGen('act'),
      type: 'relocate-guest',
      team: 'guest-support',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Propose updated relocation option (previous unit now booked)',
      draft: clampText(
        'Our previous alternative apartment is no longer available. We are arranging an updated relocation option or partner hotel for your stay and will confirm shortly.',
        4_000
      )
    };
    pushActionBounded(next.proposedActions, freshRelocation);

    appendTimeline(next, {
      at,
      actor: 'system',
      kind: 'action',
      text: `Expired ${expiredCount} stale relocation action(s) after new booking conflict and proposed a fresh relocation option.`,
      guestVisible: false
    });
    mutations.push(`relocation-expired:${expiredCount}`);
    mutations.push('action-proposed:relocate-guest');
  }

  // 4. Battery / dead / locked out / lock unreachable -> escalate to P0 + property-management Baby Ticket
  if (LOCKOUT_OR_BATTERY_RE.test(text)) {
    addModifier(next, 'guest-outside');
    applyUrgencyChange('P0', `Smart lock / guest lockout emergency: ${clampText(text, 220)}`);

    const emergencyAccessAction: ProposedAction = {
      id: idGen('act'),
      type: 'dispatch-maintenance',
      team: 'property-management',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Dispatch emergency on-site lock/battery support & keybox backup',
      draft: clampText(
        `P0 lockout / smart-lock battery emergency at unit ${next.unitId}: ${text}. Verify keybox backup access and replace lock battery immediately.`,
        4_000
      )
    };

    const { subTicket, created } = ensureSubTicket(next, {
      key: 'property-management',
      team: 'property-management',
      title: 'Emergency smart-lock / guest access recovery',
      summary: `P0 access failure or critical lock battery: ${text}`,
      urgency: 'P0',
      action: emergencyAccessAction,
      evidenceRef: `replay:${next.replayedEventCount}`,
      at,
      idGenerator: idGen
    });

    if (created) {
      mutations.push(`subticket-created:${subTicket.team}`);
    }
  }

  // 5. Pest / bed bug / owner intervention -> ensure owner-relations block + block-calendar
  if (PEST_OR_OWNER_RE.test(text)) {
    const ownerAction: ProposedAction = {
      id: idGen('act'),
      type: 'inform-owner',
      team: 'owner-relations',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Contact owner for required sign-off and entry coordination',
      draft: clampText(
        `Important update for unit ${next.unitId}: ${text}. Please confirm approval and access instructions so our team can proceed.`,
        4_000
      )
    };

    const { subTicket: ownerSub, created: ownerCreated } = ensureSubTicket(next, {
      key: 'owner-relations',
      team: 'owner-relations',
      title: 'Owner coordination & entry/remediation approval',
      summary: `Owner sign-off gate triggered by late-breaking event: ${text}`,
      urgency: next.urgency.level,
      action: ownerAction,
      evidenceRef: `replay:${next.replayedEventCount}`,
      at,
      idGenerator: idGen
    });

    if (ownerCreated) {
      mutations.push(`subticket-created:${ownerSub.team}`);
    }

    // Block pending operational execution baby tickets until owner-relations resolves
    if (ownerSub.status !== 'resolved' && ownerSub.status !== 'cancelled') {
      for (const sub of next.subTickets) {
        if (sub.id === ownerSub.id) continue;
        if (!OPERATIONAL_EXECUTION_TEAMS.has(sub.team)) continue;
        if (sub.status === 'resolved' || sub.status === 'cancelled') continue;
        if (!sub.blockedByIds.includes(ownerSub.id) && sub.blockedByIds.length < 10) {
          sub.blockedByIds.push(ownerSub.id);
        }
        if (sub.status !== 'blocked') {
          sub.status = 'blocked';
          sub.waitingOn = 'owner';
          sub.updatedAt = at;
          mutations.push(`subticket-blocked:${sub.id}`);
        }
      }
    }

    if (!hasActiveAction(next, 'block-calendar')) {
      const blockCalendarAction: ProposedAction = {
        id: idGen('act'),
        type: 'block-calendar',
        team: 'central-ops',
        risk: 'needs-approval',
        status: 'proposed',
        label: 'Block upcoming calendar availability until unit is cleared',
        draft: clampText(
          `Hold upcoming check-ins for unit ${next.unitId} pending owner confirmation and remediation completion.`,
          4_000
        )
      };
      pushActionBounded(next.proposedActions, blockCalendarAction);
      mutations.push('action-proposed:block-calendar');
    }
  }

  // 6. Supplier / fiber outage -> widen scope to supplier
  if (SUPPLIER_OUTAGE_RE.test(text)) {
    if (isNarrowerScope(next.scope, 'supplier')) {
      const prevScope = next.scope;
      next.scope = 'supplier';
      appendTimeline(next, {
        at,
        actor: 'system',
        kind: 'scope-changed',
        text: `Widened ticket scope from ${prevScope} to supplier after external outage notice: ${clampText(text, 300)}`,
        guestVisible: false
      });
      mutations.push(`scope:${prevScope}->supplier`);
    }
    ensureSubTicket(next, {
      key: 'vendor',
      team: 'vendor',
      title: 'Track external provider outage & restoration ETA',
      summary: text,
      urgency: next.urgency.level,
      action: {
        id: idGen('act'),
        type: 'contact-vendor',
        team: 'vendor',
        risk: 'needs-approval',
        status: 'proposed',
        label: 'Confirm outage ETA with external ISP / utility provider',
        draft: clampText(`Follow up on reported area outage affecting unit ${next.unitId}: ${text}`, 4_000)
      },
      evidenceRef: `replay:${next.replayedEventCount}`,
      at,
      idGenerator: idGen
    });
  }

  // 7. Relocation explicitly requested by distressed guest (if not already proposed by booking conflict)
  if (RELOCATION_REQUEST_RE.test(text) && !hasActiveAction(next, 'relocate-guest')) {
    addModifier(next, 'guest-distressed');
    pushActionBounded(next.proposedActions, {
      id: idGen('act'),
      type: 'relocate-guest',
      team: 'guest-support',
      risk: 'needs-approval',
      status: 'proposed',
      label: 'Arrange apartment relocation or hotel option for guest',
      draft: clampText(
        'We are reviewing available alternative apartments and nearby hotel options for tonight and will confirm your move shortly.',
        4_000
      )
    });
    mutations.push('action-proposed:relocate-guest');
  }

  // 8. Refund / compensation request (ALWAYS human-only!)
  if (REFUND_REQUEST_RE.test(text) && !hasActiveAction(next, 'refund-review')) {
    addModifier(next, 'review-risk');
    pushActionBounded(next.proposedActions, {
      id: idGen('act'),
      type: 'refund-review',
      team: 'finance',
      risk: 'human-only',
      status: 'proposed',
      label: 'Review guest refund / compensation request',
      draft: clampText(`Evaluate compensation request for ticket ${next.id}: ${text}`, 4_000)
    });
    mutations.push('action-proposed:refund-review');
  }

  // 9. Safety alarm / smoke detector
  if (SAFETY_ALARM_RE.test(text)) {
    applyUrgencyChange('P0', `Safety alarm escalation: ${clampText(text, 220)}`);
  }

  next.updatedAt = at;
  const validated = parentTicketSchema.parse(next);
  return {
    ticket: validated,
    event: addedEvent,
    mutations
  };
}
