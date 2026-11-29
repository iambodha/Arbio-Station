# Brief W2-fix1 — address the W2 review (CHANGES REQUIRED)

Worktree `D:\Arbio-Station\.wt\w2-intelligence`, branch `rb/w2-intelligence`. Commit each fix with its test (hook OK); do NOT push.
Input: `D:\Arbio-Station\orchestration\reports\R-W2-intelligence.md` — fix EVERY row (6 major + minors), using the reviewer's
reproductions as regression tests:
1. assembler: every model-bound string (problem object labels/rooms, history labels, titles, any free text) goes through one
   `clean()` / `sanitizeText` boundary; add a final sanitization pass over the serialized `dataBlock`.
2. Provider API-key masking (OpenAI `sk-…`, Google `AIza…`, bearer tokens) in `sanitizeText` AND in every run/step error
   path (shared redactor used by llm/errors.ts, sanitize.ts, runs.ts).
3. Quarantined evidence: drop/replace the title too (not only the excerpt); the injected instruction must not reach the prompt.
4. Copilot proposals go through the same `guardPlan` WITH the configured `ToolInputValidator` as the planner (one code path).
5. Budgets: after every attempt (success too) check cost + wall-clock; an over-budget result → `budget_exhausted` escalation,
   not accepted.
6. Cancellation: propagate the abort signal through retrieval, rules path, proposal loops, completion; a cancelled run ends
   `cancelled`, never `completed`, and emits no proposals after cancel.
7. Minors: completed-stream resume returns terminal state instead of hanging; any others in the table.
`pnpm verify` green. Report → `D:\Arbio-Station\orchestration\reports\W2-fix1.md` row by row.
