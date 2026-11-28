# Brief W3b — Execution layer: tool registry, durable jobs/outbox, simulation adapters, intake

Worktree `D:\Arbio-Station\.wt\w3b-execution`, branch `rb/w3b-execution` (from `main` after wave 1 merged).
Owns: `apps/api/src/{tools,jobs,integrations,intake}/**` (incl. their `routes.ts` — the Express port has landed; implement
by replacing the 501 handlers, keep `op('<id>')` first), plus a new worker entry `apps/api/src/worker.ts`.

## Read
`reports/S1-core.md` §5 defects #1–5, #12–16, §9 tool registry + job runner rows; `reports/S6-arbio-stack.md` (Hostaway,
Nuki, Twilio/ElevenLabs, Stripe); `reports/W-express.md`, `W1-evidence.md`, `W3a-cases.md`, `W2-intelligence.md` (what
exists now); ADR 0003 (receipts), 0004 (durable jobs), 0006 (runtime modes); contracts `tools.ts` (TOOL_CATALOGUE,
defineTool, ToolReceipt, ExecutionProof), `runtime.ts`, `action-state.ts`. Blueprint A-007..A-011, A-017, A-018, I-001..I-011, SEC-010..SEC-012.

## Build
1. **Tool registry**: every TOOL_CATALOGUE entry registered via `defineTool` with input/result schema, scopes, side effect,
   idempotency key, timeout, retry class. `proposeAction` → policy (`policy.authorize` from W3a) → if auto/approved,
   enqueue an execution job. NEVER execute inline in a request.
2. **Durable jobs/outbox** (ADR 0004): Postgres `jobs` table (status, attempts, lease_until, idempotency_key unique,
   next_run_at, payload, last_error), worker loop with `FOR UPDATE SKIP LOCKED` + leases, bounded retries with backoff
   per retry class, `non_idempotent` tools never blindly retried after timeout → `execution_unknown` + reconcile via
   adapter. Follow-up scheduler: every non-terminal case has a next-event job (A-017); timers from `core/tick.ts` become jobs;
   detectors (lock battery, double booking, cleaning conflict…) become scheduled producers that feed intake → correlation
   (A-018). Run the worker in-process in dev (`pnpm dev`) and as `node dist/worker.js` in prod.
3. **Adapters** (`integrations/`): registry with per-capability adapter + mode `simulated|sandbox|live|degraded`, health,
   `invoke(tool, input, idempotencyKey) → ToolReceipt`, `reconcile(providerRef)`. Ship **simulators** for: PMS (Hostaway-shaped
   reservations/moves/extensions with conflict checks — reads from W1's SQL data), smart locks (Nuki-shaped; read status vs
   credential-changing actions use separate scopes; never emit codes into logs), messaging (Twilio/WhatsApp/email-shaped;
   produces delivery receipts → `GuestNotified` only after receipt), maintenance/cleaning work orders (create/read/cancel with
   provider ref; simulated vendor accept/decline/ETA arriving later as intake events), payments (Stripe-shaped refunds with hard
   caps, approval by default). Simulators are deterministic + clock-driven so the demo can advance time. `GET /v1/integrations`
   shows each adapter's mode/health with a UI label. No live→simulated fallback.
4. **Intake** `/v1/intake/*`: HMAC v1 per-client keys (X-Arbio-Key-Id; voice, devices, pms), idempotent per event id, persist
   then hand to correlation; vendor replies and device events enter here.
5. Tests: replayed job creates exactly one SMS/work order/refund (E-006, A-010); kill-worker-mid-job resumes (lease expiry);
   timeout on non-idempotent tool → unknown, not success (A-011); no confirmed action without receipt (E-009); policy-forbidden
   tool never enqueued; adapter status endpoint shows `simulated` for every adapter in dev.
Report → `reports/W3b-execution.md`.
