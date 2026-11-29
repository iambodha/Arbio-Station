# W0-fix1: review and security-gate fixes on the contracts

Agent: Devin W0-fix1. Worktree `D:\Arbio-Station\.wt\w0b-contracts`, branch `rb/w0b-contracts`.
Base `9b726ef` (W0 + W0b). Six commits on top, not pushed. Working tree is clean.

| Commit | Item |
|---|---|
| `18333ca` | 1. MAJOR: literal stream frame types |
| `4db6aa3` | 2. MAJOR: ExecutionProof accepts only successful receipts |
| `b44d5b2` | 3. MAJOR: verifyTotp challenge-cookie bootstrap |
| `3b00779` | 5. minor: explicit idempotency allow-list |
| `53d258a` | 6. GATE: prototype-pollution pattern in `openapi.ts` |
| `a149e49` | 4. minor: keep the UtcTimestamp Z pattern, plus value-parity tests |

Every commit went through the pre-commit hook (`pnpm check`: typecheck + Biome + all workspace tests).
The final `pnpm verify` passed (exit 0); evidence is at the end.

## Row-by-row (R-W0-contracts.md and Q-W0-contracts.md)

### 1. MAJOR `api/streams.ts` guestAction widened `type` to `string` (fixed)
- **Fix:** `guestAction = <T extends string>(type: T, doc: string) => named('Conversation', type, …)`.
  Now all six action frames keep their literal discriminators. `ConversationStreamEvent['type']` is
  the literal union of the 20 frame names, and `switch (event.type)` narrows.
- **Test:** new file `packages/contracts/test/stream-types.test.ts`.
  - `expectTypeOf<ConversationStreamEvent['type']>()` equals the union of `CONVERSATION_STREAM_EVENT_TYPES` and is not `string`.
  - `// @ts-expect-error` rejects assigning `'not.a.real.event'` to that type.
  - Narrowing `'turn.accepted'` gives a payload with `turnId` and no `guestSummary`. `action.execution_confirmed` gives exactly `GuestActionNotice`.
  - The `resource` literal is `'action'`. Agent and guest unions also have literal types.
  - An exhaustive `switch` with a `never` default reads each variant's own payload.
  - At runtime, a parsed `turn.accepted` frame narrows. An unknown event name fails to parse.
  - These checks run under `pnpm typecheck`, because `tsconfig.json` includes `test/`.
- **Proof the test catches the bug:** I put the old `(type: string)` signature back temporarily. `tsc` then failed with TS2339 errors (`Property 'turnId' does not exist on type … | { actionId … }`), the reviewer's exact probe error, plus TS2322 in the `never` branch. Then I restored the fix.

### 2. MAJOR `tools.ts` ExecutionProof accepted rejected receipts (fixed)
- **Fix (`packages/contracts/src/tools.ts`):** the receipt status enum is `accepted | completed | rejected`.
  - New `SuccessfulToolReceiptSchema` = `ToolReceiptSchema.extend({ status: enum(['accepted','completed']) })`, registered as component `SuccessfulToolReceipt`.
  - New `RejectedToolReceiptSchema` (`status: literal('rejected')`), registered as component `RejectedToolReceipt`.
  - `ExecutionProof.receipt` is now `SuccessfulToolReceipt`.
- **`events.ts`:**
  - `action.execution_failed.receipt` is now `RejectedToolReceipt | null`. Its description already said "refused or failed before any effect", so an accepted receipt there was contradictory.
  - `guest.notified.receipt` is now `SuccessfulToolReceipt`, because a refused delivery is not "delivered". This is the same class of defect. I fixed it although the review did not name it.
  - `Action.proof` and `ToolExecution.receipt` are unchanged. ToolExecution still records whatever the adapter returned.
- **Docs:** ADR 0003 has a new "Amended (W0-fix1)" section. It also says that tool semantics still separate request acceptance from physical completion (the reviewer's caveat).
- **Test:** `events-tools.test.ts`, test "a rejected receipt never proves a confirmation; it belongs on execution_failed (A-008)".
  - `accepted` and `completed` both pass `ExecutionProofSchema` and `ActionExecutionConfirmedEventSchema`.
  - `rejected` fails `ExecutionProofSchema`, `ActionExecutionConfirmedEventSchema` and `DomainEventSchema`. This is the requested negative test.
  - The failed event accepts a rejected receipt or `null`, and rejects an `accepted` receipt.
  - The base `ToolReceiptSchema` still accepts `rejected`.

### 3. MAJOR `api/operations.ts` verifyTotp required an existing staffSession (fixed)
- **Real cookie names, checked rather than assumed:** `better-auth/dist/plugins/two-factor/constant.mjs` sets `TWO_FACTOR_COOKIE_NAME = "two_factor"`, and `apps/api` uses `cookiePrefix: 'arbio'`. A temporary probe (deleted afterwards) showed the password step for an enrolled user sends:
  - `arbio.session_token=; Max-Age=0` (cleared)
  - `arbio.session_data=; Max-Age=0` (cleared)
  - `arbio.two_factor=2fa-…; Max-Age=600; HttpOnly; SameSite=Strict` (set)
- **Contract changes:**
  - `openapi.ts`: exported `STAFF_SESSION_COOKIE = 'arbio.session_token'` and `TWO_FACTOR_CHALLENGE_COOKIE = 'arbio.two_factor'`. New security scheme `twoFactorChallenge` (apiKey, cookie `arbio.two_factor`). Its description says it is accepted only by verifyTotp, is consumed there, and is not a session.
  - `OperationDef.twoFactorChallenge?: boolean`, set only on verifyTotp. Generated security is `[{twoFactorChallenge: []}, {staffSession: []}]`: the challenge cookie (sign-in) OR the pre-enrolment session (the existing-session path: signInEmail → enableTwoFactor → verifyTotp). `x-mfa-required: false` stays.
  - `enableTwoFactor`, `getTotpUri` and `signOut` stay `staffSession` with `x-mfa-required: false`.
  - The signInEmail and verifyTotp descriptions now explain both paths.
  - `bodies.ts` `SignInEmailResponse` was wrong for the not-yet-enrolled path (it required `twoFactorRedirect`, but Better Auth returns `{redirect, user}`). It is now a union:
    - `{ twoFactorRedirect: true, twoFactorMethods: ['totp'] }`
    - `{ redirect: boolean, user: AuthUser }`

    `AuthUserSchema` moved above it to avoid a temporal dead zone (TDZ) error.
  - Conventions text and ADR 0005 "Amended (W0-fix1)" document the bootstrap.
- **Contract test (`openapi.test.ts`):** "models the Better Auth password → TOTP bootstrap".
  - Checks the scheme name and type.
  - signInEmail security is `[]`. verifyTotp has exactly the two alternatives and `x-mfa-required: false`.
  - The challenge scheme is used by verifyTotp and by no other operation.
  - Both password-step bodies parse. `{twoFactorRedirect: false}` does not.
- **API tests (`apps/api/test/auth.test.ts`, run against the real Better Auth and PGlite):**
  - Enrolled path: the password body parses as `SignInEmailResponse`. The response sets `TWO_FACTOR_CHALLENGE_COOKIE`, does not set `STAFF_SESSION_COOKIE`, and explicitly clears it. **verify-totp with only the challenge cookie** returns 200, the body parses as `TwoFactorVerified`, the session cookie is set and the challenge cookie is cleared. `/me` then returns 200.
  - Enrolment path: the password step sets `STAFF_SESSION_COOKIE` and no challenge cookie. With only that session cookie, enable returns 200 and verify-totp returns 200 and sets a session.
  - Production: an enrolled account's password step sets `__Secure-arbio.two_factor` and not `__Secure-arbio.session_token`.
  - Helpers `cookieNames` / `clearedCookieNames` tell set cookies apart from cleared (`Max-Age=0`) ones.
  - auth.test.ts: 19/19 passed in isolation.
- **Limit:** today `/v1/auth/*` is still the 501 skeleton. The live auth is mounted at `/auth`, so the API tests use `/auth`. When `/v1/auth` delegates to Better Auth, these same constants and tests apply.

### 4. minor `api/openapi.ts` tidy dropped the UTC pattern (fixed)
- **Fix:** `tidy` now removes the regex only for `format: date`. For date-time it keeps Zod's exact pattern, which requires a `Z` suffix, rejects offsets and checks calendar dates. There is only one `format: date-time` node in the spec (the `UtcTimestamp` component; everything else `$ref`s it), so the YAML grows by one line.
- **Test (`openapi.test.ts`, describe "value parity: Zod and the generated JSON Schema accept the same values"):**
  - 5 accepted and 14 rejected samples are checked against both `UtcTimestampSchema` and `new RegExp(spec pattern, 'u')`. Rejected samples include `+01:00`, `-00:00`, no zone, lowercase `z`, a space instead of `T`, no seconds, hour 24, minute 60, a bare `.`, Feb 30, Feb 29 in 2025 and 1900, a date only, and the empty string.
  - Every `format: date-time` node in the spec must carry the UTC pattern.
  - LocalDate is `format: date` and Zod rejects every non-full-date.
- **Validator:** `ajv` exists only as a transitive package in `node_modules/.pnpm` and is not a dependency of contracts. I did not add it. The tests check the pattern directly, as the brief allows.
- **Proof the test catches the bug:** with the old tidy the `pattern` is absent, so `typeof utc.pattern === 'string'` fails.

### 5. minor idempotency exemption by `/v1/auth/` prefix (fixed)
- **Fix:** removed `OperationDef.idempotency` and the five `idempotency: 'none'` entries. New `IDEMPOTENCY_EXEMPTIONS: ReadonlyMap<operationId, reason>`.
  - `idempotencyOf(op)` is `get` or `IDEMPOTENCY_EXEMPTIONS.has(operationId)` → `'none'`, otherwise `'required'`.
  - It is a Map, so prototype keys like `constructor` and `__proto__` cannot match.
  - The spec emits `x-idempotency-exemption: <reason>` on each exempt operation.
- **Decision for you (manager):** I kept 5 exemptions, each justified in the ADR 0005 W0-fix1 amendment:
  - `signInEmail`, `verifyTotp`: credential exchange. No principal exists yet to scope a key to, and a replay would re-issue a challenge or session.
  - `enableTwoFactor`, `getTotpUri`: the response carries `totpURI`, the TOTP shared secret. A replay store would keep a second copy of an MFA secret. Enable rotates only the pending, unverified secret; get-totp-uri has no side effect.
  - `signOut`: naturally idempotent, and after success there is no principal left to scope a key to.

  If you disagree with an entry, delete it from the Map. The header then becomes required for that operation, and the spec and tests follow; only the pinned set in the test needs editing.
- **Test (`openapi.test.ts`, "requires Idempotency-Key on every non-GET call except the explicit, justified allow-list"):**
  - The exempt set is pinned to exactly these 5 operationIds.
  - In the spec, exempt operations have no `IdempotencyKey` parameter and do have the matching `x-idempotency-exemption`. All other non-GET operations have the parameter and no exemption.
  - A hypothetical `POST /v1/auth/new-thing`, `constructor` and `__proto__` all resolve to `'required'`.

### 6. GATE Aikido `AIK_js_prototype_pollution_recursive_func_call` at `openapi.ts:304` (fixed, re-scan pending)
- **Fix:**
  - `ERROR_RESPONSES` and `STATUS_TEXT` are now `ReadonlyMap<number, string>`.
  - `components.responses` is built with `Object.fromEntries([...ERROR_RESPONSES].map(…))`.
  - The paths table is built from a `Map<path, Map<method, op>>` and then `Object.fromEntries`.
  - `componentJsonSchemas` and the per-operation `responses` use `Object.fromEntries` too.
  - No code in `openapi.ts` assigns `obj[dynamicKey] = fn(…)` in a loop any more.
- **Evidence:** the regenerated `docs/api/openapi.yaml` is **byte-identical** to the one before the refactor (`cmp` succeeded).
- **Not done:** my `aikido_scan_paths` call was declined in this session, so I have **not** confirmed that the finding is gone. The Q gate re-scan should confirm it. The three pre-existing lockfile advisories are outside this brief's scope.

### 7. Spec regeneration and verification
- `pnpm --filter @arbio-station/contracts gen:openapi` (tsx) **worked** in this session (the W0b `os.userInfo` failure did not happen), so the esbuild workaround was not needed. The spec freshness test (`spec toEqual buildOpenApiDocument()`) passes.
- **New components:** `SuccessfulToolReceipt`, `RejectedToolReceipt`.
- **New security scheme:** `twoFactorChallenge`.
- **New extension:** `x-idempotency-exemption`.
- **Breaking changes for consumers:** `SignInEmailResponse` is now a union, and `OperationDef.idempotency` is gone (no other code used it, checked with grep).

## Verification evidence (Node v22.23.2, pnpm 10.30.3)
- Final `pnpm verify`: **exit 0**. Script checks, build of all packages, typecheck and Biome all passed. Tests:

  | Package | Files | Tests |
  |---|---:|---:|
  | tickets | 37 | 265 |
  | api-client | 1 | 5 |
  | contracts | 6 | 60 (was 52) |
  | web | 22 | 125 |
  | voice | 47 | 453 |
  | api | 22 | 160 (was 158; +2 new auth tests) |

  The API suite took 125.5 s. The full log is in `%TEMP%\w0fix1-verify2.log`.
- `git diff --check 9b726ef..HEAD`: clean. 14 files changed, +820/-112.
- **Flaky test, unchanged:** `apps/api/test/review-fixes.test.ts`, cases S07 and S02 (legacy demo-path tests). They took 20.7 to 27.6 s against the committed 20 s `testTimeout`, and failed some hook runs and the first `pnpm verify`.
  - At those times the CPU was at 84% with about 25 node processes. Most were other agents' test suites (`w2-intelligence`, `w1-evidence`, `w-express`), not mine.
  - The file passes on its own (10/10), and every commit landed on a green retry with no code change between attempts. The commit that hit it twice was the byte-identical refactor.
  - I did not raise the timeout or change the test. If concurrent agents keep sharing this machine, consider serializing the API suites.

## Files touched
- `packages/contracts/src/api/streams.ts`
- `packages/contracts/src/tools.ts`
- `packages/contracts/src/events.ts`
- `packages/contracts/src/api/operations.ts`
- `packages/contracts/src/api/openapi.ts`
- `packages/contracts/src/api/bodies.ts`
- `packages/contracts/src/api/conventions.ts`
- `packages/contracts/test/stream-types.test.ts` (new)
- `packages/contracts/test/events-tools.test.ts`
- `packages/contracts/test/openapi.test.ts`
- `apps/api/test/auth.test.ts`
- `docs/api/openapi.yaml` (generated)
- `docs/adr/0003-action-lifecycle-and-receipts.md`
- `docs/adr/0005-api-conventions.md`

No `apps/api/src` changes, no dependency or lockfile changes, no push.
