import { z } from 'zod';
import { PageCursorSchema } from './ids.js';
import { component } from './registry.js';

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

/** `?cursor=&limit=` on every list endpoint. */
export const PageQuerySchema = z.object({
  cursor: PageCursorSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_LIMIT)
    .optional()
    .describe(`Page size, 1-${MAX_PAGE_LIMIT}. Default ${DEFAULT_PAGE_LIMIT}.`),
});
export type PageQuery = z.infer<typeof PageQuerySchema>;

export const PageMetaSchema = component(
  'PageMeta',
  z.object({
    nextCursor: PageCursorSchema.nullable(),
    limit: z.number().int().min(1).max(MAX_PAGE_LIMIT),
    hasMore: z.boolean(),
  }),
  'Cursor pagination metadata. limit is the effective requested page size; hasMore is true iff nextCursor is non-null.',
);
export type PageMeta = z.infer<typeof PageMetaSchema>;

/** Page<T> = { data: T[], meta }. A null meta.nextCursor marks the last page. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    meta: PageMetaSchema,
  });

export interface Page<T> {
  readonly data: readonly T[];
  readonly meta: PageMeta;
}

/** Registers `${name}Page` as a component for list responses of `item`. */
export const pageComponent = <T extends z.ZodType>(name: string, item: T) =>
  component(`${name}Page`, pageOf(item), `Cursor page of ${name}.`);
