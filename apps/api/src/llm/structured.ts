import { z } from 'zod';
import { classifyError, LlmError } from './errors.js';
import type {
  Complete,
  GenerateOptions,
  LlmMessage,
  LlmProvider,
  LlmProviderId,
  StructuredResult,
} from './types.js';

/**
 * Strips DFA state-exploding constraints (`pattern`, `minLength`/`maxLength`, `minItems`/`maxItems`,
 * `format`, numeric bounds, `propertyNames`, `additionalProperties: false`) before sending a JSON Schema
 * to constrained provider decoders (e.g. Gemini `responseJsonSchema`), while keeping full structural
 * typing (`type`, `properties`, `required`, `enum`, `items`, `anyOf`/`nullable`). Returned JSON is
 * still strictly validated with `schema.safeParse()` below.
 */
export const sanitizeProviderSchema = (node: unknown): Record<string, unknown> => {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return {};
  const raw = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof raw.type === 'string' || Array.isArray(raw.type)) out.type = raw.type;
  if (typeof raw.nullable === 'boolean') out.nullable = raw.nullable;
  if (typeof raw.description === 'string') out.description = raw.description;
  // Keep limits visible to the model as instructions even when the constrained decoder
  // cannot handle them. Otherwise long fact summaries fail validation and trigger retries.
  const hints = [
    typeof raw.maxLength === 'number' ? `Maximum ${raw.maxLength} characters.` : '',
    typeof raw.maxItems === 'number' ? `Maximum ${raw.maxItems} items.` : '',
  ].filter(Boolean);
  if (hints.length) out.description = [out.description, ...hints].filter(Boolean).join(' ');
  if (Array.isArray(raw.enum)) out.enum = raw.enum;
  else if ('const' in raw && raw.const !== undefined) out.enum = [raw.const];
  // Open dictionaries carry tool arguments. Dropping this keyword constrains Gemini to {},
  // so every otherwise valid action is rejected by the registered tool schema afterwards.
  if (raw.additionalProperties === true) out.additionalProperties = {};
  else if (typeof raw.additionalProperties === 'object' && raw.additionalProperties !== null) {
    out.additionalProperties = sanitizeProviderSchema(raw.additionalProperties);
  }
  if (
    typeof raw.properties === 'object' &&
    raw.properties !== null &&
    !Array.isArray(raw.properties)
  ) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw.properties as Record<string, unknown>)) {
      props[k] = sanitizeProviderSchema(v);
    }
    out.properties = props;
    if (Array.isArray(raw.required)) {
      out.required = raw.required.filter((k): k is string => typeof k === 'string' && k in props);
    }
  }
  if (raw.items !== undefined) {
    out.items = Array.isArray(raw.items)
      ? raw.items.map((item) => sanitizeProviderSchema(item))
      : sanitizeProviderSchema(raw.items);
  }
  for (const unionKey of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(raw[unionKey])) {
      out[unionKey] = (raw[unionKey] as unknown[]).map((branch) => sanitizeProviderSchema(branch));
    }
  }
  return out;
};

/** JSON Schema of a zod schema, sanitized for provider constrained decoding. */
export const jsonSchemaOf = (schema: z.ZodType): Record<string, unknown> => {
  const out = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    unrepresentable: 'any',
    reused: 'inline',
  });
  return sanitizeProviderSchema(out);
};

const FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

/** Model text → JSON value. Code fences are tolerated; anything else that is not JSON fails. */
export const parseJsonText = (text: string): unknown => {
  const trimmed = text.trim();
  const body = FENCE.exec(trimmed)?.[1] ?? trimmed;
  return JSON.parse(body);
};

const issuesOf = (error: z.ZodError): string =>
  error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');

/**
 * Wraps a low-level `complete` into `generateStructured`: timeout + caller abort, JSON parsing
 * and schema validation. Untrusted model output never leaves here unvalidated.
 */
export const createStructuredProvider = (
  id: LlmProviderId,
  complete: Complete,
  now: () => number = Date.now,
): LlmProvider => ({
  id,
  async generateStructured<T>(
    schema: z.ZodType<T>,
    messages: readonly LlmMessage[],
    opts: GenerateOptions,
  ): Promise<StructuredResult<T>> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, opts.timeoutMs);
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) controller.abort();
    const started = now();
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () =>
          reject(
            new LlmError(
              timedOut ? 'timeout' : 'aborted',
              timedOut ? `${id}: timed out after ${opts.timeoutMs} ms` : `${id}: aborted`,
              id,
            ),
          ),
        { once: true },
      );
    });
    try {
      const response = await Promise.race([
        complete({
          model: opts.model,
          schemaName: opts.schemaName,
          jsonSchema: jsonSchemaOf(schema),
          messages,
          temperature: opts.temperature,
          maxOutputTokens: opts.maxOutputTokens,
          signal: controller.signal,
        }),
        aborted,
      ]);
      let json: unknown;
      try {
        json = parseJsonText(response.text);
      } catch {
        throw new LlmError('invalid_output', `${id}: output is not JSON`, id, response.usage);
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        throw new LlmError(
          'invalid_output',
          `${id}: output does not match ${opts.schemaName}: ${issuesOf(parsed.error)}`,
          id,
          response.usage,
        );
      }
      return {
        value: parsed.data,
        provider: id,
        model: opts.model,
        modelVersion: response.modelVersion,
        usage: response.usage,
        latencyMs: Math.max(0, now() - started),
      };
    } catch (e) {
      throw controller.signal.aborted && !(e instanceof LlmError)
        ? new LlmError(timedOut ? 'timeout' : 'aborted', `${id}: request aborted`, id)
        : classifyError(e, id);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  },
});
