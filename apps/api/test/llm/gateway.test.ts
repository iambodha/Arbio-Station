import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  classifyError,
  costMicrosOf,
  createFakeProvider,
  createGeminiProvider,
  createLlmGateway,
  createLlmGatewayFromEnv,
  createOpenAiProvider,
  createScriptedProvider,
  DEFAULT_MODELS,
  fakeError,
  fakeHang,
  fakeRaw,
  type LlmAttempt,
  LlmGatewayError,
  TASK_POLICY,
} from '../../src/llm/index.js';

const Answer = z.object({ answer: z.string().min(1), score: z.number().min(0).max(1) });
const MODELS = { reasoning: 'fake-model', fast: 'fake-model' } as const;
const noSleep = async () => {};
const messages = [
  { role: 'system' as const, content: 'You answer.' },
  { role: 'user' as const, content: 'Question?' },
];
const call = { task: 'plan' as const, schema: Answer, schemaName: 'Answer', messages };

describe('LLM gateway (FakeProvider, no network)', () => {
  it('returns schema-validated output with token and cost accounting', async () => {
    const fake = createFakeProvider(() => ({ answer: 'yes', score: 0.9 }));
    const gw = createLlmGateway({ primary: { provider: fake, models: MODELS }, sleep: noSleep });
    const r = await gw.generate(call);
    expect(r.value).toEqual({ answer: 'yes', score: 0.9 });
    expect(r.provider).toBe('fake');
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(r.costMicros).toBe(r.usage.inputTokens + r.usage.outputTokens);
    expect(r.promptTemplateId).toBe(TASK_POLICY.plan.promptTemplateId);
    expect(fake.calls[0]?.jsonSchema).toMatchObject({ type: 'object' });
    expect(gw.status).toEqual({ available: true, primary: 'fake', fallback: null, reason: null });
  });

  it('rejects malformed output (schema), retries, then uses the fallback provider', async () => {
    const bad = createScriptedProvider([{ answer: '', score: 7 }, fakeRaw('not json at all')]);
    const good = createFakeProvider(() => ({ answer: 'from fallback', score: 0.5 }));
    const attempts: LlmAttempt[] = [];
    const gw = createLlmGateway({
      primary: { provider: bad, models: MODELS },
      fallback: { provider: good, models: MODELS },
      sleep: noSleep,
    });
    const r = await gw.generate({ ...call, afterAttempt: (a) => attempts.push(a) });
    expect(r.value.answer).toBe('from fallback');
    expect(r.fallbackUsed).toBe(true);
    expect(r.attempts.map((a) => [a.ok, a.errorCode, a.fallback])).toEqual([
      [false, 'invalid_output', false],
      [false, 'invalid_output', false],
      [true, null, true],
    ]);
    expect(attempts).toHaveLength(3);
  });

  it('does not retry non-retryable errors and reports exhaustion with all attempts', async () => {
    const auth = createScriptedProvider([fakeError('auth')]);
    const down = createScriptedProvider([fakeError('unavailable'), fakeError('unavailable')]);
    const gw = createLlmGateway({
      primary: { provider: auth, models: MODELS },
      fallback: { provider: down, models: MODELS },
      sleep: noSleep,
    });
    const err = await gw.generate(call).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmGatewayError);
    const e = err as LlmGatewayError;
    expect(e.code).toBe('exhausted');
    expect(e.lastErrorCode).toBe('unavailable');
    expect(e.attempts.map((a) => a.errorCode)).toEqual(['auth', 'unavailable', 'unavailable']);
    expect(auth.calls).toHaveLength(1);
  });

  it('times out a hanging provider (per-task timeout)', async () => {
    const hang = createFakeProvider(() => fakeHang());
    const gw = createLlmGateway({
      primary: { provider: hang, models: MODELS },
      policy: { ...TASK_POLICY, plan: { ...TASK_POLICY.plan, timeoutMs: 20, retries: 0 } },
      sleep: noSleep,
    });
    const e = (await gw.generate(call).catch((x: unknown) => x)) as LlmGatewayError;
    expect(e.lastErrorCode).toBe('timeout');
  });

  it('stops before an attempt when the caller budget says so', async () => {
    const fake = createFakeProvider(() => ({ answer: 'x', score: 1 }));
    const gw = createLlmGateway({ primary: { provider: fake, models: MODELS }, sleep: noSleep });
    await expect(
      gw.generate({
        ...call,
        beforeAttempt: () => {
          throw new Error('budget');
        },
      }),
    ).rejects.toThrow('budget');
    expect(fake.calls).toHaveLength(0);
  });

  it('is unavailable (degraded, with a reason) when no provider is configured', async () => {
    const gw = createLlmGatewayFromEnv({});
    expect(gw.status.available).toBe(false);
    expect(gw.status.reason).toMatch(/GEMINI_API_KEY/);
    expect(gw.modelFor('plan')).toBeNull();
    await expect(gw.generate(call)).rejects.toMatchObject({ code: 'unconfigured' });
  });
});

describe('LLM config from env', () => {
  const fakeFactory = () => createFakeProvider(() => ({}));
  const factories = { gemini: fakeFactory, openai: fakeFactory };

  it('defaults to Gemini primary + OpenAI fallback when both keys exist', () => {
    const gw = createLlmGatewayFromEnv(
      { GEMINI_API_KEY: 'g-key', OPENAI_API_KEY: 'o-key', GEMINI_MODEL: 'gemini-x' },
      factories,
    );
    expect(gw.status).toMatchObject({ available: true });
    expect(gw.modelFor('plan')).toEqual({ provider: 'fake', model: 'gemini-x' });
    expect(gw.modelFor('interpret_turn')?.model).toBe('gemini-3.8-flash');
    expect(gw.modelFor('guest_answer')?.model).toBe('gemini-3.8-flash');
    expect(gw.modelFor('answer_guest')?.model).toBe('gemini-3.8-flash');
    expect(DEFAULT_MODELS.gemini).toEqual({
      reasoning: 'gemini-3.8-flash',
      fast: 'gemini-3.8-flash',
    });
  });

  it('prices gemini-3.8-flash and gemini-2.5-flash-lite so BudgetTracker enforces spend', () => {
    const flashCost = costMicrosOf('gemini-3.8-flash', {
      inputTokens: 100_000,
      outputTokens: 200_000,
    });
    expect(flashCost).toBeGreaterThan(0);
    expect(
      costMicrosOf('gemini-2.5-flash-lite', { inputTokens: 10_000, outputTokens: 10_000 }),
    ).toBeGreaterThan(0);
  });

  it('accepts GOOGLE_API_KEY, LLM_PROVIDER=openai and LLM_PROVIDER=none', () => {
    expect(createLlmGatewayFromEnv({ GOOGLE_API_KEY: 'g' }, factories).status.available).toBe(true);
    const openai = createLlmGatewayFromEnv(
      { LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'o', LLM_FALLBACK_PROVIDER: 'none' },
      factories,
    );
    expect(openai.modelFor('plan')?.model).toBe('gpt-4.1');
    expect(openai.status.fallback).toBeNull();
    const none = createLlmGatewayFromEnv({ LLM_PROVIDER: 'none', GEMINI_API_KEY: 'g' }, factories);
    expect(none.status).toMatchObject({ available: false, reason: 'LLM_PROVIDER=none' });
  });

  it('promotes the fallback when only its key is present', () => {
    const gw = createLlmGatewayFromEnv({ OPENAI_API_KEY: 'o' }, factories);
    expect(gw.status.available).toBe(true);
    expect(gw.modelFor('plan')?.model).toBe('gpt-4.1');
  });
});

describe('provider adapters (injected SDK clients, no network)', () => {
  it('Gemini: system instruction, JSON schema output, usage mapping', async () => {
    const seen: Record<string, unknown>[] = [];
    const provider = createGeminiProvider({
      apiKey: 'unused',
      client: {
        models: {
          generateContent: async (params) => {
            seen.push(params as unknown as Record<string, unknown>);
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      { text: 'thinking', thought: true },
                      { text: '{"answer":"ok","score":0.2}' },
                    ],
                  },
                },
              ],
              usageMetadata: {
                promptTokenCount: 11,
                candidatesTokenCount: 5,
                thoughtsTokenCount: 2,
              },
              modelVersion: 'gemini-2.5-pro-002',
            };
          },
        },
      },
    });
    const r = await provider.generateStructured(Answer, messages, {
      model: 'gemini-2.5-pro',
      schemaName: 'Answer',
      timeoutMs: 1000,
      temperature: 0,
      maxOutputTokens: 100,
    });
    expect(r.value).toEqual({ answer: 'ok', score: 0.2 });
    expect(r.usage).toEqual({ inputTokens: 11, outputTokens: 7 });
    expect(r.modelVersion).toBe('gemini-2.5-pro-002');
    const p = seen[0] as { config: Record<string, unknown>; contents: unknown[] };
    expect(p.config.systemInstruction).toBe('You answer.');
    expect(p.config.responseMimeType).toBe('application/json');
    expect(p.config.responseJsonSchema).toMatchObject({ type: 'object' });
    expect(p.contents).toEqual([{ role: 'user', parts: [{ text: 'Question?' }] }]);
    expect(p.config.thinkingConfig).toBeUndefined();
    await provider.generateStructured(Answer, messages, {
      model: 'gemini-3.8-flash',
      schemaName: 'Answer',
      timeoutMs: 1000,
      temperature: 0,
      maxOutputTokens: 100,
    });
    expect((seen[1] as { config: Record<string, unknown> }).config.thinkingConfig).toEqual({
      thinkingLevel: 'LOW',
    });
  });

  it('OpenAI: json_schema response format, no SDK retries, usage mapping', async () => {
    const seen: { body: Record<string, unknown>; opts: { maxRetries: number } }[] = [];
    const provider = createOpenAiProvider({
      apiKey: 'unused',
      client: {
        chat: {
          completions: {
            create: async (body, opts) => {
              seen.push({ body, opts });
              return {
                choices: [{ message: { content: '```json\n{"answer":"ok","score":1}\n```' } }],
                usage: { prompt_tokens: 9, completion_tokens: 4 },
                model: 'gpt-4.1-2025',
              };
            },
          },
        },
      },
    });
    const r = await provider.generateStructured(Answer, messages, {
      model: 'gpt-4.1',
      schemaName: 'Answer',
      timeoutMs: 1000,
      temperature: 0,
      maxOutputTokens: 100,
    });
    expect(r.value.score).toBe(1);
    expect(r.usage).toEqual({ inputTokens: 9, outputTokens: 4 });
    expect(seen[0]?.opts.maxRetries).toBe(0);
    expect(seen[0]?.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'Answer' },
    });
  });

  it('maps HTTP status errors (429 → rate_limited, 401 → auth) without leaking keys', async () => {
    const failing = (status: number) =>
      createOpenAiProvider({
        apiKey: 'unused',
        client: {
          chat: {
            completions: {
              create: async () => {
                throw Object.assign(new Error('bad key sk-test-123 Bearer abcdefghijkl'), {
                  status,
                });
              },
            },
          },
        },
      });
    const opts = {
      model: 'gpt-4.1',
      schemaName: 'A',
      timeoutMs: 1000,
      temperature: 0,
      maxOutputTokens: 10,
    };
    await expect(failing(429).generateStructured(Answer, messages, opts)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    const e = (await failing(401)
      .generateStructured(Answer, messages, opts)
      .catch((x: unknown) => x)) as Error & { code: string };
    expect(e.code).toBe('auth');
    expect(e.message).not.toMatch(/abcdefghijkl|sk-test-123/);

    const err400 = classifyError(
      Object.assign(
        new Error(
          'The specified schema produces a constraint that has too many states for serving.',
        ),
        {
          status: 400,
          error: { status: 'INVALID_ARGUMENT' },
        },
      ),
      'gemini',
    );
    expect(err400.code).toBe('bad_request');
    expect(err400.status).toBe(400);
    expect(err400.message).toContain('HTTP 400');
    expect(err400.message).toContain('too many states for serving');
    expect(err400.detail).toContain('INVALID_ARGUMENT');
  });
});
