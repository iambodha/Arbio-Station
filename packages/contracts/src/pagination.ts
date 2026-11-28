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

/** Page<T> = { data: T[], nextCursor }. nextCursor null means this is the last page. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    nextCursor: PageCursorSchema.nullable(),
  });

export interface Page<T> {
  readonly data: readonly T[];
  readonly nextCursor: string | null;
}

/** Registers `${name}Page` as a component for list responses of `item`. */
export const pageComponent = <T extends z.ZodType>(name: string, item: T) =>
  component(`${name}Page`, pageOf(item), `Cursor page of ${name}.`);
