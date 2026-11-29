# Brief W5-wire — Real API client for the human-built staff workspace

Worktree `D:\Arbio-Station\.wt\w5-wire`, branch `rb/w5-wire` (= main incl. the staff workspace from UI_for_workers + the
contracts chain merged). Owns: `apps/web/src/staff/**` additions (new `api/` client files) — keep the human's UI components and
mock client intact; additive contract fields in `packages/contracts` only if the S7 map says (b) "contract should add".

## Read
`D:\Arbio-Station\orchestration\reports\S7-ui-workers.md` §4 (wiring map: every client method → operationId, field mappings,
(a)/(b)/(c) classification) and §5 (implementation plan) — follow it. Contracts: `packages/contracts/src/{api/operations,
api/bodies,api/streams,projections/staff,pagination,problem-details}.ts`; `docs/api/openapi.yaml`. Human's
`apps/web/src/staff/{client,types}.ts`, `mock/*`, and his spec `docs/superpowers/specs/2026-11-28-staff-workspace-design.md`.

## Build
1. `apps/web/src/staff/api/` — `createApiClient(): StaffWorkspaceClient` implementing every method against `/v1` using the contract
   operation table (method/path from `OPERATIONS`), cookie credentials, `Idempotency-Key` on mutations, `If-Match` where the
   contract requires, `{data, meta}` cursor paging, problem+json → his `Problem`, SSE subscribe (case firehose / case events) with
   `Last-Event-ID` reconnect + `LiveState` (live/reconnecting/stale), copilot as streamed AgentStreamEvent → his CopilotStreamEvent.
   Pure mapping functions in `api/map.ts` (contract projection ↔ his view types), unit-tested.
2. `getClient()`: real client when `VITE_STAFF_MOCK !== '1'`, mock otherwise (remove the "not wired yet" throw). Show an explicit
   "endpoint not implemented yet" state when the API returns 501 (endpoints are being implemented in parallel).
3. Contract additions classified (b) in S7: make them additive + regenerate the spec + keep contracts check green; list them.
4. UI changes classified (c): minimal edits to his components only where required; list each.
5. Tests with mocked fetch/EventSource: every method's request shape (method, path, headers, body) and response mapping; 501 →
   not-implemented state; reconnect resumes with Last-Event-ID. `pnpm --filter @arbio-station/web typecheck test build` +
   `pnpm --filter @arbio-station/contracts check` green.
Report → `reports/W5-wire.md` (edit-only if your sandbox can't commit; list commit groups).
