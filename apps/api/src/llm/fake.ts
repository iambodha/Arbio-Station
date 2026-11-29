import { LlmError, type LlmErrorCode } from './errors.js';
import { createStructuredProvider } from './structured.js';
import type { CompletionRequest, LlmMessage, LlmProvider } from './types.js';

/**
 * Deterministic provider for tests and local demos. Never calls a network. A responder gets the
 * request (schema name, model, messages) and returns:
 * - any JSON value → serialized as the model output (then parsed and schema-validated as usual),
 * - `fakeRaw(text)` → that exact text (e.g. not JSON),
 * - `fakeError(code)` / any Error → thrown,
 * - `fakeHang()` → a promise that never settles (exercises timeouts).
 * Token usage is ceil(chars / 4) for input and output.
 */
export interface FakeRequest {
  readonly schemaName: string;
  readonly model: string;
  readonly messages: readonly LlmMessage[];
  readonly jsonSchema: Record<string, unknown>;
  /** Concatenated message text (handy for "does the prompt contain X" assertions). */
  readonly prompt: string;
}

export type FakeResponder = (req: FakeRequest) => unknown;

const RAW = Symbol('fakeRaw');
const HANG = Symbol('fakeHang');

export interface FakeRawText {
  readonly [RAW]: string;
}

export const fakeRaw = (text: string): FakeRawText => ({ [RAW]: text });
export const fakeError = (code: LlmErrorCode, message = `fake ${code}`): LlmError =>
  new LlmError(code, message, 'fake');
export const fakeHang = (): { readonly [HANG]: true } => ({ [HANG]: true });

const tokens = (s: string): number => Math.ceil(s.length / 4);

export interface FakeProvider extends LlmProvider {
  readonly calls: FakeRequest[];
}

export const createFakeProvider = (respond: FakeResponder): FakeProvider => {
  const calls: FakeRequest[] = [];
  const provider = createStructuredProvider('fake', async (req: CompletionRequest) => {
    const prompt = req.messages.map((m) => m.content).join('\n');
    const fr: FakeRequest = {
      schemaName: req.schemaName,
      model: req.model,
      messages: req.messages,
      jsonSchema: req.jsonSchema,
      prompt,
    };
    calls.push(fr);
    const out = await respond(fr);
    if (out instanceof Error) throw out;
    if (typeof out === 'object' && out !== null && HANG in out) {
      return new Promise(() => {});
    }
    const text =
      typeof out === 'object' && out !== null && RAW in out
        ? (out as FakeRawText)[RAW]
        : JSON.stringify(out);
    return {
      text,
      usage: { inputTokens: tokens(prompt), outputTokens: tokens(text) },
      modelVersion: 'fake-1',
    };
  });
  return { ...provider, calls };
};

/** Replies in order; throws `provider_error` once the script is exhausted. */
export const createScriptedProvider = (replies: readonly unknown[]): FakeProvider => {
  let i = 0;
  return createFakeProvider((req) => {
    if (i >= replies.length) return fakeError('provider_error', 'fake script exhausted');
    const r = replies[i++];
    return typeof r === 'function' ? (r as FakeResponder)(req) : r;
  });
};
