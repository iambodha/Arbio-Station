/** Public interface of the LLM gateway (A-005). Domain code imports from here only. */
export { createLlmGatewayFromEnv, type LlmEnv, type LlmFactories } from './config.js';
export { classifyError, LlmError, type LlmErrorCode, RETRYABLE } from './errors.js';
export {
  createFakeProvider,
  createScriptedProvider,
  type FakeProvider,
  type FakeRequest,
  type FakeResponder,
  fakeError,
  fakeHang,
  fakeRaw,
} from './fake.js';
export {
  createLlmGateway,
  type GatewayOptions,
  type GatewayProvider,
  type GatewayResult,
  type GenerateCall,
  type LlmAttempt,
  type LlmGateway,
  LlmGatewayError,
  type LlmGatewayStatus,
} from './gateway.js';
export { createGeminiProvider, type GeminiClientLike } from './gemini.js';
export { createOpenAiProvider, type OpenAiClientLike } from './openai.js';
export {
  costMicrosOf,
  DEFAULT_MODELS,
  GEMINI_DEFAULT_MODEL,
  type ModelTier,
  moneyOfMicros,
  PRICE_USD_PER_MTOK,
  type ProviderModels,
  TASK_POLICY,
  type TaskPolicy,
} from './policy.js';
export {
  createStructuredProvider,
  jsonSchemaOf,
  parseJsonText,
  sanitizeProviderSchema,
} from './structured.js';
export * from './types.js';
