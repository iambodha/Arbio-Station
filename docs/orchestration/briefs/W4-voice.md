# Brief W4 — Voice as pure interface + the conversations API module

Worktree `D:\Arbio-Station\.wt\w4-voice`, branch `rb/w4-voice` (from `main` after wave 1 merged).
Owns: `apps/voice/**` and `apps/api/src/conversations/**` (incl. its `routes.ts`).

## Read
`reports/S2-voice.md` (ALL — the keep/move table and the proposed contract are your spec); contracts
`entities/conversation.ts`, `api/streams.ts` (ConversationStreamEvent), `api/operations.ts` (conversations ops);
`reports/W2-intelligence.md` (interpretTurn, planner, runs), `W3a-cases.md` (correlation/case service), `W1-evidence.md`
(conversation tables), `W-express.md` (route kit). Blueprint V-001..V-013, D-003, E-006, E-008.

## Build
1. **Server module** `conversations/`: open conversation (central identity binding: derive reservation/unit from the verified
   guest token — never trust caller ids, V-008), `POST /v1/conversations/{id}/turns` (idempotency `<turnId>:<revision>`,
   persist original final turn + translation separately, atomic with idempotency record, 202 ACK with agentRunId and known
   case/problem ids; then enqueue the planner run job), events SSE with cursor replay (`turn.accepted`, `response.*`,
   `case.linked`, `action.*`, `approval.required`, `handoff.required`, `run.*`), status snapshot, identity challenge,
   attachments, delivery events, handoff, end. Guest-safe filtering server-side.
2. **Voice app**: keep Gemini Live / Gradium / translation transport, runtime lifecycle, barge-in, dead-air rescue, cards.
   **Delete local authority**: local TicketService ingest, regex intent/triage as truth, auto-triage submit, local KB loop,
   local correlation, proactive routes, MCP live handlers' local ingest (V-001, V-009). Voice sends every final turn to
   `/v1/conversations/:id/turns` via a typed client built from contracts `OPERATIONS`; says "received" only after 202 ACK;
   on timeout/5xx retries with the SAME turn id and speaks an explicit pending/degraded line (V-002); subscribes to the
   conversation SSE stream and speaks/shows confirmed updates (V-011). Live tools become thin central RPCs or are removed.
   Session scope bound to the verified token (fix S2's V-008 finding; salvage WIP token-verify-before-session idea).
3. Tests: central outage → no "submitted" claim (E-008); reconnect/replay creates one turn (E-006); token for stay A cannot
   read stay B context; multi-intent turn reaches central intact; voice package has no remaining imports of
   `v2t-tickets` service/store for authority (grep test). Keep transport tests green.
Report → `reports/W4-voice.md`.
