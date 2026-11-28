VERDICT: CHANGES REQUIRED

Reviewed rb/w0-contracts at f765b94 against rebuild (e1e1295, ef9288c, f765b94), the W0 brief/report, S1/S2/S3 survey contracts, relevant blueprint requirements, and ARCHITECTURE_PLAN.md integration discipline. Reviewer: Codex. No source edits or commits.

| Severity | File:line | Issue | Suggested fix |
|---|---|---|---|
| major | packages/contracts/src/api/streams.ts:67 | guestAction(type: string, ...) widens all six action frame discriminators to string. ConversationStreamEvent['type'] accepts arbitrary event names, and switching on event.type fails to narrow even unrelated variants. A source-based TypeScript probe narrowing to 'turn.accepted' and reading event.data.turnId fails TS2339 because an action payload remains in the union. Normal typed consumption of the central voice/web SSE contract is broken. Runtime parsing tests miss this. | Preserve the literal with guestAction<T extends string>(type: T, ...); add compile-time checks rejecting unknown event names and narrowing representative action and non-action payloads. |
| major | packages/contracts/src/tools.ts:92 | ExecutionProof's receipt branch accepts all ToolReceipt values, including status: rejected. I reproduced both ExecutionProofSchema and ActionExecutionConfirmedEventSchema accepting a rejected provider receipt. This encodes provider refusal as proof of success, contrary to A-008 and the action lifecycle. | Define a successful receipt shape restricted to accepted/completed for execution proof; retain rejected receipts on failure events. Regenerate OpenAPI and add a negative confirmed-event test. Tool-specific semantics must still distinguish request acceptance from physical completion. |
| major | packages/contracts/src/api/operations.ts:318 | verifyTotp is audience staff, so its generated security requires the arbio.session_token staffSession cookie. Existing Better Auth login deliberately issues no session_token at the password step for enrolled users: TOTP uses challenge cookies to create that session. The existing auth test explicitly asserts this. x-mfa-required: false relaxes MFA, not the declared cookie scheme. An implementation following the contract cannot complete normal sign-in. | Model challenge authentication explicitly, including the existing-session enrollment verification alternative, or delegate to Better Auth with an accurate bootstrap security exception. Do not require an already-created staff session for the sign-in challenge. Add a contract test for password-to-TOTP bootstrap. |
| minor | packages/contracts/src/api/openapi.ts:35 | tidy deletes the date-time validation pattern. Generated UtcTimestamp is only string + format date-time, which permits RFC 3339 offsets; UtcTimestampSchema rejects offsets and requires Z. Thus OpenAPI and Zod accepted shapes differ despite the parity guarantee. Zod rejects 2026-11-28T10:15:00+01:00, while the generated component has no UTC constraint beyond its description. | Retain the date-time pattern or generate an equivalent UTC/Z constraint. Add representative accepted/rejected value parity tests beyond equality to the generator itself. |
| minor | packages/contracts/src/api/operations.ts:336 | The brief/integration discipline require Idempotency-Key on every mutation, but all auth mutations are exempt (also lines 351 and 377: get-totp-uri and sign-out). Tests permit this simply because the path begins /v1/auth/. Avoiding sign-in session replay does not establish an approved exception for every auth mutation. | Require the header outside a precisely defined credential-exchange exception, or obtain a manager decision updating the requirement/ADR. Test explicit exempt operation IDs rather than every auth path. |

Verification evidence (Node v22.23.2; existing installed workspace dependencies)

pnpm is not on PATH. corepack pnpm --version failed with EPERM creating its default cache under C:\Users\soman\AppData\Local\node\corepack\v1. I used installed package-local .CMD tools directly, without installing dependencies or changing package files.

From packages/contracts:
- .\node_modules\.bin\tsc.CMD --noEmit -p tsconfig.json: passed.
- .\node_modules\.bin\tsc.CMD --noEmit -p tsconfig.browser.json: passed.
- .\node_modules\.bin\biome.CMD check .: passed.
- .\node_modules\.bin\vitest.CMD run: passed, including generated-spec freshness, schema/export parity, refs, state machines, tool/event and browser-safety checks.

Result tail:

    Checked 40 files in 49ms. No fixes applied.
    Test Files  4 passed (4)
         Tests  47 passed (47)
    Duration  1.86s

From apps/api:
- .\node_modules\.bin\tsc.CMD --noEmit: passed.
- .\node_modules\.bin\biome.CMD check .: passed, 93 files, no fixes.
- .\node_modules\.bin\vitest.CMD run test/v1-routes.test.ts --hookTimeout=120000 --maxWorkers=1 --reporter=verbose: passed.

Result tail:

    Test Files  1 passed (1)
         Tests  7 passed (7)
    Duration  6.92s

The route test exercised all 126 spec operations and verified operationId/501 problem+json responses, exact route-set parity, legacy health/me/404 behavior, and browser CORS headers.

A full API run with --hookTimeout=120000 --maxWorkers=2 stopped producing output after its RUN banner and was interrupted; no pass is claimed for that attempt. The subsequent one-worker full run passed; final evidence follows below.

Independent defect probes:
- Rebuilt contracts with .\node_modules\.bin\tsc.CMD -p tsconfig.build.json (passed), then used Node ESM against fresh dist:

    Rejected receipt accepted as ExecutionProof: true
    Rejected receipt accepted as confirmed event: true
    Zod accepts offset: false
    OpenAPI UtcTimestamp: {"type":"string","format":"date-time","description":"ISO-8601 instant in UTC with Z suffix, e.g. 2026-11-28T09:00:00.000Z."}
    verifyTotp security: [{"staffSession":[]}]

- A temporary .mts source probe outside the repository was removed after use. Compiled with package-local tsc and --ignoreConfig --noEmit --strict --skipLibCheck --target ES2022 --module NodeNext --moduleResolution NodeNext. Assigning 'not.a.real.event' to ConversationStreamEvent['type'] produced no diagnostic. Narrowing event.type to 'turn.accepted' and reading event.data.turnId produced TS2339: Property 'turnId' does not exist on the union containing GuestActionNotice.
- git diff --check rebuild...HEAD: passed. Working tree clean at review start.

Scope, architecture, security, and test assessment:
- All five deliverable groups are present: generated OpenAPI, browser-safe Zod package, per-module 501 route skeletons, six ADRs, and ownership map. Legacy routes remain. No business implementation or extra planner was introduced.
- Root package.json was not changed by W0. Dockerfile edits are necessary to include/build the new runtime dependency; tooling-owner overlap should be reconciled.
- No new secrets, unsafe process/shell execution, path traversal, CI-permission changes, or request-body logging were found in the diff. Authorization is intentionally absent on data-free 501 skeletons, within the brief; implement it before replacing these with data handlers.
- No existing assertions were weakened and no skips/todos introduced. API vitest.config.ts is unchanged from rebuild: hookTimeout 120000, testTimeout 20000, maxWorkers 2. The builder's reported --testTimeout=60000 is a command-line increase, not a committed change. It may accommodate loaded PGlite/auth runs, but does not establish the default timeout passes; my rerun retains testTimeout 20000.
- Integration discipline now requests company-style {data, meta:{nextCursor}} and {eventId, resource, action}, explicitly asking for a W0 follow-up if {data,nextCursor} was used. W0 follows its original brief. Coordinate that follow-up before freezing clients; do not mix envelope versions. Express migration is explicitly after W0 and is not a defect here.
- Builder report is stale about commits and root scripts: changes are now committed and current root scripts already use pnpm -r. Its earlier missing-contracts-build warning is not a current reproduced failure.
- Docker build, complete monorepo verify, and Aikido scan were not run. Target Node 24 execution remains unverified on this Node 22 machine.
Additional verification:
- apps/api .\node_modules\.bin\tsc.CMD -p tsconfig.build.json: passed.
- The TOTP finding is corroborated by apps/api/test/auth.test.ts:51-56: an enrolled user's password response has twoFactorRedirect: true and the challenge cookie set explicitly lacks session_token. This existing test also passed during the reviewer full-suite rerun.


Full API suite final result:
Command (apps/api): .\node_modules\.bin\vitest.CMD run --hookTimeout=120000 --maxWorkers=1 --reporter=verbose
Exit code: 0. Existing testTimeout 20000 retained; no tests skipped.

Result tail:

    Test Files  22 passed (22)
         Tests  158 passed (158)
    Start at  22:29:17
    Duration  278.20s (tests 86%, import 13%, transform 1%)

This includes auth, hardening, legacy station/demo/guest flows, audit/event store, v1 contracts, and dependency loading. Green tests do not cover the reproduced contract defects above. Final merge verdict remains CHANGES REQUIRED.
