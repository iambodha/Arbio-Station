# Brief W-integrate-w3a-2 — bring rb/integrate-w3a up to date with main (one known conflict)

Worktree `D:\Arbio-Station\.wt\integrate-w3a`, branch `rb/integrate-w3a` (your previous integration of W3a, based on 68cf509).
Commit; do NOT push. `git fetch origin && git merge --no-ff origin/main` (main = 518337a: Express shell, intelligence layer,
deterministic tests). Known conflict: `apps/api/src/station/station.ts` — main's W-stabilize replaced per-stream loads with a
private batched `#list()` using `EventStore.loadAll()` (14 call sites, removed unused `svc` params); W3a removed the category/
conversation joins, `#autoExecute`, `#executedOccupancyChanges`, `#afterWrite`, `#occupancyRefs` and added the voice problem-key
identity. Keep BOTH: W3a's semantics + stabilize's batched reads. Also adapt anything W3a code needs from Express/W2 now on main.
`pnpm install`, `pnpm verify` green (the review-fixes demo-path tests must stay fast, < 20 s). Report →
`D:\Arbio-Station\orchestration\reports\W-integrate-w3a-2.md`.
