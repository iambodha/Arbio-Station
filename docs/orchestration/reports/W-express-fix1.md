# W-express-fix1: review and Aikido gate fixes for the Express shell

STATUS: DONE. All 5 brief items are done and `pnpm verify` is green. Two commits on `rb/w-express`, not pushed.

| commit | subject |
|---|---|
| `4fb5aba` | fix(api): set security headers with helmet (Aikido AIK_express-without-helmet) |
| `2c0cbcb` | fix(api): bound SSE buffering per connection; page envelopes only via contracts |

Base: `e39c3c3`. Files: `apps/api/package.json`, `pnpm-lock.yaml`, `apps/api/src/app.ts`,
`apps/api/src/security/headers.ts`, `apps/api/src/http/{sse,page,index}.ts`,
`apps/api/test/{hardening,http-kit}.test.ts`. Nothing outside `apps/api` and the lockfile changed.

## 1. MAJOR: SSE backpressure (`apps/api/src/http/sse.ts`)

`openSse(res, { maxQueuedBytes?, maxQueuedFrames? })`:
- **Queue while blocked.** When `res.write()` returns false the writer becomes `backpressured` and
  registers `res.once('drain')`. Later frames go into a per-connection queue instead of Node's buffer.
- **Flush on drain.** On `drain` the whole queue goes out in one write. If that write also returns
  false, the writer waits for the next `drain`.
- **Cap.** The default cap is `DEFAULT_MAX_QUEUED_BYTES = 1 MiB` or
  `DEFAULT_MAX_QUEUED_FRAMES = 1,000`, whichever comes first. A frame that would exceed it calls
  `abort()`, which runs `res.destroy()`. The queue is dropped, `onClose` listeners run, and the
  client reconnects with Last-Event-ID.
- **Memory bound per connection:** Node's high-water mark plus one frame, plus the cap.
- **`send()` contract** (documented on `SseWriter.send`): true means the frame was written or
  queued, and frames always arrive in order. False is final: the stream is closed (client gone,
  response error, `close()`/`abort()`, or cap exceeded) and the frame is dropped.
- **New writer members:**
  - `backpressured`
  - `drained(): Promise<boolean>`: resolves true after the drain, false on disconnect or error
  - `abort()`
  - `close()` now writes the queued frames before `res.end()`
  - `res.on('error')` now aborts
- **Keep-alives:** `comment()` pings are skipped while backpressured, since data is already pending.

`streamFrames`:
- **Replay is paced.** It awaits `drained()` between frames while backpressured, so a large replay
  is delivered in full rather than tripping the cap.
- **Live frames cannot wait.** They go into the bounded queue, and overflow disconnects the client.
- **Pending is capped too.** Live frames that arrive during the replay are limited by
  `maxPendingFrames` (default 1,000). Going over aborts the stream.
- **Legacy `/stream`** (`stream/routes.ts`) uses the same writer, so it is bounded as well. It
  already unsubscribes when `send()` returns false.

## 2. minor: bounded dedupe

`createReplayHandoff(max)` in `sse.ts` replaces the unbounded `sent` Set.
- **What it keeps:** the ids of the last `max` replayed frames, with `max` equal to the pending cap.
  More than that can't overlap, because each overlapping frame also sits in pending.
- **How it clears:** a live or pending frame whose id is in the set is skipped and removed. The
  first frame that is *not* in the set is past the replay's high-water mark, so the whole set is
  cleared.
- **Once live, nothing is added.** Bookkeeping drops to 0.
- **Ordering assumption, now documented on `FrameSource.subscribe`:** live frames arrive in log
  order.

## 3. GATE: `AIK_express-without-helmet`

- **Dependency.** Added `helmet` 8.3.0, the latest 8.x, published 2026-07-12, pinned exactly.
  `helmet@8.3.0` was already in the lockfile for another workspace (`^8.3.0`), so the lockfile
  only gained the importer lines (+3).
- **Wiring.** `app.ts:197` is now `app.use(helmet(HELMET_OPTIONS), permissionsPolicy())`.
  `app.disable('x-powered-by')` is kept, and helmet's `xPoweredBy` is also on.
- **`HELMET_OPTIONS`** (`security/headers.ts`) names every helmet header explicitly, with COEP
  off, so a change in helmet's defaults can't slip in. helmet has no Permissions-Policy option,
  so that header comes from a one-line middleware. The old `securityHeaders()` is gone.
- **Baseline.** Before the change I captured every header on the old code for `/health` (200),
  `/v1/system/runtime` (401) and `/does-not-exist` (404) with a temporary test, since deleted.
- **Header equality.** All 13 security headers match the baseline byte for byte except one:
  **CSP**. helmet joins directives with `;` where the old code used `; `:
  - before: `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  - after: `default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'`

  That's the same policy, because CSP3 allows optional whitespace around `;`. helmet rejects `;`
  inside directive values, so a byte-identical string isn't possible without bypassing helmet.
  I judged this the right trade-off; flag it if exact bytes matter.
- **Lost guarantee.** The old middleware set its headers at `writeHead` time, which overrode
  anything a handler set. helmet sets them up front. A grep of `apps/*/src` and `packages/*/src`
  found no handler that sets any of these headers, so nothing changes today. A future handler
  *could* now override one.
- **New test** in `hardening.test.ts`: *"helmet sends exactly the pre-helmet security header set on
  /health, a /v1 401 and a 404"*. It compares the full security subset (including absence of
  COEP, X-Powered-By and CSP-Report-Only) to literal values. It also checks the CSP directives
  match the pre-helmet string and that `SECURITY_HEADERS` matches the literals. The existing
  header test is kept.
- **Aikido scan not re-run.** I don't run scans; the gate needs a re-scan by Q.

## 4. Pagination through contracts (`apps/api/src/http/page.ts`)

- **New signature:** `sendPage(res, schema, page, status?)`. `schema` must be a
  `PageSchema = ReturnType<typeof pageOf<z.ZodType>>`, meaning `pageOf(item)` or an operation's
  `XPageSchema`. The page is `safeParse`d with it and the parsed value is sent, so unknown fields
  are stripped.
- **No envelope names left.** `apps/api/src/http/` no longer mentions `data` or `nextCursor`. When
  contracts switches to `{data, meta}`, this file follows through `pageOf` with no edits.
- **Bad pages are 500s.** A page that doesn't match its schema throws a plain Error, not a
  ZodError (which would become a client 400). The error carries paths only, never values.
- **Callers:** there are none in `src` yet; the test is the only caller.

## 5. Tests and verification

New tests in `http-kit.test.ts` (api went from 167 to 181 tests):
- **Fake response whose `write()` returns false:**
  - frames queue and flush in order on `drain`
  - the writer stays backpressured when the flush fills the buffer again
  - frame cap (3) and byte cap (30 B) both destroy the connection, and later `send`s return false
  - a disconnect during `drained()` resolves false and drops the queue
  - a response `error` destroys the connection
  - `close()` writes the queued frames
- **Real sockets:**
  - **Slow client:** a `node:http` client calls `res.pause()` and never reads. With 64 KiB frames,
    the server destroyed the response and unsubscribed after **40 frames (~2.6 MB, socket buffers
    plus 1 MiB)**. That was seen in a debug run; the test asserts `< 4,000`. The client then
    resumes by Last-Event-ID and gets exactly the next frame.
  - **Large replay:** 3,000 × 1 KiB frames (~3.4 MB, more than the cap) all arrive in order.
  - **Overlap dedupe:** frames published during an async replay are sent once. A live
    notification that lags the replay is deduped once, then dedupe stops.
- **Handoff bookkeeping:** after 5,000 replayed ids the set holds 1,000. After 10,000 live frames
  it is 0 and never grew.

Verification (Node 22.23.2 via Corepack, which warns that contracts targets Node 24):
- `corepack pnpm verify` exited 0: verify:scripts, build, typecheck, biome and all tests.
  - tickets 265/265, api-client 5/5, contracts 47/47, web 125/125, voice 453/453, **api 181/181**
    (23 files, ~170–194 s)
- The pre-commit hook (`pnpm check`) passed on both commits.
- `git status` is clean.

## Open points for the manager
- **Aikido re-scan** of `4fb5aba..2c0cbcb` is needed to clear the gate.
- **CSP whitespace** (`;` vs `; `) is the one byte-level difference from the old headers. It's
  the same policy; flag it if exact bytes are required.
- **Header override:** handlers can now override security headers. No handler does today.
- **Not changed:** the pre-existing lockfile advisories (es-module-lexer, raw-body, yargs) and
  legacy `/stream` having no Last-Event-ID replay. Both are out of scope.
