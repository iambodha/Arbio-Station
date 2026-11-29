# Brief W5-fix1 — address the W5-wire review (CHANGES REQUIRED)

Worktree `D:\Arbio-Station\.wt\w5-wire` (uncommitted W5-wire work on `rb/w5-wire`). Edit only; the manager commits.
Input: `D:\Arbio-Station\orchestration\reports\R-W5-wire.md` — fix EVERY row:
- major CorrectStation: feedback target must reflect what the employee corrects (recommendation / evidence / fact / plan step /
  draft reply / brief) with the right target id from the contract Feedback schema; test each.
- major sse.ts: only cursor-expiry (per contract error type) restarts from scratch; 404/410/422/other non-retryable 4xx are
  terminal → surface a Problem and stop; 5xx/network use bounded backoff. Tests for each class.
- minors: add `renderHook` tests for useWorkspace (A→B case switch fences, changed-payload new idempotency key, unchanged
  retry reuses key, unmount aborts); take-over only when the contract says so (`allowedDecisions` includes `take_over` or the
  explicit operation is allowed — if the contract lacks a signal, add optional `canTakeOver`/`take_over` additively);
  aborts during body parsing reported as aborted, not protocol error; check 2xx status against the operation's documented
  success status (202 = accepted, not done); document `OperationsRow.channel` as the primary conversation's channel.
Run web typecheck/test/build + contracts check (+ regenerate the spec if contracts changed). Report →
`D:\Arbio-Station\orchestration\reports\W5-fix1.md`.
