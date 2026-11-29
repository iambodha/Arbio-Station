# Brief W-integrate-express — merge the Express shell onto main (contracts v1) and make it green

Worktree `D:\Arbio-Station\.wt\integrate1`, branch `rb/integrate1` (from `main` = contracts v1 + staff UI + docs).
Commit; do NOT push.

1. `git merge --no-ff rb/w-express` (Express 5 shell + helmet + SSE caps). It was built on W0 BEFORE W0b + W0-fix1 changed
   the contracts. Known break: `apps/api/src/http/idempotency.ts:11` reads `OperationDef.idempotency`, which W0-fix1 replaced
   with an explicit allow-list (`packages/contracts/src/api/operations.ts`, see `reports/W0-fix1.md` item 5). Adapt the
   Express middleware to the current contract (contracts are the source of truth — do not re-add the old field). Also adapt
   to W0b's `{data, meta}` envelope, eventId/resource/action events, the Better Auth challenge-cookie security scheme from
   W0-fix1 item 3, and literal stream types.
2. `pnpm install`, then `pnpm verify` must be green (all 6 workspaces). `apps/api/test/v1-routes.test.ts` (route set = spec)
   must pass. Fix only what the merge broke; keep both sides' tests.
Report → `D:\Arbio-Station\orchestration\reports\W-integrate-express.md`: conflicts/breaks + resolutions, test counts.
