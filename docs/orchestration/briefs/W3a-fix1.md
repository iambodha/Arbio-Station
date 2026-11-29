# Brief W3a-fix1 — address the W3a review (CHANGES REQUIRED)

Worktree `D:\Arbio-Station\.wt\w3a-cases`, branch `rb/w3a-cases`. Edit; the manager commits (your sandbox can't write the
git index) — list your intended commit groups in the report. Input: `D:\Arbio-Station\orchestration\reports\R-W3a-cases.md`
(read every row incl. its reproductions).

Fix: B-1 (regenerate lockfile with `pnpm install`; remove the contracts(dev)→tickets→contracts workspace cycle — move the
legacy-mapping compatibility tests so contracts no longer devDepends on tickets, e.g. into packages/tickets/test), B-2 (redact
ONLY known free-text fields; structured tool input / receipt / providerRef / fingerprint fields round-trip unchanged; test with
numeric providerRef + postal code + room number), M-1 (policy-driven approval expiry; `expire_approval` command cancels the
action; reject/take_over allowed after expiry), M-2 (legacy station: use the voice payload's stable per-problem key as explicit
identity like a detector dedupeKey, so one call about one heater = one case, and an urgency bump updates that case; test it),
M-3 (document as voice dependency in your report — W4 will carry case/problem ids; no code change required beyond a clear
error), m-1 (tie receipt to the execution attempt: adapterId/mode must match), m-2 (per-problem fixReportedAt required for
guest confirmation), m-3 (derive card impact from tool definition/policy or null; include evidence ids when available),
m-4 (partial-vote event), m-5 (fingerprint window only for closed problems; active same object+location → candidate /
clarification), m-6 (guest actor gets guestCaseOf + no events from execute), m-7 (declare indexes/FKs in schema.ts; add
BEFORE TRUNCATE to the append-only trigger — leave the migration NUMBER/location to the integration agent), m-8, m-9.
`pnpm verify` green (if tsx can't start in your sandbox, run the vitest/tsc binaries directly as before). Report →
`reports/W3a-fix1.md` row by row.
