# Brief W1-fix1 — address the W1 review + Aikido gate (both CHANGES REQUIRED / FAIL)

Worktree `D:\Arbio-Station\.wt\w1-evidence`, branch `rb/w1-evidence`. Commit each fix with its regression test (hook OK); do
NOT push. Inputs: `D:\Arbio-Station\orchestration\reports\R-W1-evidence.md` (fix EVERY row, use the reviewer's reproductions as
tests) and `reports\Q-W1-evidence.md` (Aikido FAIL).

Review majors: (1) `recordResolution`/`recordFeedback` must run the same secret scrubber + vault as the importer before
anything is stored, indexed or marked aiEligible; (2) `searchConversations`/history search must apply source visibility,
freshness/effective dates and `ai_eligible` exactly like `retrieve()` (one shared filter); (3) `getSource` for a guest returns
only cases the guest is authorized for (or none) — never unrelated case ids; (4) the legacy case resolver must be tenant-scoped
(use ctx.tenantId; no global lookups); (5) vault scope columns get composite tenant foreign keys (new migration 0006 — the
integration agent may renumber), plus the reviewer's minors (pagination overfetch, …).
Aikido gate: replace template-literal SQL in `context/service.ts:362` and `db/evidence-schema.ts:51-58, :105` with Drizzle
`sql` parameters / `sql.identifier` from an explicit allow-list (no string interpolation into SQL at all); `importer.ts:86`
resolve each file path and assert it stays inside `dataDir` (path containment), reject otherwise.
`pnpm verify` green. Report → `D:\Arbio-Station\orchestration\reports\W1-fix1.md` row by row.
