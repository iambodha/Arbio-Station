# Brief W-stabilize — make the two load-sensitive tests deterministic (they block every commit)

Worktree `D:\Arbio-Station\.wt\stabilize`, branch `rb/stabilize` (from `main`). Commit; do NOT push.
The machine runs ~6 agents' test suites concurrently; these two tests time out / race under that load and block the
pre-commit hook for everyone:
1. `apps/api/test/review-fixes.test.ts` › "review: the demo path (S07 priority jump, S02 lockout) behaves like…" — replays
   hours of demo with `/demo/advance`; 20 s testTimeout exceeded (S02 ~21–67 s). Make it fast and deterministic: share one
   PGlite + station per describe, advance the simulated clock in larger steps / only to the events the assertions need, avoid
   redundant full replays (S1 report §5 #15: `CaseService.list()` replays all streams — cache within the test or use the
   projection), so it runs well under 20 s alone and under load. Keep EVERY assertion.
2. `apps/voice/apps/server/src/app.test.ts` › "WebSocket protocol › charges connect-time snapshots to the byte budget so
   reconnect churn cannot bypass it" — fails intermittently with `expected true to be false` under load. Find the race
   (likely wall-clock windows / timers / event ordering), make it deterministic with fake timers or explicit awaits on the
   server's accounting, keeping the security assertion.
Do NOT raise global timeouts, skip, retry, or weaken assertions. Prove determinism: run each file 10× in a loop while
running `pnpm --filter @arbio-station/tickets test` concurrently for load, all green. Then `pnpm verify`.
Report → `D:\Arbio-Station\orchestration\reports\W-stabilize.md`: root causes, fixes, 10× evidence.
