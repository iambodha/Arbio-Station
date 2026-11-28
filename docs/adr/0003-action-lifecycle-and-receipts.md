# ADR 0003: Action lifecycle, receipts and the event catalogue

- Status: accepted (W0)
- Date: 2026-11-28
- Blueprint: A-006, A-007, A-008, A-010, A-011, A-019, P-003, E-009
- Contracts: `packages/contracts/src/{action-state.ts,tools.ts,events.ts,api/streams.ts}`

## Context

`ActionExecuted {actionId, result}` is a bare internal assertion: `safe_auto` actions are "executed"
by `system` the moment they are proposed, with no adapter and no receipt; executed moves then become
occupancy facts (S1 defects #1-#5).

## Decision

1. Every executable action is a registered **tool** (`ToolDef`): input/result schema, required scopes,
   `sideEffect: none | idempotent | non_idempotent`, `timeoutMs`, `retryClass`, `automationTier:
   safe_auto | auto_notify | approval | human_only | forbidden`, and a deterministic
   `idempotencyKeyOf` for side effects. `defineTool()` rejects contract violations (e.g. a
   non-idempotent tool with blind retries). Initial classification: `TOOL_CATALOGUE`.
2. Lifecycle (`ACTION_TRANSITIONS`), one event per step:
   `action.proposed → policy.evaluated → [approval.required → approval.decided] → action.authorized →
   action.execution_started → action.execution_confirmed | action.execution_failed | action.execution_unknown`.
3. `execution_confirmed` carries an `ExecutionProof`: an adapter `ToolReceipt` (`adapterId`,
   `adapterMode: simulated | sandbox | live`, `providerRef`, `receivedAt`, status, result) or a typed
   `HumanAssertion` (who, what kind, statement, evidence). There is no `action.executed` event.
4. Timeout / connection loss after the request left is `execution_unknown`, never success. The job
   reconciles with the provider (`reconcile_then_retry`) before any retry.
5. Policy may tighten a tool's tier per case, never loosen it; learned behaviour never expands authority (A-023).
6. Approvals are cards (`ApprovalCard`: action preview, impact, evidence, policy reason, alternatives,
   cost, expiry); decisions are `approve | modify | reject | take_over`, all audited.
7. One vocabulary on every stream. The guest-safe conversation stream uses the same type names as the
   domain events, with guest-safe data (`GuestActionNotice`). S2's proposed names map as:
   `action.requested` → `action.proposed`, `action.pending` → `action.authorized` / `action.execution_started`,
   `action.confirmed` → `action.execution_confirmed`, `action.failed` → `action.execution_failed`,
   `action.unknown` → `action.execution_unknown`.

## Consequences

- `#autoExecute` and `#executedOccupancyChanges` go away; authorized actions enqueue durable jobs (ADR 0004).
- `GuestNotified` only after a channel receipt (`guest.notified` carries the receipt).
- E-009 ("no confirmed action without receipt") is enforced by the schema: a confirmed event without
  a proof does not parse.

## Amended (2026-11-28, W0-fix1)

A provider refusal is not proof. `ExecutionProof.receipt` and `guest.notified.receipt` are a
`SuccessfulToolReceipt` (`status: accepted | completed`); `action.execution_failed.receipt` is a
`RejectedToolReceipt` (`status: rejected`) or null. A rejected receipt on a confirmation does not
parse. Whether `accepted` already means the effect happened (work order created) or only that the
request was taken (technician booked, visit pending) stays the tool's semantics: tools whose effect is
physical confirm on `completed` or on a later verification, not on request acceptance.
