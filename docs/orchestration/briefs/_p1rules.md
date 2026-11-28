## P1 rules (apply to every wave-1/wave-2 workstream)
- Base: `main` (the canonical branch; `rebuild` is retired) after W0 + W-tooling merged. Contracts: `@arbio-station/contracts` (`packages/contracts/src`), spec
  `docs/api/openapi.yaml` (generated), ADRs `docs/adr/0001-0006`, ownership `docs/architecture/ownership.md` — READ THEM.
  Only edit folders your brief assigns you. Need something elsewhere → write it under "Requests" in your report.
- **The HTTP shell is being ported from Hono to Express 5 RIGHT NOW by W-express.** Do NOT edit any
  `apps/api/src/**/routes.ts`, `apps/api/src/app.ts`, `apps/api/src/v1/**` or `apps/api/test/helpers/**`.
  Build your module as framework-agnostic services: `apps/api/src/<module>/service.ts` (+ `index.ts` public interface,
  + internal files), every function taking `RequestContext` from contracts, returning contract types. Test at the service
  level (`apps/api/test/<module>/*.test.ts` or colocated), using `createTestDatabase` from `apps/api/src/db/client.ts`
  directly — not HTTP. Route wiring happens in a follow-up after the Express port lands.
- Contract changes: if you need one, make it minimal + additive in `packages/contracts`, regenerate
  (`pnpm --filter @arbio-station/contracts gen:openapi`), keep `pnpm --filter @arbio-station/contracts check` green, and
  list it in your report (W0b is also editing contracts: pagination envelope — keep your changes small to avoid conflicts).
- Tests: `pnpm verify` must pass before you finish (API tests already use 120 s hook timeout). Never weaken or skip
  existing tests; if legacy behaviour must change (it often will — the blueprint says so), update the test AND explain why.
- LLM/provider calls: never call a real paid API in tests. Provide an interface + deterministic fake.
- Security: no secrets in code/logs; access codes never enter searchable text, logs, events or LLM context (SEC-005).
- Commit small and often on your branch (the pre-commit hook runs verify; Node 22.7+ is fine). If your sandbox cannot
  write the git index, leave changes in the worktree and say so. Do NOT push.
- Report: `D:\Arbio-Station\orchestration\reports\<ID>.md` — what you built (files), public interface, tests + results,
  contract changes, requests for other owners, known gaps.

