# W-integrate-express: Express shell merged onto main (contracts v1)

STATUS: DONE. `pnpm verify` is green on all 6 workspaces, and `apps/api/test/v1-routes.test.ts` passes.
There are two commits on `rb/integrate1` (base `68cf509` = main). Nothing was pushed, and the working tree is clean.

| commit | subject |
|---|---|
| `2183586` | test(web): make the Timeline "today" check independent of the hour |
| `43e012a` | merge: Express 5 API shell (rb/w-express) onto contracts v1 (`--no-ff`, parents `2183586` + `2c0cbcb`) |

Both commits went through the pre-commit hook (`pnpm check`: typecheck, Biome and all tests), and it passed.

## Textual merge
- The merge base is `f765b94`. The only file both sides changed was `apps/api/test/auth.test.ts`, and git merged it on its own.
- The lockfile came from w-express: `hono` was removed, and `express`, `helmet` and their types were added. `pnpm install` found the lockfile already up to date.
- There were no textual conflicts. Every break below was semantic, and `tsc` or the tests found it.

## Semantic breaks and how I fixed them (all in `43e012a`)
I treated the contracts as the source of truth. I changed nothing in `packages/contracts`, and `docs/api/openapi.yaml` is unchanged.

1. **`OperationDef.idempotency` removed (W0-fix1 item 5).** This was the known break, a TS2339 error at `apps/api/src/http/idempotency.ts:11`.
   - `requiresIdempotencyKey(op)` now returns `idempotencyOf(op) === 'required'`, using the function exported by contracts.
   - So the rule is the contract's `IDEMPOTENCY_EXEMPTIONS` Map, keyed by operationId: GET needs no key, the 5 exempt operations need none, and everything else does. I did not add the old field back.
   - New test in `v1-routes.test.ts`, "takes the Idempotency-Key requirement from the contract allow-list". The set of non-GET spec operations that the middleware treats as exempt must equal `IDEMPOTENCY_EXEMPTIONS.keys()`, and no GET requires a key. An exempt `POST /v1/auth/sign-out` sent without a key is never refused with `idempotency_key_required`.
2. **`{data, meta}` page envelope (W0b).** `test/http-kit.test.ts` failed with TS2353 because it still sent and expected `{data, nextCursor}`.
   - It now sends `meta: {nextCursor: null, limit, hasMore: false}` and expects `meta: {nextCursor: null, limit: 50, hasMore: false}`.
   - `src/http/page.ts` needed no change: it already uses `pageOf()` and names no envelope fields.
3. **`eventId` / `resource` / `action` on stream frames (W0b), and literal stream types (W0-fix1 item 1).**
   - `src/http/sse.ts`: `StreamFrame` now requires `eventId`, `resource` and `action`, and the wire-format doc was updated to match. `streamFrames` already serialized the whole frame, so these fields go out unchanged.
   - The test helper `frame()` builds its envelope with the contract's `eventEnvelope()`.
   - The replay test now also asserts that `eventId === id` and that `resource`/`action` (`case`/`updated`) are on the wire.
   - New type-level test "serves every contract stream union as-is". It checks that `ConversationStreamEvent`, `GuestStreamEvent`, `AgentStreamEvent`, `DomainEventFrame` and `ChangeNoticeFrame` each extend `StreamFrame`. It also checks that a `FrameSource<ConversationStreamEvent>` listener receives the exact literal union, and that `type` is not `string`. These checks run under `tsc` because the api tsconfig includes `test/`.
4. **Better Auth challenge-cookie security scheme (W0-fix1 item 3).**
   - The Express `/v1/auth/*` routes already delegate to Better Auth. For `mfaRequired: false` operations, `authorize()` lets Better Auth check the credential, so verifyTotp accepted the challenge cookie or the pre-enrolment session without any code change.
   - Adaptations in `src/v1/authorize.ts`:
     - The participant-audience session check used a hard-coded regex, `/arbio\.session_token=/`. It now matches cookie names against the contract's `STAFF_SESSION_COOKIE`, with or without the `__Secure-` prefix.
     - The check is a plain name comparison, not a runtime-built `RegExp`, to avoid non-literal-regexp scanner findings.
     - Comments say that the challenge cookie is not a session.
   - `v1-routes.test.ts`, test "/v1/auth/* is Better Auth" now checks the bootstrap over **/v1**, using the contract constants and schemas:
     - The password step parses as `SignInEmailResponseSchema`. It sets `TWO_FACTOR_CHALLENGE_COOKIE` and does not set `STAFF_SESSION_COOKIE`.
     - The challenge cookie alone gets 401 on `GET /v1/cases`.
     - verify-totp with only the challenge cookie returns 200. Its body parses as `TwoFactorVerifiedSchema` and it sets `STAFF_SESSION_COOKIE`.
   - This closes the limit W0-fix1 recorded: before this merge, `/v1/auth` was still a 501 skeleton.
5. **`apps/api/test/auth.test.ts` (from main, W0-fix1).** The new production-cookie case called `t.app.request(...)`, the Hono API, and failed with TS2349 because an Express app is not callable that way. It now calls `t.request(...)`, the Express shell's in-process test helper. The test logic is unchanged.

## Outside the brief: a pre-existing time-of-day failure on main (`2183586`, separate so you can drop it)
- **Symptom:** `apps/web/src/staff/case-workspace/timeline/Timeline.test.tsx` failed during my first `pnpm verify`. It expected `HH:MM` and got `Sat 13:00`.
- **Not caused by the merge:** the merge touches no `apps/web` files.
- **Cause:** the test pinned "today" to `setUTCHours(12)` on the UTC date. `Timeline` compares calendar days in `Europe/Berlin`, and between 00:00 and 01:00 Berlin time (02:00 in summer) that instant is already yesterday there. The run happened at 00:16 CET, so the test fails on main every night in that window, and the pre-commit hook fails with it.
- **Fix:** one line, test only. "Today" is now `new Date()`, which is always today in Berlin. The component is unchanged.
- **Why a separate commit before the merge:** otherwise the hook could not pass that night. To get there I saved my adaptations as a patch and aborted the uncommitted merge. I then committed this fix on main, which passed the hook (api 160, web 174), and redid the merge and re-applied the patch.

## Test counts (final `pnpm verify`, exit 0, Node v22.23.2, pnpm 10.30.3)
`pnpm verify` ran all its steps: verify:scripts, build, typecheck, Biome and tests. All passed.

| workspace | files | tests | main alone | w-express alone |
|---|---:|---:|---:|---:|
| packages/tickets | 37 | 265 | 265 | 265 |
| packages/api-client | 1 | 5 | 5 | 5 |
| packages/contracts | 6 | 60 | 60 | 52 |
| apps/web | 31 | 174 | 174 | — |
| apps/voice | 47 | 453 | 453 | 453 |
| apps/api | 23 | **185** | 160 | 181 |

- **How the api count adds up:** 185 = 181 (w-express) + 2 (W0-fix1 auth tests from main) + 1 (new v1-routes idempotency test) + 1 (new http-kit stream-union test). All tests from both sides are kept.
- **Per-file test counts (`it(` in the source):**
  - `v1-routes`: 12 on w-express, 13 now.
  - `http-kit`: 15 on w-express, 16 now.
  - `auth`: 19 on main, 19 now.
- The "main alone" column is the hook run of `2183586`.
- **Duration:** the api suite took 258 s, against about 125 s in W0-fix1. That is because other agents' suites were sharing the machine. The S02/S07 flake in `review-fixes.test.ts` that W0-fix1 reported did not happen in either run.
- `git diff --check 68cf509..HEAD`: clean.

## Files changed by this integration (beyond the merged branch)
- `apps/api/src/http/idempotency.ts`
- `apps/api/src/http/sse.ts`
- `apps/api/src/v1/authorize.ts`
- `apps/api/test/auth.test.ts`
- `apps/api/test/http-kit.test.ts`
- `apps/api/test/v1-routes.test.ts`
- `apps/web/src/staff/case-workspace/timeline/Timeline.test.tsx` (separate commit)

## Not done / notes
- No Aikido scan was run on the merged tree. The w-express gate findings were already fixed on that branch (helmet, SSE caps), but the merged tree still needs its Q gate scan.
- The `/v1` handlers are still the 501 skeletons, as on w-express. Only `/v1/auth/*` is live.
