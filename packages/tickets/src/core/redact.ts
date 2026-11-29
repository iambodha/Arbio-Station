import type { ArbioDataSource } from '../data/source.js';
import { backupKeyBoxCodes } from '../detectors/lock-battery.js';
import type { Decision, Proposal, ProposalStep } from '../domain/agent.js';
import type { Case, ExternalOutcome } from '../domain/case.js';
import type { Command, ProposedCase, SubticketDraft } from '../domain/commands.js';
import type { ActionParams } from '../domain/common.js';
import type { PriorityAssessment } from '../domain/priority.js';

/**
 * Free text from outside (extraction summaries, partner notes, guest statements, staff notes)
 * is cleaned BEFORE it becomes an event: events are append-only and hash-chained, so nothing
 * that must not be stored may ever reach them (SECURITY.md). Removed:
 * - guest names of the reservations involved ("the guest"),
 * - e-mail addresses and phone numbers,
 * - anything that looks like an access code (4–6 digits, optionally with #),
 * - every secret the data pack holds, by exact match (access codes, default lock codes, key
 *   box codes, wifi passwords), so non-numeric secrets are caught too.
 * Longer numbers (job ids, amounts with decimals, dates, times) stay.
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+|\b00)\d[\d ()/-]{6,}\d|\b0\d{2,5}[ /-]\d[\d -]{4,}\d/g;
const CODE = /(?<![\w.:/-])\d{4,6}#?(?![\w.:/-])/g;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const guestNamesOf = (
  data: ArbioDataSource,
  reservationIds: readonly string[],
): string[] => {
  const names = new Set<string>();
  for (const id of reservationIds) {
    const g = data.reservation(id)?.guest;
    if (!g) continue;
    for (const n of [g.fullName, g.firstName, g.lastName])
      if (n.trim().length > 1) names.add(n.trim());
  }
  // Longest first, so "Arjun Mehta" goes before "Arjun".
  return [...names].sort((a, b) => b.length - a.length);
};

const secretsCache = new WeakMap<ArbioDataSource, readonly string[]>();

const stringAt = (value: unknown, path: readonly string[]): string | null => {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' ? current : null;
};

/** Every secret the data pack holds (never logged or stored; used to strip them from text). */
export const packSecretsOf = (data: ArbioDataSource): readonly string[] => {
  const cached = secretsCache.get(data);
  if (cached) return cached;
  const out = new Set<string>();
  for (const unit of data.units()) {
    const wifi = stringAt(unit, ['profile', 'wifiDetails', 'password']);
    if (wifi) out.add(wifi);
    const steps = (unit as { accessInfo?: { checkInSteps?: unknown } }).accessInfo?.checkInSteps;
    if (Array.isArray(steps)) {
      for (const step of steps) {
        const code = stringAt(step, ['lock', 'defaultCode']);
        if (code) out.add(code);
      }
    }
    for (const c of backupKeyBoxCodes(unit.resourceId, data)) out.add(c.code);
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      for (const c of data.accessCodesForReservation(r.resourceId)) out.add(c.code);
    }
  }
  const secrets = [...out].filter((s) => s.trim().length >= 4).sort((a, b) => b.length - a.length);
  secretsCache.set(data, secrets);
  return secrets;
};

export const redactText = (text: string, names: readonly string[] = []): string => {
  let out = text.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
  for (const name of names)
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(name)}(?![\\p{L}\\p{N}\\p{M}])`, 'gu'),
      'the guest',
    );
  return out.replace(CODE, '[code]');
};

/** redactText plus the pack's own secrets (exact match), for text that becomes an event. */
export const redactForEvent = (
  text: string,
  data: ArbioDataSource,
  reservationIds: readonly string[],
): string => {
  let out = text;
  for (const secret of packSecretsOf(data)) out = out.split(secret).join('[code]');
  return redactText(out, guestNamesOf(data, reservationIds));
};

const STRUCTURED_PARAM_KEY =
  /^(?:.*Id|templateKey|language|channel|kind|type|state|status|team|priority|category|currency)$/i;
const STRUCTURED_EDIT_KEY =
  /^(?:.*Id|templateKey|language|channel|kind|type|actionType|jobType|state|status|team|owningTeam|toTeam|assignee|toAssignee|priority|previousPriority|category|childCategory|currency|tier|scope|severity|tip|waitingReason|relation|precision|etaPrecision)$/i;
const STRUCTURED_ID_VALUE = /^[a-z]{2,5}-[a-z0-9-]+$/i;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/**
 * The command with every free-text field cleaned (see above). Applied once in decide(), so no
 * handler can store raw outside text.
 */
export const redactCommand = (
  command: Command,
  state: Case | null,
  data: ArbioDataSource,
): Command => {
  const reservations = [...(state?.refs.reservationIds ?? [])];
  const secrets = new Set(packSecretsOf(data));
  const isStructuredId = (value: string): boolean =>
    STRUCTURED_ID_VALUE.test(value) && !secrets.has(value);
  const clean = (text: string, extra: readonly string[] = []) =>
    redactForEvent(text, data, [...reservations, ...extra]);
  const opt = (text: string | undefined, extra: readonly string[] = []) =>
    text === undefined ? undefined : clean(text, extra);
  const cleanParams = (params: ActionParams, extra: readonly string[] = []): ActionParams => {
    const paramExtra =
      typeof params.reservationId === 'string' ? [...extra, params.reservationId] : extra;
    return Object.fromEntries(
      Object.entries(params)
        .filter(([key]) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
        .map(([key, value]) => [
          key,
          typeof value !== 'string' || STRUCTURED_PARAM_KEY.test(key) || isStructuredId(value)
            ? value
            : clip(clean(value, paramExtra), 1000),
        ]),
    );
  };
  const cleanSubticket = (
    subticket: SubticketDraft,
    extra: readonly string[] = [],
  ): SubticketDraft => ({
    ...subticket,
    description: clip(clean(subticket.description, extra), 1000),
  });
  const cleanProposedCase = (
    proposal: ProposedCase,
    extra: readonly string[] = [],
  ): ProposedCase => {
    const caseExtra = [...extra, ...proposal.affectedReservations.map((r) => r.reservationId)];
    return {
      ...proposal,
      title: clean(proposal.title, caseExtra),
      subtickets: proposal.subtickets.map((s) => cleanSubticket(s, caseExtra)),
      warnings: proposal.warnings.map((w) => ({ ...w, message: clean(w.message, caseExtra) })),
      notes: proposal.notes.map((n) => clean(n, caseExtra)),
    };
  };
  const cleanAssessment = (
    assessment: PriorityAssessment,
    extra: readonly string[] = [],
  ): PriorityAssessment => ({
    ...assessment,
    reasons: assessment.reasons.map((r) => ({ ...r, text: clean(r.text, extra) })),
    relocation:
      assessment.relocation && assessment.relocation.downgradeNote !== null
        ? {
            ...assessment.relocation,
            downgradeNote: clean(assessment.relocation.downgradeNote, extra),
          }
        : assessment.relocation,
  });
  const stepReservations = (steps: readonly ProposalStep[]): string[] =>
    steps.flatMap((step) => {
      switch (step.kind) {
        case 'open_ticket':
          return step.proposal.affectedReservations.map((r) => r.reservationId);
        case 'propose_action':
          return typeof step.params.reservationId === 'string' ? [step.params.reservationId] : [];
        case 'guest_message':
          return [step.reservationId];
        default:
          return [];
      }
    });
  const cleanStep = (step: ProposalStep, extra: readonly string[] = []): ProposalStep => {
    switch (step.kind) {
      case 'open_ticket':
        return { ...step, proposal: cleanProposedCase(step.proposal, extra) };
      case 'open_subticket':
        return { ...step, subticket: cleanSubticket(step.subticket, extra) };
      case 'set_owner':
        return { ...step, reason: clean(step.reason, extra) };
      case 'set_priority':
        return { ...step, assessment: cleanAssessment(step.assessment, extra) };
      case 'propose_action': {
        const stepExtra =
          typeof step.params.reservationId === 'string'
            ? [...extra, step.params.reservationId]
            : extra;
        return {
          ...step,
          params: cleanParams(step.params, stepExtra),
          reason: clean(step.reason, stepExtra),
        };
      }
      case 'guest_message':
        return step;
    }
  };
  const cleanProposal = (proposal: Proposal): Proposal => {
    const extra = stepReservations([
      ...proposal.steps,
      ...proposal.alternatives.flatMap((a) => a.steps),
    ]);
    return {
      ...proposal,
      title: clip(clean(proposal.title, extra), 200),
      summary: clip(clean(proposal.summary, extra), 500),
      steps: proposal.steps.map((s) => cleanStep(s, extra)),
      alternatives: proposal.alternatives.map((a) => ({
        ...a,
        label: clean(a.label, extra),
        steps: a.steps.map((s) => cleanStep(s, extra)),
      })),
      reasons: proposal.reasons.map((r) => ({ ...r, text: clean(r.text, extra) })),
    };
  };
  const cleanDecision = (decision: Decision): Decision => {
    const cleanEditScalar = (
      path: string,
      value: Decision['edits'][number]['to'],
    ): Decision['edits'][number]['to'] => {
      if (typeof value !== 'string') return value;
      const leaf =
        path
          .split('.')
          .filter((s) => s.length > 0)
          .at(-1) ?? path;
      if (STRUCTURED_EDIT_KEY.test(leaf) || isStructuredId(value)) return value;
      return clean(value);
    };
    return {
      ...decision,
      reason: decision.reason === null ? null : clip(clean(decision.reason), 1000),
      edits: decision.edits.map((e) => ({
        ...e,
        from: cleanEditScalar(e.path, e.from),
        to: cleanEditScalar(e.path, e.to),
      })),
    };
  };
  switch (command.type) {
    case 'ExecuteAction': {
      const result = opt(command.result);
      const base = result === undefined ? command : { ...command, result };
      const proof = base.proof;
      if (!proof) return base;
      if (proof.kind === 'human_assertion')
        return {
          ...base,
          proof: {
            ...proof,
            assertion: { ...proof.assertion, statement: clean(proof.assertion.statement) },
          },
        };
      // Retain only evidence identifiers in legacy receipts; raw provider responses belong
      // in the restricted evidence store, not legacy searchable ticket snapshots.
      return { ...base, proof: { ...proof, receipt: { ...proof.receipt, result: null } } };
    }
    case 'OpenCaseFromGuestCase':
    case 'UpdateFacts': {
      const g = command.guestCase;
      const extra = [g.reservationId];
      return {
        ...command,
        guestCase: {
          ...g,
          title: clean(g.title, extra),
          summary: clean(g.summary, extra),
          symptoms: g.symptoms.map((s) => clean(s, extra)),
          selfHelpTried: g.selfHelpTried.map((s) => clean(s, extra)),
          guestRequests: g.guestRequests.map((r) =>
            r.detail === undefined ? r : { ...r, detail: clean(r.detail, extra) },
          ),
        },
      };
    }
    case 'OpenProactiveCase':
      return { ...command, proposal: cleanProposedCase(command.proposal) };
    case 'OpenSubticket':
      return { ...command, subticket: cleanSubticket(command.subticket) };
    case 'ApplyPriorityAssessment':
      return { ...command, assessment: cleanAssessment(command.assessment) };
    case 'RecordProposal':
      return { ...command, proposal: cleanProposal(command.proposal) };
    case 'RecordDecision':
      return { ...command, decision: cleanDecision(command.decision) };
    case 'AddInternalNote':
      return { ...command, text: clean(command.text) };
    case 'RecordExternalReport': {
      const outcome: ExternalOutcome =
        command.outcome.kind === 'visit_options'
          ? {
              ...command.outcome,
              options: command.outcome.options.map((o) => ({ ...o, label: clean(o.label) })),
            }
          : command.outcome;
      return { ...command, outcome, text: clean(command.text) };
    }
    case 'ProposeAction': {
      const extra =
        typeof command.params.reservationId === 'string' ? [command.params.reservationId] : [];
      return {
        ...command,
        params: cleanParams(command.params, extra),
        reason: clip(clean(command.reason, extra), 1000),
      };
    }
    case 'GuestReportsFixed':
    case 'GuestAnswers': {
      const text = opt(command.text, [command.reservationId]);
      return text === undefined ? command : { ...command, text };
    }
    case 'GuestReportsStillBroken':
      return { ...command, text: clean(command.text, [command.reservationId]) };
    case 'ConfirmFix':
    case 'RecordJobChange': {
      const note = opt(command.note);
      return note === undefined ? command : { ...command, note };
    }
    case 'ChangePriority':
      return {
        ...command,
        reason: clean(command.reason),
        reasons: command.reasons.map((reason) => clean(reason)),
      };
    case 'BlockSubticket':
      return { ...command, reason: clean(command.reason) };
    case 'CompleteSubticket': {
      const outcome = opt(command.outcome);
      return outcome === undefined ? command : { ...command, outcome };
    }
    case 'RequestOwnerConsent':
      return { ...command, purpose: clean(command.purpose) };
    case 'RecordOwnerReply': {
      const text = opt(command.text);
      return text === undefined ? command : { ...command, text };
    }
    case 'LinkReservation':
      return { ...command, reason: clean(command.reason, [command.reservationId]) };
    case 'SetExpectedResolution':
      return { ...command, reason: clean(command.reason) };
    case 'RaiseWarning':
      return { ...command, message: clean(command.message) };
    case 'ChangeStatus':
    case 'ReleaseTicket':
    case 'DeclineHandover':
    case 'HandOverTicket':
    case 'CancelSubticket':
    case 'Reopen':
    case 'Cancel':
    case 'RejectAction':
    case 'OverrideOwnerConsent':
      return { ...command, reason: clean(command.reason) };
    default:
      return command;
  }
};
