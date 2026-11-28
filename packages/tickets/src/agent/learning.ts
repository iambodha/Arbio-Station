import type { CoreConfig } from '../config/index.js';
import type { Decision } from '../domain/agent.js';
import { type Actor, actorIdOf, auditOf } from '../domain/common.js';
import {
  type ActionType,
  type Category,
  PRIORITY_RANK,
  type TeamId,
  TeamIdSchema,
} from '../domain/enums.js';
import { type DomainError, domainError } from '../domain/errors.js';
import {
  type AutonomyStat,
  type AutonomySuggestion,
  type ConfigChange,
  ConfigChangeSchema,
  type LearningCommand,
  LearningCommandSchema,
  type LearningEvent,
  LearningEventSchema,
  type LearningEventType,
  type LearningState,
  POLICY_STREAM_ID,
  type PolicyVersion,
  type RuleSuggestion,
} from '../domain/learning.js';
import type { IdGenerator } from '../shared/ids.js';
import { err, ok, type Result } from '../shared/result.js';
import { type Clock, iso } from '../shared/time.js';

/**
 * The learning loop with a human in charge (policy stream "policy").
 * - Every human decision on a card is observed (DecisionObserved); stats per action type.
 * - The same correction ≥ config.learning.ruleSuggestionThreshold times → a pending
 *   RuleSuggestion with a concrete config change. A lead approves (→ a new policy version) or
 *   rejects it.
 * - Acceptance unchanged ≥ autonomyAcceptanceThreshold over ≥ autonomyMinDecisions → an
 *   AutonomySuggestion. Only a lead promotes an action type to safe_auto (audited event and a
 *   new policy version). Denials are LearningPolicyEvaluated events, never silent.
 * - Approved rules are versioned config: applyPolicy(base, versions).
 * LearningState.version is the number of events in the stream (like Case.version).
 */

export const initialLearningState = (): LearningState => ({
  version: 0,
  decisions: [],
  suggestions: [],
  autonomySuggestions: [],
  stats: [],
  policyVersions: [],
  promoted: [],
});

export interface LearningContext {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly config: CoreConfig;
}

/**
 * Never promoted to safe_auto, whatever the stats say: access and security, money back,
 * cancellations and changes to the flat stay with people.
 */
export const NEVER_AUTO_ACTION_TYPES: readonly ActionType[] = [
  'release_backup_code',
  'send_backup_key_code',
  'remote_unlock',
  'refund',
  'cancel_reservation',
  'change_to_flat',
  'contact_owner',
];

/** First occurrence of each decision id (observing twice changes nothing). */
const uniqueDecisions = (decisions: readonly Decision[]): Decision[] => {
  const byId = new Map<string, Decision>();
  for (const d of decisions) if (!byId.has(d.id)) byId.set(d.id, d);
  return [...byId.values()];
};

/** Per action type: proposals decided, accepted unchanged, edited (incl. alternatives), rejected. */
export const computeAutonomyStats = (decisions: readonly Decision[]): readonly AutonomyStat[] => {
  const byType = new Map<ActionType, Decision[]>();
  for (const d of uniqueDecisions(decisions)) {
    if (!d.actionType) continue;
    byType.set(d.actionType, [...(byType.get(d.actionType) ?? []), d]);
  }
  return [...byType.entries()]
    .map(([actionType, list]) => {
      const acceptedUnchanged = list.filter((d) => d.outcome === 'confirm').length;
      const edited = list.filter(
        (d) => d.outcome === 'edit' || d.outcome === 'choose_alternative',
      ).length;
      const rejected = list.filter((d) => d.outcome === 'reject').length;
      const total = acceptedUnchanged + edited + rejected;
      return {
        actionType,
        proposals: list.length,
        acceptedUnchanged,
        edited,
        rejected,
        acceptanceRate: total === 0 ? 0 : acceptedUnchanged / total,
        lastDecisionAt:
          list
            .map((d) => d.decidedAt)
            .sort()
            .at(-1) ?? null,
      };
    })
    .sort((a, b) => a.actionType.localeCompare(b.actionType));
};

const lastSegment = (path: string) => path.split('.').at(-1) ?? path;

/** The value humans keep choosing for a correction, as text. */
export const correctionValue = (d: Decision): string | null => {
  const c = d.correction;
  if (!c) return null;
  const pick = (test: (path: string) => boolean) => {
    const edit = d.edits.find((e) => test(e.path));
    return edit && edit.to !== null ? String(edit.to) : null;
  };
  if (c.startsWith('compensation_share:')) return pick((p) => p === 'share');
  if (c.startsWith('owner:')) {
    return pick((p) => ['owningTeam', 'team', 'toTeam', 'assignee'].includes(lastSegment(p)));
  }
  if (c.startsWith('priority:')) return pick((p) => lastSegment(p) === 'priority');
  return pick(() => true);
};

/** The config change a repeated correction suggests, or null when it maps to no config. */
export const changeForCorrection = (
  correction: string,
  value: string | null,
): ConfigChange | null => {
  if (value === null) return null;
  const [kind, arg] = correction.split(':');
  let candidate: unknown = null;
  if (kind === 'compensation_share') {
    candidate = { kind: 'compensation_share', severity: arg, share: Number(value) };
  } else if (kind === 'owner' && TeamIdSchema.safeParse(value).success) {
    candidate = { kind: 'default_owner', category: arg, team: value };
  } else if (kind === 'priority' && value !== 'low') {
    // A floor only ever raises priority; "lower it" corrections are not floors.
    candidate = { kind: 'priority_floor', category: arg, minimum: value };
  }
  const parsed = ConfigChangeSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
};

const patternKey = (p: RuleSuggestion['pattern']) =>
  `${p.actionType ?? ''}|${p.correction}|${p.value ?? ''}`;

/** Same kind of correction repeated ≥ threshold times → a pending RuleSuggestion (new ones only). */
export const detectRuleSuggestions = (input: {
  readonly decisions: readonly Decision[];
  readonly existing: readonly RuleSuggestion[];
  readonly config: CoreConfig;
  readonly now: Date;
  readonly ids: IdGenerator;
}): readonly RuleSuggestion[] => {
  const groups = new Map<string, { pattern: RuleSuggestion['pattern']; decisions: Decision[] }>();
  for (const d of uniqueDecisions(input.decisions)) {
    if (d.outcome !== 'edit' || !d.correction) continue;
    const pattern = {
      actionType: d.actionType,
      correction: d.correction,
      value: correctionValue(d),
    };
    const key = patternKey(pattern);
    const group = groups.get(key) ?? { pattern, decisions: [] };
    group.decisions.push(d);
    groups.set(key, group);
  }
  const known = new Set(input.existing.map((s) => patternKey(s.pattern)));
  const out: RuleSuggestion[] = [];
  for (const [key, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (known.has(key) || group.decisions.length < input.config.learning.ruleSuggestionThreshold) {
      continue;
    }
    const change = changeForCorrection(group.pattern.correction, group.pattern.value);
    if (!change) continue;
    out.push({
      id: input.ids.next('sug'),
      createdAt: iso(input.now),
      pattern: group.pattern,
      occurrences: group.decisions.length,
      evidence: [...group.decisions]
        .sort((a, b) => a.decidedAt.localeCompare(b.decidedAt) || a.id.localeCompare(b.id))
        .map((d) => d.id),
      proposedChange: change,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      reason: null,
    });
  }
  return out;
};

/** Versioned config: base config + the changes of every approved policy version, in order. */
export const applyPolicy = (base: CoreConfig, versions: readonly PolicyVersion[]): CoreConfig => {
  let config = base;
  for (const v of [...versions].sort((a, b) => a.version - b.version)) {
    for (const change of v.changes) {
      switch (change.kind) {
        case 'action_tier':
          config = {
            ...config,
            actions: {
              ...config.actions,
              [change.actionType]: { ...config.actions[change.actionType], tier: change.tier },
            },
          };
          break;
        case 'compensation_share':
          config = {
            ...config,
            compensationShare: { ...config.compensationShare, [change.severity]: change.share },
          };
          break;
        case 'priority_floor': {
          const current = config.priorityFloors.find(
            (f) => f.category === change.category && !f.onlyWhenVulnerableGuests,
          );
          const minimum =
            current && PRIORITY_RANK[current.minimum] > PRIORITY_RANK[change.minimum]
              ? current.minimum
              : change.minimum;
          config = {
            ...config,
            priorityFloors: [
              ...config.priorityFloors.filter((f) => f !== current),
              { category: change.category, minimum, onlyWhenVulnerableGuests: false },
            ],
          };
          break;
        }
        case 'default_owner':
          config = {
            ...config,
            defaultOwnerByCategory: {
              ...config.defaultOwnerByCategory,
              [change.category]: change.team,
            },
          };
          break;
      }
    }
  }
  return config;
};

/** Approved default owner for a category (latest version wins), or null. */
export const defaultOwnerFor = (
  category: Category,
  versions: readonly PolicyVersion[],
): TeamId | null => {
  let team: TeamId | null = null;
  for (const v of [...versions].sort((a, b) => a.version - b.version)) {
    for (const c of v.changes)
      if (c.kind === 'default_owner' && c.category === category) team = c.team;
  }
  return team;
};

const isLead = (actor: Actor) => actor.source === 'staff' && actor.roles.includes('lead');

type PayloadFor<T extends LearningEventType> = Extract<LearningEvent, { type: T }>['payload'];

/** Commands on the policy stream → events. Only impossible commands are DomainErrors. */
export const decideLearning = (
  command: LearningCommand,
  state: LearningState,
  ctx: LearningContext,
): Result<readonly LearningEvent[], DomainError> => {
  const parsed = LearningCommandSchema.safeParse(command);
  if (!parsed.success) {
    return err(
      domainError(
        'VALIDATION_FAILED',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      ),
    );
  }
  const cmd = parsed.data;
  const now = ctx.clock.now();
  const actor = cmd.actor;
  const staffId = actor.source === 'staff' ? actor.staffId : null;
  const events: LearningEvent[] = [];
  let s = state;
  const emit = <T extends LearningEventType>(
    type: T,
    payload: PayloadFor<T>,
    approvedBy: string | null = null,
  ) => {
    const seq = s.version + 1;
    const e = LearningEventSchema.parse({
      eventId: `${POLICY_STREAM_ID}:${seq}`,
      streamId: POLICY_STREAM_ID,
      seq,
      source: actor.source,
      actorId: actorIdOf(actor),
      ...auditOf(actor),
      approvedBy,
      occurredAt: iso(now),
      timerKey: null,
      type,
      payload,
    });
    events.push(e);
    s = evolveLearning(s, e);
  };
  const policyCheck = (allowed: boolean, rule: string, reason: string) =>
    emit('LearningPolicyEvaluated', { command: cmd.type, allowed, rule, reason });
  const tierNow = (type: ActionType) =>
    applyPolicy(ctx.config, s.policyVersions).actions[type].tier;
  const nextVersion = () => Math.max(0, ...s.policyVersions.map((v) => v.version)) + 1;

  if (cmd.type === 'ObserveDecision') {
    if (actor.source !== 'system' && actor.source !== 'staff') {
      policyCheck(
        false,
        'only_system_or_staff_observe',
        `${actor.source} may not feed the learning loop`,
      );
      return ok(events);
    }
    if (s.decisions.some((d) => d.id === cmd.decision.id)) return ok([]);
    emit('DecisionObserved', { decision: cmd.decision });
    for (const suggestion of detectRuleSuggestions({
      decisions: s.decisions,
      existing: s.suggestions,
      config: ctx.config,
      now,
      ids: ctx.ids,
    })) {
      emit('RuleSuggested', { suggestion });
    }
    const type = cmd.decision.actionType;
    const stat = type ? s.stats.find((x) => x.actionType === type) : undefined;
    const { autonomyAcceptanceThreshold: threshold, autonomyMinDecisions: min } =
      ctx.config.learning;
    if (type && stat && stat.proposals >= min && stat.acceptanceRate >= threshold) {
      const forType = s.autonomySuggestions.filter((a) => a.actionType === type);
      const lastDismissed = forType.filter((a) => a.status === 'dismissed').at(-1);
      const eligible =
        tierNow(type) !== 'safe_auto' &&
        !NEVER_AUTO_ACTION_TYPES.includes(type) &&
        !forType.some((a) => a.status === 'pending') &&
        (!lastDismissed || stat.proposals >= lastDismissed.decisions + min);
      if (eligible) {
        emit('AutonomySuggested', {
          suggestion: {
            id: ctx.ids.next('aut'),
            createdAt: iso(now),
            actionType: type,
            currentTier: tierNow(type),
            acceptanceRate: stat.acceptanceRate,
            decisions: stat.proposals,
            threshold,
            status: 'pending',
          },
        });
      }
    }
    return ok(events);
  }

  if (!isLead(actor)) {
    policyCheck(
      false,
      'lead_only',
      `${staffId ?? actor.source} is not a lead: only a staff lead may ${cmd.type}`,
    );
    return ok(events);
  }

  switch (cmd.type) {
    case 'ApproveRuleSuggestion':
    case 'RejectRuleSuggestion': {
      const suggestion = s.suggestions.find((x) => x.id === cmd.suggestionId);
      if (!suggestion) {
        return err(domainError('UNKNOWN_SUGGESTION', `No rule suggestion ${cmd.suggestionId}`));
      }
      if (suggestion.status !== 'pending') {
        return err(domainError('INVALID_DECISION', `Rule suggestion is ${suggestion.status}`));
      }
      const approve = cmd.type === 'ApproveRuleSuggestion';
      const version = approve ? nextVersion() : null;
      policyCheck(
        true,
        approve ? 'lead_approves_rule' : 'lead_rejects_rule',
        cmd.reason ?? 'decided by a lead',
      );
      emit(
        'RuleSuggestionDecided',
        { suggestionId: suggestion.id, approved: approve, reason: cmd.reason ?? null, version },
        staffId,
      );
      if (approve && version !== null) {
        emit(
          'PolicyVersionPublished',
          {
            policy: {
              version,
              createdAt: iso(now),
              approvedBy: staffId ?? '',
              changes: [suggestion.proposedChange],
              reason:
                cmd.reason ??
                `${suggestion.occurrences} decisions corrected ${suggestion.pattern.correction} to ${suggestion.pattern.value ?? ''}`,
              origin: { kind: 'rule_suggestion', ref: suggestion.id },
            },
          },
          staffId,
        );
      }
      return ok(events);
    }
    case 'PromoteActionType': {
      const from = tierNow(cmd.actionType);
      if (from === 'safe_auto') {
        return err(domainError('INVALID_DECISION', `${cmd.actionType} is already safe_auto`));
      }
      if (
        NEVER_AUTO_ACTION_TYPES.includes(cmd.actionType) ||
        ctx.config.actions[cmd.actionType].tier === 'human_only'
      ) {
        policyCheck(false, 'never_auto', `${cmd.actionType} always needs a person`);
        return ok(events);
      }
      const version = nextVersion();
      const pending = s.autonomySuggestions.find(
        (a) => a.actionType === cmd.actionType && a.status === 'pending',
      );
      policyCheck(true, 'lead_promotes', cmd.reason);
      emit(
        'ActionTypePromoted',
        {
          actionType: cmd.actionType,
          fromTier: from,
          toTier: 'safe_auto',
          version,
          reason: cmd.reason,
        },
        staffId,
      );
      emit(
        'PolicyVersionPublished',
        {
          policy: {
            version,
            createdAt: iso(now),
            approvedBy: staffId ?? '',
            changes: [{ kind: 'action_tier', actionType: cmd.actionType, tier: 'safe_auto' }],
            reason: cmd.reason,
            origin: { kind: 'autonomy_promotion', ref: pending?.id ?? cmd.actionType },
          },
        },
        staffId,
      );
      return ok(events);
    }
    case 'DismissAutonomySuggestion': {
      const suggestion = s.autonomySuggestions.find((a) => a.id === cmd.suggestionId);
      if (!suggestion) {
        return err(domainError('UNKNOWN_SUGGESTION', `No autonomy suggestion ${cmd.suggestionId}`));
      }
      if (suggestion.status !== 'pending') {
        return err(domainError('INVALID_DECISION', `Autonomy suggestion is ${suggestion.status}`));
      }
      policyCheck(true, 'lead_dismisses', cmd.reason);
      emit(
        'AutonomySuggestionDismissed',
        { suggestionId: suggestion.id, reason: cmd.reason },
        staffId,
      );
      return ok(events);
    }
  }
};

const setAutonomy = (
  list: readonly AutonomySuggestion[],
  test: (a: AutonomySuggestion) => boolean,
  status: AutonomySuggestion['status'],
): AutonomySuggestion[] => list.map((a) => (test(a) ? { ...a, status } : a));

export const evolveLearning = (state: LearningState, event: LearningEvent): LearningState => {
  const s = { ...state, version: state.version + 1 };
  switch (event.type) {
    case 'DecisionObserved': {
      const decisions = [...s.decisions, event.payload.decision];
      return { ...s, decisions, stats: [...computeAutonomyStats(decisions)] };
    }
    case 'RuleSuggested':
      return { ...s, suggestions: [...s.suggestions, event.payload.suggestion] };
    case 'RuleSuggestionDecided':
      return {
        ...s,
        suggestions: s.suggestions.map((x) =>
          x.id === event.payload.suggestionId
            ? {
                ...x,
                status: event.payload.approved ? 'approved' : 'rejected',
                decidedBy: event.actorId,
                decidedAt: event.occurredAt,
                reason: event.payload.reason,
              }
            : x,
        ),
      };
    case 'AutonomySuggested':
      return { ...s, autonomySuggestions: [...s.autonomySuggestions, event.payload.suggestion] };
    case 'AutonomySuggestionDismissed':
      return {
        ...s,
        autonomySuggestions: setAutonomy(
          s.autonomySuggestions,
          (a) => a.id === event.payload.suggestionId,
          'dismissed',
        ),
      };
    case 'ActionTypePromoted':
      return {
        ...s,
        promoted: s.promoted.includes(event.payload.actionType)
          ? s.promoted
          : [...s.promoted, event.payload.actionType],
        autonomySuggestions: setAutonomy(
          s.autonomySuggestions,
          (a) => a.actionType === event.payload.actionType && a.status === 'pending',
          'promoted',
        ),
      };
    case 'PolicyVersionPublished':
      return { ...s, policyVersions: [...s.policyVersions, event.payload.policy] };
    case 'LearningPolicyEvaluated':
      return s;
  }
};

export const replayLearning = (events: readonly LearningEvent[]): LearningState =>
  events.reduce(evolveLearning, initialLearningState());
