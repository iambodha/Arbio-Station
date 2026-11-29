import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { LlmError } from './errors.js';
import { createStructuredProvider } from './structured.js';
import type { Complete, LlmProvider } from './types.js';

interface GeminiPart {
  readonly text?: string;
  readonly thought?: boolean;
}

interface GeminiResponseLike {
  readonly candidates?: readonly {
    readonly content?: { readonly parts?: readonly GeminiPart[] };
  }[];
  readonly usageMetadata?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
    readonly thoughtsTokenCount?: number;
  };
  readonly modelVersion?: string;
}

/** The slice of the SDK we use (injectable for tests). */
export interface GeminiClientLike {
  readonly models: {
    generateContent(params: {
      model: string;
      contents: { role: 'user' | 'model'; parts: { text: string }[] }[];
      config: Record<string, unknown>;
    }): Promise<unknown>;
  };
}

const textOf = (r: GeminiResponseLike): string =>
  (r.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => p.thought !== true && typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('')
    .trim();

/** Gemini adapter over `@google/genai` (same SDK/version as apps/voice). JSON-schema output. */
export const createGeminiProvider = (opts: {
  readonly apiKey: string;
  readonly client?: GeminiClientLike;
}): LlmProvider => {
  const client: GeminiClientLike =
    opts.client ??
    (new GoogleGenAI({
      apiKey: opts.apiKey,
      vertexai: false,
    }) as unknown as GeminiClientLike);
  const complete: Complete = async (req) => {
    const system = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
        parts: [{ text: m.content }],
      }));
    const raw = (await client.models.generateContent({
      model: req.model,
      contents,
      config: {
        ...(system ? { systemInstruction: system } : {}),
        temperature: req.temperature,
        maxOutputTokens: req.maxOutputTokens,
        // Gemini 3 defaults can spend the entire request budget thinking before emitting JSON.
        // LOW is supported by the configured 3.x models; MINIMAL is rejected by 3.8 Flash.
        ...(/^gemini-3[.-]/.test(req.model)
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseJsonSchema: req.jsonSchema,
        abortSignal: req.signal,
      },
    })) as GeminiResponseLike;
    const text = textOf(raw);
    if (!text) throw new LlmError('invalid_output', 'gemini: empty response', 'gemini');
    const u = raw.usageMetadata ?? {};
    return {
      text,
      usage: {
        inputTokens: u.promptTokenCount ?? 0,
        outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      },
      modelVersion: raw.modelVersion ?? null,
    };
  };
  return createStructuredProvider('gemini', complete);
};
