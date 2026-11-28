import type { Plan, Priority, ProblemCategory } from '@arbio-station/contracts';
import type { InterpretationLike, ProblemMention, Urgency } from './interpretation.js';
import type { Claim, PlannerIntent, PlannerOutput } from './plan-guard.js';
import { sanitizeText } from './sanitize.js';
import type { ContextSnapshot } from './snapshot.js';

/**
 * rules@1 — the deterministic fallback planner (A-003). It runs when no model is configured or
 * the provider fails, and the run is then marked `degraded`. It is deliberately conservative:
 * it acknowledges, opens a work order for physical faults, looks things up read-only, schedules
 * follow-ups and hands everything that needs judgement to a human with a machine-readable
 * reason. Its output goes through the same guard as the LLM's.
 */
export const RULES_PLANNER_ID = 'rules@1';

const REPAIR: ReadonlySet<ProblemCategory> = new Set([
  'heating_hot_water',
  'water',
  'power',
  'equipment',
  'internet',
  'pests',
  'mould_damp',
  'safety',
]);

const PRIORITY_OF: Readonly<Record<Urgency, Priority | null>> = {
  emergency: 'urgent',
  high: 'high',
  normal: 'medium',
  low: null,
};

type Lang = 'en' | 'de' | 'it' | 'fr';
const langOf = (l: string | null): Lang => {
  const base = (l ?? 'en').slice(0, 2);
  return base === 'de' || base === 'it' || base === 'fr' ? base : 'en';
};

/** Guest-safe templates. They never claim an action happened or promise an outcome. */
const REPLIES: Readonly<Record<'ack' | 'status' | 'safety' | 'human', Record<Lang, string>>> = {
  ack: {
    en: 'Thank you, we have received your message. Our team will get back to you here as soon as possible.',
    de: 'Vielen Dank, wir haben Ihre Nachricht erhalten. Unser Team meldet sich hier so schnell wie möglich bei Ihnen.',
    it: 'Grazie, abbiamo ricevuto il suo messaggio. Il nostro team le risponderà qui il prima possibile.',
    fr: 'Merci, nous avons bien reçu votre message. Notre équipe vous répondra ici dès que possible.',
  },
  status: {
    en: 'Thank you for your patience. Your request is open with our team and we will update you here as soon as we have news.',
    de: 'Vielen Dank für Ihre Geduld. Ihr Anliegen liegt bei unserem Team, wir melden uns hier, sobald es Neuigkeiten gibt.',
    it: 'Grazie per la pazienza. La sua richiesta è in carico al nostro team: la aggiorneremo qui appena avremo novità.',
    fr: 'Merci de votre patience. Votre demande est suivie par notre équipe, nous vous tiendrons informé ici dès que possible.',
  },
  safety: {
    en: 'If you smell gas or see smoke or fire: leave the apartment, do not use light switches or open flames, and call 112. We are escalating this to our team right now.',
    de: 'Wenn Sie Gas riechen oder Rauch oder Feuer sehen: Verlassen Sie die Wohnung, betätigen Sie keine Lichtschalter, kein offenes Feuer, und rufen Sie 112 an. Wir geben das sofort an unser Team weiter.',
    it: 'Se sente odore di gas o vede fumo o fuoco: lasci l’appartamento, non usi interruttori né fiamme libere e chiami il 112. Stiamo segnalando subito la situazione al nostro team.',
    fr: 'Si vous sentez une odeur de gaz ou voyez de la fumée ou du feu : quittez l’appartement, n’utilisez ni interrupteurs ni flamme, et appelez le 112. Nous alertons immédiatement notre équipe.',
  },
  human: {
    en: 'Thank you. A member of our team will take care of this personally and get back to you here.',
    de: 'Vielen Dank. Eine Kollegin oder ein Kollege aus unserem Team kümmert sich persönlich darum und meldet sich hier.',
    it: 'Grazie. Una persona del nostro team se ne occuperà personalmente e le risponderà qui.',
    fr: 'Merci. Un membre de notre équipe va s’en occuper personnellement et vous répondra ici.',
  },
};

export interface RulesPlanInput {
  readonly snapshot: ContextSnapshot;
  readonly interpretation: InterpretationLike | null;
  readonly triggerTurnId: string | null;
  readonly triggerKind: string;
  readonly reason: string;
}

const citeFor = (snapshot: ContextSnapshot): string[] => {
  const usable = snapshot.evidence.filter((e) => !e.quarantined);
  const preferred = [
    ...usable.filter((e) => e.sourceType === 'message' || e.sourceType === 'conversation'),
    ...usable.filter((e) => e.sourceType !== 'message' && e.sourceType !== 'conversation'),
  ];
  return preferred.slice(0, 2).map((e) => e.evidenceId);
};

const describe = (p: ProblemMention) =>
  `${p.object.label ?? p.category}: ${p.symptom}${p.status === 'still_broken' ? ' (still)' : p.status === 'resolved' ? ' (guest says fixed; unverified)' : ''}`;

export const planWithRules = (input: RulesPlanInput): PlannerOutput => {
  const { snapshot, interpretation } = input;
  const problems = interpretation?.problems ?? [];
  const intents = interpretation?.intents ?? [];
  const lang = langOf(interpretation?.language ?? snapshot.stay?.language ?? null);
  const evidence = citeFor(snapshot);
  const actions: PlannerIntent[] = [];
  const followups: Plan['followups'] = [];
  const evidenceNeeded: Plan['evidenceNeeded'] = [];
  const claims: Claim[] = [];
  const unhandled: string[] = [];
  let humanReason: Plan['humanReason'] = null;
  let humanReasonDetail: string | null = null;
  const handOff = (reason: NonNullable<Plan['humanReason']>, detail: string) => {
    if (humanReason) return;
    humanReason = reason;
    humanReasonDetail = detail;
  };

  const caseScope = {
    ...(snapshot.case ? { caseId: snapshot.case.id } : {}),
    ...(snapshot.subject.problemId ? { problemId: snapshot.subject.problemId } : {}),
  };
  const priority = PRIORITY_OF[interpretation?.urgency ?? 'low'];
  const active = problems.filter((p) => p.status === 'reported' || p.status === 'still_broken');
  const safety = problems.some((p) => p.safetyRisk) || snapshot.problems.some((p) => p.safetyRisk);

  if (safety) {
    handOff('safety', 'Safety risk reported (rules@1): a human must take ownership immediately.');
  }
  const repairs = active.filter((p) => REPAIR.has(p.category));
  if (repairs.length > 0) {
    actions.push({
      toolId: 'maintenance.create_work_order',
      input: {
        ...caseScope,
        ...(snapshot.stay?.unitId ? { unitId: snapshot.stay.unitId } : {}),
        priority: priority ?? 'medium',
        problems: repairs.map((p) => ({
          category: p.category,
          objectLabel: p.object.label,
          symptom: p.symptom,
          room: p.room,
        })),
      },
      rationale: `Guest reports ${repairs.map(describe).join('; ')}.`,
      evidenceIds: evidence,
      expectedOutcome: 'A maintenance work order exists for the reported fault.',
    });
    followups.push({
      kind: 'sla_check',
      dueInMinutes: safety ? 15 : 30,
      description: 'Check the work order was accepted and the guest was updated.',
    });
  }
  if (active.some((p) => p.category === 'access') && snapshot.stay?.unitId) {
    actions.push({
      toolId: 'locks.get_lock_status',
      input: { unitId: snapshot.stay.unitId },
      rationale: 'Guest reports an access problem; check the lock state first (read-only).',
      evidenceIds: evidence,
      expectedOutcome: 'Current lock / battery state is known.',
    });
  }
  for (const p of problems.filter((x) => x.status === 'resolved')) {
    followups.push({
      kind: 'verify_fix',
      dueInMinutes: 60,
      description: `Verify "${p.object.label ?? p.category}" is really fixed (guest claim only).`,
    });
  }
  const requests = problems.filter((p) => p.status === 'requested');
  for (const p of requests) {
    if (p.category === 'compensation' || p.category === 'relocation') {
      handOff(
        'policy',
        `Guest asks for ${p.object.label ?? p.category}; this needs a human decision.`,
      );
    } else if (p.category === 'stay_change' && snapshot.stay?.reservationId) {
      if (!actions.some((a) => a.toolId === 'pms.get_reservation')) {
        actions.push({
          toolId: 'pms.get_reservation',
          input: { reservationId: snapshot.stay.reservationId },
          rationale: 'Stay change requested; read the reservation and neighbouring bookings.',
          evidenceIds: evidence,
          expectedOutcome: 'Current reservation dates and the next arrival are known.',
        });
      }
      evidenceNeeded.push({
        question: 'Is the unit free for the requested time, and does policy allow it?',
        sourceTypes: ['reservation', 'cleaning_job', 'policy'],
      });
      unhandled.push('stay change decision');
    } else {
      evidenceNeeded.push({
        question: sanitizeText(p.quote).text.slice(0, 500) || `Request: ${p.object.label}`,
        sourceTypes: ['knowledge_article', 'unit', 'property', 'policy'],
      });
      unhandled.push(`request: ${p.object.label ?? p.category}`);
    }
  }
  for (const i of intents) {
    if (i.kind === 'request_human') handOff('guest_request', 'The guest asked for a person.');
    if (i.kind === 'request_compensation') handOff('policy', 'Compensation requests need a human.');
    if (i.kind === 'ask_question' && i.problemRef === null) {
      evidenceNeeded.push({
        question: sanitizeText(i.text).text.slice(0, 500) || 'Guest question',
        sourceTypes: ['knowledge_article', 'unit', 'property', 'policy'],
      });
      unhandled.push('guest question');
    }
    if (i.kind === 'complaint') unhandled.push('complaint');
    if (i.kind === 'ask_status') {
      followups.push({
        kind: 'contact_guest',
        dueInMinutes: 30,
        description: 'Guest asked for news: send a real status update.',
      });
    }
  }
  if (active.some((p) => p.category === 'noise')) unhandled.push('noise / neighbour issue');
  if (unhandled.length > 0) {
    handOff(
      'provider_outage',
      `Running on rules@1 (${input.reason}); needs human judgement: ${[...new Set(unhandled)].join(', ')}.`,
    );
  }

  const recognized = problems.length > 0 || intents.some((i) => i.kind !== 'other');
  const citable = [...(input.triggerTurnId ? [input.triggerTurnId] : []), ...evidence.slice(0, 1)];
  for (const p of problems) {
    if (citable.length > 0) claims.push({ text: `Guest: ${describe(p)}`, citations: citable });
  }
  const asksStatus = intents.some((i) => i.kind === 'ask_status');
  const reply = safety
    ? REPLIES.safety[lang]
    : humanReason
      ? REPLIES.human[lang]
      : asksStatus && problems.length === 0
        ? REPLIES.status[lang]
        : REPLIES.ack[lang];
  const summary =
    problems.length > 0
      ? `Guest turn (${input.triggerKind}): ${problems.map(describe).join('; ')}.`
      : `Guest turn (${input.triggerKind}): ${intents.map((i) => i.kind).join(', ') || 'no clear intent'}.`;

  return {
    problemUpdate:
      snapshot.subject.problemId || problems.length > 0
        ? {
            problemId: snapshot.subject.problemId,
            summary: summary.slice(0, 2000),
            factsChanged: [
              ...(active.length > 0 ? ['symptoms'] : []),
              ...(problems.some((p) => p.status === 'resolved') ? ['guest_claims_fixed'] : []),
              ...(requests.length > 0 ? ['guest_requests'] : []),
            ],
            priority,
          }
        : null,
    evidenceNeeded: evidenceNeeded.slice(0, 5),
    proposedActions: actions,
    followups,
    confidence: !recognized ? 0.2 : humanReason ? 0.35 : 0.55,
    humanReason,
    humanReasonDetail,
    guestReply: input.triggerTurnId || interpretation ? { text: reply, language: lang } : null,
    claims,
  };
};
