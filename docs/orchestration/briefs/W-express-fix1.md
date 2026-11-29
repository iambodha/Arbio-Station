# Brief W-express-fix1 — review + Aikido gate fixes for the Express shell

Worktree `D:\Arbio-Station\.wt\w-express`, branch `rb/w-express`. Commit (hook OK); do NOT push.
Inputs: `D:\Arbio-Station\orchestration\reports\R-W-express.md` (CHANGES REQUIRED) and `reports\Q-W-express.md` (Aikido FAIL).

1. MAJOR `apps/api/src/http/sse.ts` backpressure: honour `res.write()` returning false — bounded per-connection queue (e.g. 1 MiB
   or 1,000 frames); await `drain` with disconnect/error cancellation; when the cap is exceeded close the connection (client
   reconnects with Last-Event-ID). Make `send()`'s contract explicit; tests: write() returns false, slow client, disconnect.
2. minor `sse.ts:123` bounded dedupe: only dedupe across the replay→live handoff (track high-water cursor / clear the set once
   live), test overlap dedupe + bounded memory after many live frames.
3. GATE `AIK_express-without-helmet` (app.ts:188): use `helmet` (add dependency, latest 8.x) configured to produce EXACTLY the
   headers `securityHeaders()` sets today (CSP, HSTS, frame-ancestors/X-Frame-Options, nosniff, referrer policy, COOP/CORP…),
   replacing or wrapping the custom middleware; `app.disable('x-powered-by')`. Keep the header-equality test (add one if
   missing: snapshot of security headers for `/health` and a `/v1` 401).
4. Pagination helper in `apps/api/src/http/`: build list envelopes ONLY via `pageOf()`/`PageSchema` from `@arbio-station/contracts`
   (no hand-written `{data,nextCursor}`), so the upcoming merge with the contracts change to `{data, meta}` needs no edits here.
5. `pnpm verify` green. Report → `D:\Arbio-Station\orchestration\reports\W-express-fix1.md`.
