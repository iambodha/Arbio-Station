import type { PlannerOutput } from '../../src/agent/index.js';
import {
  createFakeProvider,
  createLlmGateway,
  type FakeProvider,
  type FakeResponder,
  type LlmGateway,
} from '../../src/llm/index.js';

/** A well-formed planner output; override pieces per test. */
export const planJson = (overrides: Partial<PlannerOutput> = {}): PlannerOutput => ({
  problemUpdate: null,
  evidenceNeeded: [],
  proposedActions: [],
  followups: [],
  confidence: 0.8,
  humanReason: null,
  humanReasonDetail: null,
  guestReply: { text: 'Thanks, we are on it.', language: 'en' },
  claims: [],
  ...overrides,
});

export const fakeGateway = (
  respond: FakeResponder,
  fallback?: FakeResponder,
): { gateway: LlmGateway; primary: FakeProvider; secondary: FakeProvider | null } => {
  const primary = createFakeProvider(respond);
  const secondary = fallback ? createFakeProvider(fallback) : null;
  const models = { reasoning: 'fake-model', fast: 'fake-model' };
  return {
    primary,
    secondary,
    gateway: createLlmGateway({
      primary: { provider: primary, models },
      fallback: secondary ? { provider: secondary, models } : null,
      sleep: async () => {},
    }),
  };
};

export const noLlm = (): LlmGateway =>
  createLlmGateway({ primary: null, unavailableReason: 'no API key (test)' });

/** The JSON data block the model received, parsed (for "what did the model see" asserts). */
export const dataOf = (prompt: string): Record<string, unknown> => {
  const m = /<station_data>\n([\s\S]*?)\n<\/station_data>/.exec(prompt);
  return m?.[1] ? (JSON.parse(m[1]) as Record<string, unknown>) : {};
};
