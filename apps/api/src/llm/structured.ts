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

/** JSON Schema of a zod schema, as sent to providers that support structured output. */
export const jsonSchemaOf = (schema: z.ZodType): Record<string, unknown> => {
  const out = z.toJSONSchema(schema, { target: 'draft-2020-12', unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  const { $schema: _drop, ...rest } = out;
  return rest;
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
