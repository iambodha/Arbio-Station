import OpenAI from 'openai';
import { LlmError } from './errors.js';
import { createStructuredProvider } from './structured.js';
import type { Complete, LlmProvider } from './types.js';

interface ChatCompletionLike {
  readonly choices?: readonly { readonly message?: { readonly content?: string | null } }[];
  readonly usage?: { readonly prompt_tokens?: number; readonly completion_tokens?: number };
  readonly model?: string;
}

/** The slice of the SDK we use (injectable for tests). */
export interface OpenAiClientLike {
  readonly chat: {
    readonly completions: {
      create(
        body: Record<string, unknown>,
        options: { signal: AbortSignal; maxRetries: number },
      ): Promise<unknown>;
    };
  };
}

/** OpenAI adapter (Chat Completions with a JSON-schema response format). Retries are ours. */
export const createOpenAiProvider = (opts: {
  readonly apiKey: string;
  readonly client?: OpenAiClientLike;
}): LlmProvider => {
  const client: OpenAiClientLike =
    opts.client ??
    (new OpenAI({ apiKey: opts.apiKey, maxRetries: 0 }) as unknown as OpenAiClientLike);
  const complete: Complete = async (req) => {
    const raw = (await client.chat.completions.create(
      {
        model: req.model,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        temperature: req.temperature,
        max_completion_tokens: req.maxOutputTokens,
        response_format: {
          type: 'json_schema',
          json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: false },
        },
      },
      { signal: req.signal, maxRetries: 0 },
    )) as ChatCompletionLike;
    const text = raw.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new LlmError('invalid_output', 'openai: empty response', 'openai');
    return {
      text,
      usage: {
        inputTokens: raw.usage?.prompt_tokens ?? 0,
        outputTokens: raw.usage?.completion_tokens ?? 0,
      },
      modelVersion: raw.model ?? null,
    };
  };
  return createStructuredProvider('openai', complete);
};
