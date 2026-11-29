import { describe, expect, it } from 'vitest';
import {
  CopilotOutputSchema,
  createBudgetTracker,
  createCentralPlanner,
  createContextAssembler,
  createTurnInterpreter,
  DEFAULT_BUDGET,
  GuestAnswerOutputSchema,
  interpretTurnRules,
  PlannerOutputSchema,
  TurnInterpretationSchema,
} from '../../src/agent/index.js';
import {
  createGeminiProvider,
  createLlmGatewayFromEnv,
  jsonSchemaOf,
} from '../../src/llm/index.js';
import { NOW, scenario, staffCtx, worldOf } from '../agent/fixtures.js';
import { planJson } from '../agent/plans.js';

const collectKeys = (node: unknown, out = new Set<string>()): Set<string> => {
  if (typeof node !== 'object' || node === null) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectKeys(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    out.add(k);
    collectKeys(v, out);
  }
  return out;
};

describe('Gemini model retirement & schema state-limit regressions', () => {
  it('degrades tasks on legacy-model 404 (preserving detail) and uses gemini-3.8-flash with cost enforcement', async () => {
    const calls: string[] = [];
    const provider = createGeminiProvider({
      apiKey: 'test-only',
      client: {
        models: {
          async generateContent(req) {
            calls.push(req.model);
            if (req.model.startsWith('gemini-2.5-')) {
              throw Object.assign(
                new Error(`This model models/${req.model} is no longer available to new users.`),
                { status: 404 },
              );
            }
            const value =
              req.config.maxOutputTokens === 2048
                ? interpretTurnRules('My Wi-Fi is not working.', {
                    fallbackObject: null,
                    languageHint: 'en',
                  })
                : planJson();
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }],
              usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 500 },
            };
          },
        },
      },
    });
    const env = { GOOGLE_API_KEY: 'test-only', LLM_FALLBACK_PROVIDER: 'none' };
    const factories = { gemini: () => provider };
    const retired = createLlmGatewayFromEnv(
      { ...env, GEMINI_MODEL: 'gemini-2.5-pro', GEMINI_FAST_MODEL: 'gemini-2.5-flash' },
      factories,
    );
    const current = createLlmGatewayFromEnv(env, factories);
    const s09 = scenario('S09');
    const snapshot = await createContextAssembler(worldOf([s09])).assembleContext(staffCtx(), {
      subject: { caseId: s09.caseId },
      role: 'agent',
      purpose: 'plan',
    });
    const turn = {
      turnId: 'trn_retired_model',
      text: 'My Wi-Fi is not working.',
      language: 'en',
      observedAt: NOW,
    };
    const trigger = { kind: 'turn_accepted', ref: turn.turnId, turn } as const;
    const oldInterpret = await createTurnInterpreter({ gateway: retired }).interpretTurn(
      snapshot,
      turn,
    );
    const oldPlan = await createCentralPlanner({ gateway: retired }).plan(
      snapshot,
      trigger,
      createBudgetTracker(DEFAULT_BUDGET),
    );
    expect(oldInterpret).toMatchObject({
      interpreterId: 'rules@1',
      degraded: true,
      degradedReason: 'provider_outage: bad_request',
    });
    expect(oldInterpret.attempts[0]?.errorDetail).toContain('no longer available to new users');
    expect(oldPlan).toMatchObject({
      plannerId: 'rules@1',
      degraded: true,
      degradedReason: 'provider_outage: bad_request',
    });
    expect(calls).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);

    const tracker = createBudgetTracker(DEFAULT_BUDGET);
    const interpretation = await createTurnInterpreter({ gateway: current }).interpretTurn(
      snapshot,
      turn,
      { budget: tracker },
    );
    const plan = await createCentralPlanner({ gateway: current }).plan(snapshot, trigger, tracker);
    expect(interpretation).toMatchObject({
      interpreterId: 'llm:gemini/gemini-3.8-flash',
      degraded: false,
    });
    expect(plan).toMatchObject({ plannerId: 'llm:gemini/gemini-3.8-flash', degraded: false });
    expect(calls.slice(2)).toEqual(['gemini-3.8-flash', 'gemini-3.8-flash']);
    expect(tracker.usage().costMicros).toBeGreaterThan(0);

    // BudgetTracker enforces maxCost ($0.01) when gemini-3.8-flash token usage exceeds the limit.
    const tightProvider = createGeminiProvider({
      apiKey: 'test-only',
      client: {
        models: {
          async generateContent() {
            return {
              candidates: [{ content: { parts: [{ text: JSON.stringify(planJson()) }] } }],
              usageMetadata: { promptTokenCount: 100_000, candidatesTokenCount: 100_000 },
            };
          },
        },
      },
    });
    const tightGateway = createLlmGatewayFromEnv(env, { gemini: () => tightProvider });
    const overBudget = await createCentralPlanner({ gateway: tightGateway }).plan(
      snapshot,
      trigger,
      createBudgetTracker({ ...DEFAULT_BUDGET, maxCost: { amountMinor: 1, currency: 'USD' } }),
    );
    expect(overBudget.budgetExhausted).toBe('cost');
  });

  it('strips state-exploding constraints from provider JSON schemas while preserving strict Zod validation', () => {
    const banned = [
      'pattern',
      'minLength',
      'maxLength',
      'minItems',
      'maxItems',
      'format',
      'propertyNames',
      'minimum',
      'maximum',
      '$schema',
    ];
    for (const schema of [
      PlannerOutputSchema,
      CopilotOutputSchema,
      TurnInterpretationSchema,
      GuestAnswerOutputSchema,
    ]) {
      const jsonSchema = jsonSchemaOf(schema);
      expect(jsonSchema.type).toBe('object');
      expect(jsonSchema.properties).toBeDefined();
      expect(Array.isArray(jsonSchema.required)).toBe(true);
      const keys = collectKeys(jsonSchema);
      for (const key of banned) {
        expect(keys.has(key), `unexpected ${key} in provider schema`).toBe(false);
      }
    }

    expect(jsonSchemaOf(PlannerOutputSchema)).toMatchObject({
      properties: {
        proposedActions: {
          items: {
            properties: {
              input: { type: 'object', additionalProperties: {} },
            },
          },
        },
      },
    });

    // Strict Zod validation still enforces regexes, bounds, and non-empty strings on output!
    expect(PlannerOutputSchema.safeParse({ ...planJson(), confidence: 2 }).success).toBe(false);
    expect(
      CopilotOutputSchema.safeParse({
        answer: '',
        claims: [],
        proposedActions: [],
        evidenceNeeded: [],
      }).success,
    ).toBe(false);
    expect(
      TurnInterpretationSchema.safeParse({
        problems: [],
        intents: [],
        language: 'not_a_valid_bcp47_tag_!!!!',
        urgency: 'low',
      }).success,
    ).toBe(false);
    expect(
      GuestAnswerOutputSchema.safeParse({
        claims: [{ text: '', citations: [] }],
        needsHandoff: false,
      }).success,
    ).toBe(false);
  });
});
