import { createHash } from 'node:crypto';
import {
  caseIntakePayloadSchema,
  type ActionRisk,
  type ActionType,
  type CaseIntakePayload,
  type GuestCase,
  type ProposedAction,
  type SubTicketDraft,
  type UrgencyLevel,
  type UrgencyModifier,
} from '@arbio-station/voice-contracts';
import type { TriagePipelineInput, TriageResult } from './types.js';
import {
  buildLocalizedGuestDraft,
  buildLocalizedRelocationDraft,
  containsStaffPrivateLeak,
} from './extractor.js';

const URGENCY_RANK: Record<UrgencyLevel, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

const NEVER_SAFE_AUTO_ACTIONS: ReadonlySet<ActionType> = new Set<ActionType>([
  'refund-review',
  'approve-late-checkout',
  'reset-access-code',
  'relocate-guest',
  'block-calendar',
  'inform-owner',
  'dispatch-maintenance',
  'schedule-cleaning',
  'contact-vendor',
  'escalate-building-mgmt',
  'call-guest',
]);

const HABITABILITY_KEYWORDS =
  /\b(shower|bath(?:tub)?|toilet|wc|hot\s+water|warmwasser|water|wasser|heating|heizung|radiator|heizkörper|boiler|therme|plumbing|ac|air\s*con(?:ditioning)?|klimaanlage|bed|bett|mattress|matratze|mould|mold|schimmel|dusche|badewanne|douche|doccia|chauffage|riscaldamento|eau\s+chaude|acqua\s+calda)\b/i;

function clampShort(text: string, max = 480): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Pending staff review';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function clampLong(text: string, max = 3_900): string {
  const cleaned = text.trim();
  if (!cleaned) return 'Details captured for staff review.';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function stableActionId(seed: string): string {
  return `act-fw-${createHash('sha256').update(seed).digest('hex').slice(0, 10)}`;
}

function raiseUrgency(current: UrgencyLevel, target: UrgencyLevel): UrgencyLevel {
  return URGENCY_RANK[target] < URGENCY_RANK[current] ? target : current;
}

function isHabitabilityIssue(guestCase: GuestCase, input: TriagePipelineInput): boolean {
  if (
    guestCase.category === 'heating-hot-water' ||
    guestCase.category === 'water-leak' ||
    guestCase.category === 'electricity' ||
    guestCase.category === 'pests'
  ) {
    return true;
  }
  if (guestCase.category === 'appliance' || guestCase.category === 'cleanliness') {
    const combined = [
      guestCase.summary,
      ...guestCase.facts.map((f) => `${f.key} ${f.value}`),
      ...input.transcript.map((t) => t.text),
    ].join(' ');
    return HABITABILITY_KEYWORDS.test(combined);
  }
  return false;
}

function isHardP0Emergency(guestCase: GuestCase, modifiers: readonly UrgencyModifier[]): boolean {
  if (guestCase.guestImpact === 'safety') return true;
  if (guestCase.category === 'safety' && guestCase.urgency.baseLevel === 'P0') return true;
  if (guestCase.category === 'access' && modifiers.includes('guest-outside')) return true;
  if (guestCase.category === 'water-leak' && modifiers.includes('property-damage-risk')) return true;
  return false;
}

function clampActionRisk(
  action: ProposedAction,
  opts: {
    needsHumanTriage: boolean;
    urgencyLevel: UrgencyLevel;
    hasAnyConflict: boolean;
  }
): ActionRisk {
  // Refund review is ALWAYS human-only — zero bypass
  if (action.type === 'refund-review') {
    return 'human-only';
  }

  let risk: ActionRisk = action.risk;

  // Hard floor: sensitive/operational actions are NEVER allowed safe-auto
  if (NEVER_SAFE_AUTO_ACTIONS.has(action.type) && risk === 'safe-auto') {
    risk = 'needs-approval';
  }

  // Message-guest defaults to needs-approval under high urgency, conflict, or human triage lock
  if (
    action.type === 'message-guest' &&
    risk === 'safe-auto' &&
    (opts.needsHumanTriage ||
      opts.urgencyLevel === 'P0' ||
      opts.urgencyLevel === 'P1' ||
      opts.hasAnyConflict)
  ) {
    risk = 'needs-approval';
  }

  // Global confidence/conflict lock: downgrade EVERY safe-auto action to needs-approval
  if (opts.needsHumanTriage && risk === 'safe-auto') {
    risk = 'needs-approval';
  }

  return risk;
}

function scrubGuestFacingAction(
  action: ProposedAction,
  guestCase: GuestCase,
  input: TriagePipelineInput,
  spareUnitId?: string
): ProposedAction {
  if (action.type !== 'message-guest' && action.type !== 'relocate-guest') {
    return action;
  }
  if (!action.draft) {
    return action;
  }
  if (!containsStaffPrivateLeak(action.draft, input.context)) {
    return action;
  }

  const cleanDraft =
    action.type === 'relocate-guest'
      ? buildLocalizedRelocationDraft(input.language, spareUnitId)
      : buildLocalizedGuestDraft(input.language, guestCase.category, guestCase.urgency.level);

  return {
    ...action,
    draft: clampLong(cleanDraft),
  };
}

function upsertCaseAction(actions: ProposedAction[], candidate: ProposedAction): ProposedAction[] {
  const idx = actions.findIndex((a) => a.type === candidate.type);
  if (idx >= 0) {
    const existing = actions[idx]!;
    const updated: ProposedAction = {
      ...existing,
      label: existing.label || candidate.label,
      draft: existing.draft || candidate.draft,
    };
    const next = [...actions];
    next[idx] = updated;
    return next;
  }
  if (actions.length < 10) {
    return [...actions, candidate];
  }
  // Replace lowest-priority non-critical action (e.g. notify-team) if capped at 10
  const replaceIdx = actions.findIndex((a) => a.type === 'notify-team');
  if (replaceIdx >= 0) {
    const next = [...actions];
    next[replaceIdx] = candidate;
    return next;
  }
  return [...actions.slice(0, 9), candidate];
}

/**
 * Pure Deterministic Policy Firewall.
 * Overrides and clamps ANY model/draft output to enforce:
 *  1. Building Occupancy-Aware Dynamic Urgency (Case A full -> escalate P1/P0; Case B spare rooms -> P2/P3 repair + relocate-guest)
 *  2. Owner Approval & Cost Threshold Dependency Blocking (owner-relations blocks maintenance/vendor)
 *  3. Hard Action Risk Clamps (zero safe-auto bypass; refund-review always human-only)
 *  4. Confidence & Critical Conflict Human-Triage Lock
 *  5. Staff-Private Disclosure Scrubbing on guest-facing drafts
 *  6. Strict Zod `caseIntakePayloadSchema.parse(...)` validation
 */
export function applyPolicyFirewall(
  draft: CaseIntakePayload,
  triage: TriageResult,
  input: TriagePipelineInput
): CaseIntakePayload {
  // Deep copy mutable structures cleanly without mutating caller inputs
  const guestCase: GuestCase = {
    ...draft.case,
    urgency: {
      ...draft.case.urgency,
      modifiers: [...draft.case.urgency.modifiers],
    },
    facts: draft.case.facts.map((f) => ({ ...f })),
    attemptedSteps: [...draft.case.attemptedSteps],
    photos: draft.case.photos.map((p) => ({ ...p })),
    openQuestions: [...draft.case.openQuestions],
    proposedActions: draft.case.proposedActions.map((a) => ({ ...a })),
    ticketIds: [...draft.case.ticketIds],
  };

  let subTickets: SubTicketDraft[] = draft.subTicketDrafts.map((s) => ({
    ...s,
    blockedByKeys: [...s.blockedByKeys],
    proposedActions: s.proposedActions.map((a) => ({ ...a })),
    evidenceRefs: [...s.evidenceRefs],
  }));

  const buildingOccupancy = input.context?.buildingOccupancy ?? draft.buildingOccupancy;
  const conflictWarnings = (input.context?.conflictWarnings ?? draft.conflictWarnings ?? []).slice(0, 20);
  const hasAnyConflict = conflictWarnings.length > 0;
  const hasCriticalConflict = conflictWarnings.some((w) => w.severity === 'critical');

  // ---- RULE 1: Building Occupancy-Aware Dynamic Urgency ----
  const habitability = isHabitabilityIssue(guestCase, input);
  const hardEmergency = isHardP0Emergency(guestCase, guestCase.urgency.modifiers);
  let spareUnitForRelocation: string | undefined;

  if (buildingOccupancy && habitability) {
    if (buildingOccupancy.buildingFullNoRelocation === true) {
      // CASE A: Whole Building 100% Full — No In-Building Relocation Available
      if (!guestCase.urgency.modifiers.includes('building-full-no-relocation')) {
        guestCase.urgency.modifiers = [
          ...guestCase.urgency.modifiers,
          'building-full-no-relocation' as const,
        ].slice(0, 12);
      }

      const mods = guestCase.urgency.modifiers;
      const escalateToP0 =
        mods.includes('vulnerable-guest') ||
        mods.includes('cold-season') ||
        mods.includes('night-time') ||
        guestCase.guestImpact === 'cannot-use' ||
        guestCase.guestImpact === 'safety' ||
        guestCase.category === 'safety';

      const targetUrgency: UrgencyLevel = escalateToP0 ? 'P0' : 'P1';
      guestCase.urgency.level = raiseUrgency(guestCase.urgency.level, targetUrgency);
      guestCase.urgency.reason = clampShort(
        'Whole building is 100% occupied — no in-building relocation available; urgent same-day technician dispatch required.'
      );

      // Guarantee urgent maintenance Baby Ticket prioritized at P1/P0
      const fullBuildingNote =
        'Whole building is 100% occupied — no in-building relocation available; urgent same-day technician dispatch required.';
      let maintIdx = subTickets.findIndex((s) => s.team === 'maintenance' || s.key === 'maintenance');
      if (maintIdx < 0) {
        const shift = input.context?.onCallByTeam?.['maintenance'];
        subTickets.push({
          key: 'maintenance',
          team: 'maintenance',
          title: clampShort(`Urgent same-day technician dispatch (${guestCase.category}) — ${input.unitId}`),
          summary: clampLong(fullBuildingNote),
          ...(shift?.owner ? { suggestedOwner: shift.owner.slice(0, 120) } : {}),
          ownerShiftStatus: shift?.shiftStatus ?? 'unknown',
          urgency: guestCase.urgency.level,
          blockedByKeys: [],
          requiredBeforeExecution: false,
          proposedActions: [
            {
              id: stableActionId(`${input.unitId}:maint:urgent-dispatch`),
              type: 'dispatch-maintenance',
              team: 'maintenance',
              risk: 'needs-approval',
              status: 'proposed',
              label: clampShort(`Urgent same-day technician dispatch for ${input.unitId}`),
              draft: clampLong(fullBuildingNote),
            },
          ],
          evidenceRefs: [],
        });
        maintIdx = subTickets.length - 1;
      } else {
        const existing = subTickets[maintIdx]!;
        const updatedSummary = existing.summary.includes('no in-building relocation available')
          ? existing.summary
          : `${existing.summary} ${fullBuildingNote}`;
        const hasTechAction = existing.proposedActions.some(
          (a) => a.type === 'dispatch-maintenance' || a.type === 'contact-vendor'
        );
        const techActions = hasTechAction
          ? existing.proposedActions
          : [
              ...existing.proposedActions,
              {
                id: stableActionId(`${input.unitId}:maint:urgent-dispatch`),
                type: 'dispatch-maintenance' as const,
                team: 'maintenance' as const,
                risk: 'needs-approval' as const,
                status: 'proposed' as const,
                label: clampShort(`Urgent same-day technician dispatch for ${input.unitId}`),
                draft: clampLong(fullBuildingNote),
              },
            ].slice(0, 10);

        subTickets[maintIdx] = {
          ...existing,
          urgency: raiseUrgency(existing.urgency, guestCase.urgency.level),
          summary: clampLong(updatedSummary),
          proposedActions: techActions,
        };
      }
    } else if (
      buildingOccupancy.buildingFullNoRelocation === false &&
      buildingOccupancy.freeSameBuildingUnits.length > 0 &&
      !hardEmergency
    ) {
      // CASE B: Building Has Compatible Spare Rooms — Propose Relocation, Lower Repair Priority (P2/P3)
      spareUnitForRelocation = buildingOccupancy.freeSameBuildingUnits[0]!;
      guestCase.urgency.modifiers = guestCase.urgency.modifiers.filter(
        (m) => m !== 'building-full-no-relocation'
      );

      // Keep overall repair urgency calm (P2/P3) since guest can be relocated in-building
      if (guestCase.urgency.level === 'P0' || guestCase.urgency.level === 'P1') {
        guestCase.urgency.level = 'P2';
      }
      guestCase.urgency.reason = clampShort(
        `Free compatible room available in same building (${spareUnitForRelocation}): guest relocation proposed; repair scheduled at lower priority.`
      );

      // Keep maintenance/vendor repair Baby Ticket at P2 or P3 (never P0/P1 emergency overtime)
      const calmRepairNote = `Free compatible unit ${spareUnitForRelocation} available in same building; guest relocation proposed so fixture repair can be scheduled calmly at standard P2/P3 priority.`;
      let hasMaintTicket = false;
      subTickets = subTickets.map((sub) => {
        if (sub.team === 'maintenance' || sub.team === 'vendor' || sub.key === 'maintenance') {
          hasMaintTicket = true;
          const loweredUrgency: UrgencyLevel = sub.urgency === 'P3' ? 'P3' : 'P2';
          return {
            ...sub,
            urgency: loweredUrgency,
            summary: clampLong(
              sub.summary.includes('guest relocation proposed')
                ? sub.summary
                : `${sub.summary} ${calmRepairNote}`
            ),
          };
        }
        return sub;
      });

      if (!hasMaintTicket) {
        const shift = input.context?.onCallByTeam?.['maintenance'];
        subTickets.push({
          key: 'maintenance',
          team: 'maintenance',
          title: clampShort(`Schedule standard repair (${guestCase.category}) — ${input.unitId}`),
          summary: clampLong(calmRepairNote),
          ...(shift?.owner ? { suggestedOwner: shift.owner.slice(0, 120) } : {}),
          ownerShiftStatus: shift?.shiftStatus ?? 'unknown',
          urgency: 'P2',
          blockedByKeys: [],
          requiredBeforeExecution: false,
          proposedActions: [
            {
              id: stableActionId(`${input.unitId}:maint:scheduled-repair`),
              type: 'dispatch-maintenance',
              team: 'maintenance',
              risk: 'needs-approval',
              status: 'proposed',
              label: clampShort(`Schedule standard P2 repair for ${input.unitId}`),
              draft: clampLong(calmRepairNote),
            },
          ],
          evidenceRefs: [],
        });
      }

      // Build polite localized relocate-guest action targeting freeSameBuildingUnits[0]
      const relocateAction: ProposedAction = {
        id: stableActionId(`${input.unitId}:relocate:${spareUnitForRelocation}`),
        type: 'relocate-guest',
        team: 'property-management',
        risk: 'needs-approval',
        status: 'proposed',
        label: clampShort(`Offer in-building relocation to spare unit ${spareUnitForRelocation}`),
        draft: clampLong(buildLocalizedRelocationDraft(input.language, spareUnitForRelocation)),
      };

      guestCase.proposedActions = upsertCaseAction(guestCase.proposedActions, relocateAction);

      // Attach relocate-guest action onto property-management or guest-experience Baby Ticket
      const relocTicketIdx = subTickets.findIndex(
        (s) => s.team === 'property-management' || s.team === 'guest-experience' || s.team === 'guest-support'
      );
      if (relocTicketIdx >= 0) {
        const targetTicket = subTickets[relocTicketIdx]!;
        const alreadyHasReloc = targetTicket.proposedActions.some((a) => a.type === 'relocate-guest');
        subTickets[relocTicketIdx] = {
          ...targetTicket,
          proposedActions: alreadyHasReloc
            ? targetTicket.proposedActions
            : [...targetTicket.proposedActions, relocateAction].slice(0, 10),
        };
      } else {
        const shift = input.context?.onCallByTeam?.['property-management'];
        subTickets.push({
          key: 'property-management',
          team: 'property-management',
          title: clampShort(`Offer same-building relocation to ${spareUnitForRelocation} — ${input.unitId}`),
          summary: clampLong(
            `Compatible spare unit ${spareUnitForRelocation} is available in the same building. Offer guest immediate relocation while maintenance schedules non-emergency repair.`
          ),
          ...(shift?.owner ? { suggestedOwner: shift.owner.slice(0, 120) } : {}),
          ownerShiftStatus: shift?.shiftStatus ?? 'unknown',
          urgency: 'P2',
          blockedByKeys: [],
          requiredBeforeExecution: false,
          proposedActions: [relocateAction],
          evidenceRefs: [],
        });
      }
    }
  }

  // ---- RULE 2: Owner Approval & Cost Threshold Dependency Blocking ----
  const costOverThreshold =
    typeof input.context?.estimatedCostEur === 'number' &&
    typeof input.context?.ownerApprovalThresholdEur === 'number' &&
    input.context.estimatedCostEur > input.context.ownerApprovalThresholdEur;
  const requiresOwnerApproval =
    input.context?.ownerRequiresApprovalBeforeWork === true || costOverThreshold;

  if (requiresOwnerApproval) {
    const ownerDisplay = input.context?.ownerName ?? 'property owner';
    const ownerReason = costOverThreshold
      ? `Estimated cost (${input.context!.estimatedCostEur} EUR) exceeds owner approval threshold (${input.context!.ownerApprovalThresholdEur} EUR). Owner approval required before work execution.`
      : `Owner (${ownerDisplay}) requires explicit pre-work consent before vendor or maintenance dispatch.`;

    const informOwnerAction: ProposedAction = {
      id: stableActionId(`${input.unitId}:owner-relations:inform-owner`),
      type: 'inform-owner',
      team: 'owner-relations',
      risk: 'needs-approval',
      status: 'proposed',
      label: clampShort(`Request owner approval from ${ownerDisplay} before work`),
      draft: clampLong(ownerReason),
    };

    const ownerIdx = subTickets.findIndex(
      (s) => s.key === 'owner-relations' || s.team === 'owner-relations'
    );
    if (ownerIdx >= 0) {
      const existing = subTickets[ownerIdx]!;
      const hasInform = existing.proposedActions.some((a) => a.type === 'inform-owner');
      subTickets[ownerIdx] = {
        ...existing,
        key: 'owner-relations',
        team: 'owner-relations',
        requiredBeforeExecution: true,
        urgency: raiseUrgency(existing.urgency, guestCase.urgency.level),
        proposedActions: hasInform
          ? existing.proposedActions
          : [...existing.proposedActions, informOwnerAction].slice(0, 10),
      };
    } else {
      const shift = input.context?.onCallByTeam?.['owner-relations'];
      subTickets.unshift({
        key: 'owner-relations',
        team: 'owner-relations',
        title: clampShort(`Obtain owner approval (${ownerDisplay}) before dispatch — ${input.unitId}`),
        summary: clampLong(ownerReason),
        ...(shift?.owner ? { suggestedOwner: shift.owner.slice(0, 120) } : {}),
        ownerShiftStatus: shift?.shiftStatus ?? 'unknown',
        urgency: guestCase.urgency.level,
        blockedByKeys: [],
        requiredBeforeExecution: true,
        proposedActions: [informOwnerAction],
        evidenceRefs: [],
      });
    }

    guestCase.proposedActions = upsertCaseAction(guestCase.proposedActions, informOwnerAction);

    // Block every maintenance / vendor dispatch Baby Ticket on 'owner-relations'
    subTickets = subTickets.map((sub) => {
      const isMaintenanceOrVendor =
        sub.team === 'maintenance' ||
        sub.team === 'vendor' ||
        sub.key === 'maintenance' ||
        sub.proposedActions.some(
          (a) => a.type === 'dispatch-maintenance' || a.type === 'contact-vendor'
        );

      if (isMaintenanceOrVendor && sub.key !== 'owner-relations') {
        const nextBlocked = sub.blockedByKeys.includes('owner-relations')
          ? sub.blockedByKeys
          : [...sub.blockedByKeys, 'owner-relations'].slice(0, 10);
        return {
          ...sub,
          blockedByKeys: nextBlocked,
        };
      }
      return sub;
    });
  }

  // ---- RULE 3 & 4: Confidence/Conflict Lock + Hard Risk Clamps + Disclosure Scrub ----
  const needsHumanTriage =
    Boolean(triage.needsHumanTriage || draft.needsHumanTriage || hasCriticalConflict);

  const clampOpts = {
    needsHumanTriage,
    urgencyLevel: guestCase.urgency.level,
    hasAnyConflict,
  };

  guestCase.proposedActions = guestCase.proposedActions
    .slice(0, 10)
    .map((action) => {
      const scrubbed = scrubGuestFacingAction(action, guestCase, input, spareUnitForRelocation);
      return {
        ...scrubbed,
        risk: clampActionRisk(scrubbed, clampOpts),
      };
    });

  subTickets = subTickets.slice(0, 12).map((sub) => ({
    ...sub,
    blockedByKeys: [...new Set(sub.blockedByKeys)].slice(0, 10),
    evidenceRefs: [...new Set(sub.evidenceRefs)].slice(0, 20),
    proposedActions: sub.proposedActions.slice(0, 10).map((action) => {
      const scrubbed = scrubGuestFacingAction(action, guestCase, input, spareUnitForRelocation);
      return {
        ...scrubbed,
        risk: clampActionRisk(scrubbed, clampOpts),
      };
    }),
  }));

  // ---- RULE 6: Strict Final Schema Validation (Zero Invalid Output) ----
  const candidatePayload: CaseIntakePayload = {
    idempotencyKey: draft.idempotencyKey,
    case: {
      ...guestCase,
      urgency: {
        level: guestCase.urgency.level,
        baseLevel: guestCase.urgency.baseLevel,
        modifiers: [...new Set(guestCase.urgency.modifiers)].slice(0, 12),
        reason: clampShort(guestCase.urgency.reason),
      },
      facts: guestCase.facts.slice(0, 60),
      attemptedSteps: guestCase.attemptedSteps.slice(0, 20),
      photos: guestCase.photos.slice(0, 10),
      openQuestions: guestCase.openQuestions.slice(0, 10),
      proposedActions: guestCase.proposedActions.slice(0, 10),
      ticketIds: guestCase.ticketIds.slice(0, 10),
    },
    subTicketDrafts: subTickets,
    ...(buildingOccupancy ? { buildingOccupancy } : {}),
    conflictWarnings,
    needsHumanTriage,
    ...(draft.triageProvenance ? { triageProvenance: draft.triageProvenance } : {}),
    ...(draft.transcriptExcerpt ? { transcriptExcerpt: clampLong(draft.transcriptExcerpt) } : {}),
    ...(draft.sourceSummary ? { sourceSummary: clampLong(draft.sourceSummary) } : {}),
    ...(draft.situationId ? { situationId: draft.situationId.slice(0, 40) } : {}),
  };

  return caseIntakePayloadSchema.parse(candidatePayload);
}
