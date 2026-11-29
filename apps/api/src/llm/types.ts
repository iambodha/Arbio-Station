import type { z } from 'zod';

/**
 * LLM gateway types (A-005). Domain code depends on these interfaces only, never on a provider
 * SDK, so a model or provider can change without touching the planner (A-005 acceptance).
 */

export const LLM_TASKS = [
  'plan',
  'interpret_turn',
  'copilot_answer',
  'guest_answer',
  'answer_guest',
] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

export type LlmProviderId = 'gemini' | 'openai' | 'fake';

export interface LlmMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface GenerateOptions {
  readonly model: string;
  /** Name of the output schema (sent to providers that support named schemas). */
  readonly schemaName: string;
  readonly timeoutMs: number;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly signal?: AbortSignal;
}

export interface StructuredResult<T> {
  readonly value: T;
  readonly provider: LlmProviderId;
  readonly model: string;
  readonly modelVersion: string | null;
  readonly usage: LlmUsage;
  readonly latencyMs: number;
}

/** A model provider. Output is untrusted: it is parsed and schema-validated before it returns. */
export interface LlmProvider {
  readonly id: LlmProviderId;
  generateStructured<T>(
    schema: z.ZodType<T>,
    messages: readonly LlmMessage[],
    opts: GenerateOptions,
  ): Promise<StructuredResult<T>>;
}

/** Low-level completion used by adapters (JSON text in, JSON text out). */
export interface CompletionRequest {
  readonly model: string;
  readonly schemaName: string;
  readonly jsonSchema: Record<string, unknown>;
  readonly messages: readonly LlmMessage[];
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly signal: AbortSignal;
}

export interface CompletionResponse {
  readonly text: string;
  readonly usage: LlmUsage;
  readonly modelVersion: string | null;
}

export type Complete = (req: CompletionRequest) => Promise<CompletionResponse>;
