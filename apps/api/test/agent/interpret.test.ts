import { ProblemFingerprintSchema } from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import {
  createContextAssembler,
  createTurnInterpreter,
  interpretTurnRules,
} from '../../src/agent/index.js';
import { fakeError } from '../../src/llm/index.js';
import { NOW, scenario, staffCtx, worldOf } from './fixtures.js';
import { fakeGateway, noLlm } from './plans.js';

const rules = (
  text: string,
  fallback: Parameters<typeof interpretTurnRules>[1]['fallbackObject'] = null,
) => interpretTurnRules(text, { fallbackObject: fallback, languageHint: null });

const brief = (r: ReturnType<typeof rules>) =>
  r.problems.map(
    (p) =>
      `${p.object.label}|${p.category}|${p.status}|${p.symptom}${p.safetyRisk ? '|SAFETY' : ''}`,
  );

describe('interpretTurn rules@1: multi-intent and negation (V-009)', () => {
  it('treats a spoken linen location question without punctuation as Q&A, preserving delivery requests', () => {
    const question = rules('where can I find the extra blankets in my apartment');
    expect(question.problems).toEqual([]);
    expect(question.intents.map((i) => i.kind)).toContain('ask_question');
    expect(rules('Please bring extra blankets').intents.map((i) => i.kind)).toContain(
      'request_change',
    );
  });
  it('"the wifi is back but the oven still smells of gas" keeps both meanings', () => {
    const r = rules('The wifi is back but the oven still smells of gas!');
    expect(brief(r)).toEqual([
      'wifi|internet|resolved|reported fixed',
      'oven|safety|still_broken|gas smell|SAFETY',
    ]);
    expect(r.intents.map((i) => [i.kind, i.problemRef])).toEqual([
      ['report_fixed', 'p1'],
      ['report_still_broken', 'p2'],
    ]);
    expect(r.urgency).toBe('emergency');
    expect(r.language).toBe('en');
  });

  it('negation: "not back yet" is still broken, never a fix claim', () => {
    expect(brief(rules('The wifi is not back yet.'))).toEqual([
      'wifi|internet|still_broken|wifi issue',
    ]);
    expect(rules('The heating is not working and there is no hot water')).toMatchObject({
      problems: [
        { object: { label: 'heating' }, status: 'reported', symptom: 'not working' },
        { object: { label: 'hot water' }, status: 'reported', symptom: 'no hot water' },
      ],
    });
  });

  it('two objects of the same category are two problems (A-014)', () => {
    const r = rules('The dishwasher is broken. The oven does not heat either, it stays cold.');
    expect(r.problems.map((p) => [p.object.label, p.category])).toEqual([
      ['dishwasher', 'equipment'],
      ['oven', 'equipment'],
    ]);
  });

  it('German and Italian turns, requests and questions', () => {
    const de = rules('Die Heizung funktioniert wieder, aber das WLAN geht nicht.');
    expect(de.language).toBe('de');
    expect(brief(de)).toEqual([
      'heating|heating_hot_water|resolved|reported fixed',
      'wifi|internet|reported|not working',
    ]);
    const it = rules('E sarebbe possibile avere anche un seggiolone? Grazie!');
    expect(it.language).toBe('it');
    expect(it.problems[0]).toMatchObject({ category: 'item_request', status: 'requested' });
    expect(it.intents.map((i) => i.kind)).toEqual(['request_change', 'thanks']);
    const late = rules('Hallo, können wir nun bis 13 Uhr bleiben oder nicht? Wir müssen packen.');
    expect(late.problems[0]).toMatchObject({ category: 'stay_change', status: 'requested' });
  });

  it('status questions and follow-ups inherit the case object', () => {
    const r = rules('Still nothing. Is there anything else I can try?', {
      category: 'internet',
      label: 'wifi',
      kind: 'service',
    });
    expect(brief(r)).toEqual(['wifi|internet|still_broken|not working']);
    expect(r.intents.map((i) => i.kind)).toEqual(['report_still_broken', 'ask_question']);
    expect(rules('Any news? We would like to shower before going out.').intents[0]?.kind).toBe(
      'ask_status',
    );
    expect(rules('Can I speak to a real person please?').intents.map((i) => i.kind)).toContain(
      'request_human',
    );
  });

  it('positive statements are not problems', () => {
    expect(rules('Wifi is super fast, thanks!').problems).toEqual([]);
  });

  it('negated resolved phrases ("not working now", "isn\'t working now", "not sorted") never classify as resolved', () => {
    const baby = rules('The heating is not working now, we have a baby');
    expect(brief(baby)).toEqual(['heating|heating_hot_water|reported|not working']);
    expect(baby.problems[0]?.vulnerableGuests).toBe(true);
    expect(baby.intents.map((i) => [i.kind, i.problemRef])).toEqual([['report_problem', 'p1']]);
    expect(baby.urgency).toBe('high');

    const lock = rules("The lock isn't working now");
    expect(brief(lock)).toEqual(['door lock|access|reported|not working']);
    expect(lock.intents.map((i) => [i.kind, i.problemRef])).toEqual([['report_problem', 'p1']]);
    expect(lock.urgency).toBe('normal');

    const lockout = rules("The lock isn't working now and we are locked out");
    expect(lockout.intents.map((i) => i.kind)).toContain('report_problem');
    expect(lockout.intents.map((i) => i.kind)).not.toContain('report_fixed');
    expect(lockout.urgency).toBe('high');

    expect(brief(rules('The boiler is not sorted'))).toEqual([
      'heating|heating_hot_water|still_broken|heating issue',
    ]);
    expect(brief(rules('The wifi is not resolved'))).toEqual([
      'wifi|internet|still_broken|wifi issue',
    ]);
    expect(brief(rules('The heating is not all good now'))).toEqual([
      'heating|heating_hot_water|still_broken|heating issue',
    ]);
    expect(brief(rules("The dishwasher doesn't work now"))).toEqual([
      'dishwasher|equipment|reported|not working',
    ]);
  });

  it('classifies lock/intercom/STT blinking or linking red faults as high-urgency access problems', () => {
    const lock = rules("The door lock is blinking red and won't open.");
    expect(lock.problems[0]).toMatchObject({
      category: 'access',
      status: 'reported',
    });
    expect(lock.urgency).toBe('high');
    expect(lock.intents.map((i) => i.kind)).toContain('report_problem');

    const stt = rules("The door is linking red and won't unlock.");
    expect(stt.problems[0]).toMatchObject({
      category: 'access',
      status: 'reported',
    });
    expect(stt.urgency).toBe('high');

    for (const text of [
      'The Nuki smart lock is jammed.',
      'The intercom buzzer is stuck and will not open.',
    ]) {
      const r = rules(text);
      expect(r.problems[0]?.category).toBe('access');
      expect(r.urgency).toBe('high');
    }
  });

  it('recognizes German/multilingual heating, hot water, plumbing, lock, power and Wi-Fi repairs', () => {
    expect(rules('Das Warmwasser geht nicht, es ist eiskalt.').problems[0]).toMatchObject({
      category: 'heating_hot_water',
      status: 'reported',
    });
    expect(rules('Das Wasserrohr hat ein Leck im Bad.').problems[0]).toMatchObject({
      category: 'water',
      status: 'reported',
      symptom: 'leaking',
    });
    const flood = rules('Hilfe, Überschwemmung in der Küche!');
    expect(flood.problems[0]).toMatchObject({ category: 'safety', safetyRisk: true });
    expect(flood.urgency).toBe('emergency');

    const deLock = rules('Das Schloss an der Tür klemmt, der Schlüssel geht nicht auf.');
    expect(deLock.problems[0]?.category).toBe('access');
    expect(deLock.urgency).toBe('high');

    expect(rules('Wir haben einen Stromausfall in der Wohnung.').problems[0]).toMatchObject({
      category: 'power',
      status: 'reported',
    });
    expect(rules('Kein WLAN, Router ist kaputt.').problems[0]).toMatchObject({
      category: 'internet',
      status: 'reported',
    });
  });

  it('classifies pure informational questions without faults as ask_question only, while preserving mixed turns', () => {
    for (const q of [
      'What is the Wi-Fi name?',
      "What's the Wi-Fi?",
      'When is check-out?',
      'Where is parking?',
    ]) {
      const r = rules(q);
      expect(r.problems, q).toEqual([]);
      expect(
        r.intents.map((i) => i.kind),
        q,
      ).toEqual(['ask_question']);
      expect(r.urgency, q).toBe('low');
    }

    const mixed = rules("What's the Wi-Fi name, and the heating is broken?");
    expect(mixed.intents.map((i) => i.kind)).toEqual(['ask_question', 'report_problem']);
    expect(mixed.problems).toHaveLength(1);
    expect(mixed.problems[0]).toMatchObject({
      category: 'heating_hot_water',
      status: 'reported',
    });

    for (const fault of [
      'The Wi-Fi is not working.',
      'Why is the Wi-Fi down?',
      'The Wi-Fi is very slow.',
      "I can't connect to the Wi-Fi.",
      'Kein WLAN.',
    ]) {
      const r = rules(fault);
      expect(r.problems[0]?.category, fault).toBe('internet');
    }
  });
});

describe('interpretTurn service (LLM primary, rules fallback, safety floor)', () => {
  const s09 = scenario('S09');
  const snapshot = () =>
    createContextAssembler(worldOf([s09])).assembleContext(staffCtx(), {
      subject: { caseId: s09.caseId },
      role: 'agent',
      purpose: 'plan',
    });
  const turn = {
    turnId: 'trn_t0000001',
    text: 'The wifi is back but the oven still smells of gas',
    language: null,
    observedAt: NOW,
  };

  it('degraded rules output carries fingerprints W3a can correlate on', async () => {
    const r = await createTurnInterpreter({ gateway: noLlm() }).interpretTurn(
      await snapshot(),
      turn,
    );
    expect(r).toMatchObject({ interpreterId: 'rules@1', degraded: true });
    for (const p of r.problems) {
      expect(ProblemFingerprintSchema.safeParse(p.fingerprint).success).toBe(true);
      expect(p.fingerprint.location.unitId).toBe(s09.unit.id);
    }
    expect(r.problems[0]).toMatchObject({ requiresConfirmation: true, status: 'resolved' });
    expect(r.problems[0]?.fingerprint.observedUntil).toBe(NOW);
  });

  it('uses the model when available, and adds a safety mention the model missed', async () => {
    const { gateway } = fakeGateway(() => ({
      problems: [
        {
          ref: 'p1',
          category: 'internet',
          object: { kind: 'service', label: 'wifi' },
          room: null,
          symptom: 'reported fixed',
          status: 'resolved',
          since: null,
          safetyRisk: false,
          vulnerableGuests: false,
          quote: 'The wifi is back',
        },
      ],
      intents: [{ kind: 'report_fixed', problemRef: 'p1', text: 'The wifi is back' }],
      language: 'en',
      urgency: 'low',
    }));
    const r = await createTurnInterpreter({ gateway }).interpretTurn(await snapshot(), turn);
    expect(r.interpreterId).toBe('llm:fake/fake-model');
    expect(r.degraded).toBe(false);
    expect(r.problems.map((p) => [p.object.label, p.safetyRisk])).toEqual([
      ['wifi', false],
      ['oven', true],
    ]);
    expect(r.urgency).toBe('emergency');
    expect(r.notes[0]).toMatch(/safety floor/);
  });

  it('falls back to rules on provider error', async () => {
    const { gateway } = fakeGateway(() => fakeError('rate_limited'));
    const r = await createTurnInterpreter({ gateway }).interpretTurn(await snapshot(), turn);
    expect(r.degradedReason).toBe('provider_outage: rate_limited');
    expect(r.problems).toHaveLength(2);
  });

  it('prevents an LLM from downgrading deterministic high-urgency faults to low', async () => {
    const { gateway } = fakeGateway(() => ({
      problems: [
        {
          ref: 'p1',
          category: 'heating_hot_water',
          object: { kind: 'building_system', label: 'heating' },
          room: null,
          symptom: 'not working',
          status: 'reported',
          since: null,
          safetyRisk: false,
          vulnerableGuests: false,
          quote: 'The heating is not working now',
        },
      ],
      intents: [
        { kind: 'report_problem', problemRef: 'p1', text: 'The heating is not working now' },
      ],
      language: 'en',
      urgency: 'low',
    }));
    const r = await createTurnInterpreter({ gateway }).interpretTurn(await snapshot(), {
      turnId: 'trn_t0000002',
      text: 'The heating is not working now, we have a baby',
      language: 'en',
      observedAt: NOW,
    });
    expect(r.degraded).toBe(false);
    expect(r.urgency).toBe('high');
    expect(r.intents.map((i) => i.kind)).toEqual(['report_problem']);
  });
});
