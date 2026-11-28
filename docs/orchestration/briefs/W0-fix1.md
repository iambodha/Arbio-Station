# Brief W0-fix1 — Address review + security gate on the contracts (on top of W0b)

Worktree `D:\Arbio-Station\.wt\w0b-contracts`, branch `rb/w0b-contracts` (= W0 + W0b envelope/events/voice rename).
Commit in small steps (hook runs `pnpm verify`; Node 22.7+ OK). Do NOT push.

Inputs: `D:\Arbio-Station\orchestration\reports\R-W0-contracts.md` (Codex review: CHANGES REQUIRED — read every row and the
"Independent defect probes" section) and `reports\Q-W0-contracts.md` (Aikido gate FAIL), plus `reports\W0b-contract-followups.md`
(what changed since your W0 work).

Fix:
1. MAJOR `api/streams.ts` `guestAction(type: string…)` → generic literal `guestAction<T extends string>(type: T, …)` so
   `ConversationStreamEvent['type']` is a literal union; add compile-time tests (e.g. `expectTypeOf`/`// @ts-expect-error`) that
   narrowing on `'turn.accepted'` gives its payload and unknown event names are rejected.
2. MAJOR `tools.ts` ExecutionProof: only successful receipts (`accepted`/`completed` — check the enum) can prove
   `execution_confirmed`; rejected receipts belong to `execution_failed`. Negative test: confirmed event with rejected receipt fails.
3. MAJOR `api/operations.ts` verifyTotp security: model Better Auth's password → TOTP challenge-cookie bootstrap correctly
   (challenge cookie security scheme or explicit bootstrap exception; also the existing-session enrolment path). Contract test
   for password-to-TOTP bootstrap (check `apps/api/test` auth tests for the real cookie names).
4. minor `api/openapi.ts` tidy: keep a UTC `Z` pattern on UtcTimestamp; add value-parity tests (accepted/rejected samples
   validated by both Zod and the generated JSON Schema via a small validator already in deps if any — otherwise assert the pattern).
5. minor idempotency exemption: replace the `/v1/auth/` prefix rule with an explicit allow-list of credential-exchange
   operationIds (sign-in, verify-totp); others (get-totp-uri, sign-out, enable 2FA) require `Idempotency-Key` unless you justify
   each in ADR 0005's amendment.
6. GATE: `api/openapi.ts:304` prototype-pollution finding — build that map with `Object.create(null)` / `Map` or guard
   `__proto__`/`constructor`/`prototype` keys so the pattern no longer matches.
7. Regenerate the spec (if tsx cannot start, use the esbuild bundling workaround from W0b's report), `pnpm verify` green.
Report → `D:\Arbio-Station\orchestration\reports\W0-fix1.md` (row-by-row: fixed how, test added).
