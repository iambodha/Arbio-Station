# Brief W0b — Contract follow-ups (Arbio conventions + package-name collision)

Worktree `D:\Arbio-Station\.wt\w0b-contracts`, branch `rb/w0b-contracts`. Owns for this task: `packages/contracts/**`,
`docs/api/openapi.yaml` (generated), `docs/adr/0005-api-conventions.md` (supersede note), `apps/voice/packages/contracts`
package NAME + its importers' import specifiers only, `apps/web/vite.config.ts` + `apps/web/tsconfig*.json` aliases.
Do NOT edit `apps/api/src/**` except `apps/api/test/v1-routes.test.ts` if the envelope change requires it.

## Read
`D:\Arbio-Station\orchestration\reports\W0-contracts.md`, `reports\S6-arbio-stack.md` (Arbio's shipped conventions:
REST, camelCase, Zod, **`{data, meta}` envelopes**, cursor pagination, idempotency keys, `{eventId, resource, action}`
events), `reports\H1-staff-ui-handoff.md` (it found the alias collision).

## Do
1. Pagination/list envelope: change `Page<T>` from `{data, nextCursor}` to `{data, meta: {nextCursor: string|null,
   limit, hasMore}}` everywhere in contracts; regenerate the spec; update ADR 0005 with a short "Amended" section citing
   Arbio's convention. Single-resource responses stay bare objects (document that).
2. Domain event envelope: keep `{id, type, occurredAt, data}` SSE frames, but ADD to every domain event payload/frame the
   Arbio-style `resource` (e.g. `case`, `action`) and `action` (e.g. `updated`, `execution_confirmed`) fields derived from
   `type`, plus `eventId` alias = `id`. Additive only.
3. **Package-name collision**: `apps/voice/packages/contracts` is currently also named (or aliased as)
   `@arbio-station/contracts`, and `apps/web`'s alias for `@arbio-station/contracts` resolves to the voice package. Rename
   the voice package to `@arbio-station/voice-contracts`, update every import in `apps/voice/**` and `apps/web/**` that
   meant the VOICE package, and point any web alias for `@arbio-station/contracts` at `packages/contracts`. Verify by
   grepping that no file imports the wrong package.
4. `pnpm install`, `pnpm --filter @arbio-station/contracts check`, then `pnpm verify` green.

## Report → `reports/W0b-contract-followups.md`
