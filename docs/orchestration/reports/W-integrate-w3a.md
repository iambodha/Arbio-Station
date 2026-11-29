# W-integrate-w3a: operations core (rb/w3a-cases) merged onto main (contracts v1)

Agent: Devin W-integrate-w3a. Worktree `D:\Arbio-Station\.wt\integrate-w3a`, branch `rb/integrate-w3a`.
Base `68cf509` (main when the brief was written). **Not pushed.** I did not touch `apps/api/src/{app.ts,http/**,v1/**}` or any `routes.ts`.

## Commits

| Commit | What |
| --- | --- |
| `1673649` | `merge: operations core (rb/w3a-cases) onto contracts v1`. `--no-ff` merge with no textual conflicts, plus the semantic fixes for contracts v1 (below). |
| `54fac1f` | `feat(api): register the cases migration as 0004 in the Drizzle chain` |

Both commits passed the pre-commit hook (`pnpm check`, all suites green).

## 1. Merge and contracts v1 adaptation

The merge had no textual conflicts. Git carried main's receipt and envelope test changes into W3a's renamed copies: `packages/contracts/test/{events-tools,state-machines}.test.ts` became `packages/tickets/test/contracts-*.test.ts` (W3a moved them to break the contracts→tickets dev-dependency cycle). These are the semantic fixes:

- **Event envelope.** `packages/tickets/src/operations/model.ts`, `decideCase` → `emit()` now builds each event with `...eventEnvelope(ctx.eventId(), type)`, so `eventId`, `resource` and `action` are always set. Before this, every `DomainEventSchema.parse` in the aggregate failed under v1. Typecheck did not catch it because `data` is `unknown`; it only showed up at runtime.
- **Page envelope.** `apps/api/src/cases/service.ts`:
  - New local `pageResult(data, limit, nextCursor)` returns `{data, meta:{nextCursor, limit, hasMore}}`.
  - `operationsRows()` and `timeline()` now return it.
  - `workspace()` uses it for `timeline` and `evidence`. These previews used to be `{items, nextCursor}`; that was the only `tsc` error.
  - `limitOf` now uses `DEFAULT_PAGE_LIMIT`/`MAX_PAGE_LIMIT` from contracts.
  - Tests in `apps/api/test/cases/service.test.ts` switched to `.meta.nextCursor`.
  - This shape matches main's new `sendPage(res, pageOf(...), page)` from the Express shell, so the routes can pass it straight through.
- **ExecutionProof.** No change needed. `confirm_action` already accepts only a `completed` receipt, which is stricter than the contract's accepted/completed. `fail_action` emits `receipt: null`.
- **Stream types.** W3a produces no stream frames: its stream routes are still the 501 skeletons, so there was nothing to adapt.
- **Contracts reconciliation.** W3a's `ApprovalVoteRecordedEventSchema` (`approval.vote_recorded`) and the nullable `ApprovalCard.impact` merged onto main's `events.ts`/`staff.ts`. The event uses main's `domainEvent()` helper, so it gets the envelope fields.
- **OpenAPI.** I regenerated `docs/api/openapi.yaml` with the normal `pnpm --filter @arbio-station/contracts gen:openapi`; tsx started fine here, so the esbuild workaround wasn't needed. The only change against the auto-merged file is +11 lines: `eventId`/`resource`/`action` on `ApprovalVoteRecordedEvent`. The spec-vs-Zod parity test passes.
- **Tickets Vitest.** `packages/tickets/vitest.config.ts` now has the same `resolve.conditions: ['source', …]` as contracts and apps/api. Without it, `pnpm --filter @arbio-station/tickets test` failed in 38/40 files ("Failed to resolve entry for package @arbio-station/contracts-core") unless contracts had been built first.

## 2. Migration

- `apps/api/drizzle.config.ts` now has `schema: ['./src/db/schema.ts', './src/cases/schema.ts']`. I ran `drizzle-kit generate --name cases`, which produced `apps/api/drizzle/0004_cases.sql`, `drizzle/meta/0004_snapshot.json` and journal entry `idx 4 / 0004_cases`. Its tables, PKs, CHECKs, FKs and indexes match the old `0031_cases.sql`.
- I appended the hand-written parts as custom SQL after `--> statement-breakpoint`:
  - the `case_history` append-only trigger (`reject_case_history_mutation`, raising on UPDATE/DELETE and on TRUNCATE);
  - an `arbio_app` grants block in the style of 0002: `case_history` gets SELECT/INSERT only; `case_snapshots`, `case_problems` and `case_work_outbox` get read/write.
- `createTestDatabase()`, `database.migrate()` (used by `db:migrate`, seed and bootstrap) all apply the journal, so they now include 0004. The service tests no longer `exec` the file by hand, and `apps/api/src/cases/migrations/0031_cases.sql` is deleted.
- Drift check after regeneration: `drizzle-kit check` reports "Everything's fine" and `drizzle-kit generate` reports "No schema changes".
- W3a's DB tests stay green using only the journal, including the trigger test (`'case_history is append-only'`), the cross-writer problem-membership test, and `db-schema.test.ts` "applies migrations idempotently".
- **Not tested:** `db:migrate` against a real Postgres (no Postgres was used). Only PGlite ran the migration.

**W1 must renumber.** `rb/w1-evidence` now has **five** migrations, `0004_evidence_layer` … `0008_access_secret_writer`, not just 0004/0005. They have to become 0005–0009 after `0004_cases`:
- Drop W1's journal entries and snapshots.
- Regenerate the schema-derived files with drizzle-kit, so each snapshot's `prevId` chains from `0004_snapshot.json`.
- Re-add the custom SQL ones with `drizzle-kit generate --custom`.
- Keep `src/cases/schema.ts` in the `drizzle.config.ts` schema list, or the next generate will try to drop the case tables.

## 3. Validation

- `pnpm install`: exit 0. The lockfile is unchanged against the merged tree; the only lockfile change is W3a's own tickets→contracts-core link.
- `pnpm verify` on the final commit: **exit 0**. Script checks, all 6 builds, all 6 typechecks and lint pass. Log: `%TEMP%\arbio-w3a-verify2.log`.

  | Package | Test files | Tests |
  | --- | ---: | ---: |
  | contracts | 4 | 34 |
  | tickets | 40 | 303 |
  | api-client | 1 | 5 |
  | API | 24 | 184 |
  | web | 31 | 174 |
  | voice | 47 | 453 |
  | **Total** | **147** | **1,153** |

  Contracts dropped from 52 to 34 tests because W3a moved 18 of them into tickets (now 303, previously 265 on W0b).
- Lint: one existing warning, which W3a's own code already had: `apps/api/src/verification/service.ts:107` `useOptionalChain`. It is a warning, not an error, and I left it.

## Things the manager should know

- **Flaky web test on this base.** `apps/web/.../Timeline.test.tsx` fails between 00:00 and 01:00 Berlin time (it uses noon UTC as "today"). It made my first commit attempt fail its hook at 00:44 CET. It's already fixed on main by `2183586` (part of the Express merge), which this branch's base doesn't have. I didn't bypass the hook; I re-committed after 01:00. Merging this branch into current main fixes it.
- **main moved during this run:** 68cf509 → `43e012a` (Express shell). `git merge-tree --write-tree HEAD main` is clean, with no conflicts. No overlapping files either: main's `v1/router.ts` imports `cases/routes.js` directly (W3a didn't change it), and Express only rewrote `*routes.ts` files W3a never touched. I haven't built or tested the merged tree; run `pnpm verify` after integrating.
- **Follow-up:** `pageResult` in `cases/service.ts` is a local helper. If contracts later exports a page builder, switch to that.
- I left `docs/orchestration/reports/W3a-cases.md` unchanged. It still mentions `0031`, which is now historical.
