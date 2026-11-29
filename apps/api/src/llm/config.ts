import { createLlmGateway, type GatewayProvider, type LlmGateway } from './gateway.js';
import { createGeminiProvider } from './gemini.js';
import { createOpenAiProvider } from './openai.js';
import { DEFAULT_MODELS, GEMINI_DEFAULT_MODEL } from './policy.js';
import type { LlmProvider } from './types.js';

/**
 * Environment of the LLM gateway (documented for .env.example):
 * - LLM_PROVIDER: gemini (default) | openai | none
 * - LLM_FALLBACK_PROVIDER: openai | gemini | none (default: the other provider, if it has a key)
 * - GEMINI_API_KEY (or GOOGLE_API_KEY), OPENAI_API_KEY
 * - GEMINI_MODEL / GEMINI_FAST_MODEL, OPENAI_MODEL / OPENAI_FAST_MODEL (optional overrides)
 * Missing keys never fail startup: the gateway is `available: false` with a reason, and the
 * planner runs visibly degraded on rules@1 (A-003).
 */
export interface LlmEnv {
  readonly LLM_PROVIDER?: string | undefined;
  readonly LLM_FALLBACK_PROVIDER?: string | undefined;
  readonly GEMINI_API_KEY?: string | undefined;
  readonly GOOGLE_API_KEY?: string | undefined;
  readonly OPENAI_API_KEY?: string | undefined;
  readonly GEMINI_MODEL?: string | undefined;
  readonly GEMINI_FAST_MODEL?: string | undefined;
  readonly OPENAI_MODEL?: string | undefined;
  readonly OPENAI_FAST_MODEL?: string | undefined;
}

type Name = 'gemini' | 'openai';

export interface LlmFactories {
  readonly gemini?: (apiKey: string) => LlmProvider;
  readonly openai?: (apiKey: string) => LlmProvider;
}

const nonEmpty = (v: string | undefined): string | null => (v?.trim() ? v.trim() : null);

const parseName = (v: string | undefined, fallback: Name | 'none'): Name | 'none' => {
  const s = v?.trim().toLowerCase();
  return s === 'gemini' || s === 'openai' || s === 'none' ? s : fallback;
};

export const createLlmGatewayFromEnv = (
  env: LlmEnv = process.env,
  factories: LlmFactories = {},
): LlmGateway => {
  const keys: Record<Name, string | null> = {
    gemini: nonEmpty(env.GEMINI_API_KEY) ?? nonEmpty(env.GOOGLE_API_KEY),
    openai: nonEmpty(env.OPENAI_API_KEY),
  };
  const models = {
    gemini: {
      reasoning: nonEmpty(env.GEMINI_MODEL) ?? GEMINI_DEFAULT_MODEL,
      fast: nonEmpty(env.GEMINI_FAST_MODEL) ?? GEMINI_DEFAULT_MODEL,
    },
    openai: {
      reasoning: nonEmpty(env.OPENAI_MODEL) ?? DEFAULT_MODELS.openai.reasoning,
      fast: nonEmpty(env.OPENAI_FAST_MODEL) ?? DEFAULT_MODELS.openai.fast,
    },
  };
  const build = (name: Name): GatewayProvider | null => {
    const key = keys[name];
    if (!key) return null;
    const provider =
      name === 'gemini'
        ? (factories.gemini ?? ((k) => createGeminiProvider({ apiKey: k })))(key)
        : (factories.openai ?? ((k) => createOpenAiProvider({ apiKey: k })))(key);
    return { provider, models: models[name] };
  };
  const primaryName = parseName(env.LLM_PROVIDER, 'gemini');
  if (primaryName === 'none') {
    return createLlmGateway({ primary: null, unavailableReason: 'LLM_PROVIDER=none' });
  }
  const other: Name = primaryName === 'gemini' ? 'openai' : 'gemini';
  const fallbackName = parseName(env.LLM_FALLBACK_PROVIDER, other);
  const primary = build(primaryName);
  const fallback =
    fallbackName === 'none' || fallbackName === primaryName ? null : build(fallbackName);
  if (!primary && !fallback) {
    return createLlmGateway({
      primary: null,
      unavailableReason: `no API key for ${primaryName}${
        fallbackName !== 'none' && fallbackName !== primaryName ? ` or ${fallbackName}` : ''
      } (set GEMINI_API_KEY / OPENAI_API_KEY)`,
    });
  }
  return createLlmGateway({ primary: primary ?? fallback, fallback: primary ? fallback : null });
};
