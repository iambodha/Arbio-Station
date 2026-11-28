# ADR 0002: Problem, case and incident are different things

- Status: accepted (W0)
- Date: 2026-11-28
- Blueprint: A-012, A-014, A-015, A-016, A-017, A-021
- Contracts: `packages/contracts/src/{case-state.ts,entities/case.ts}`

## Context

Today one case equals "one problem" by convention. Dedupe joins by reservation + coarse category,
"any open case of the reservation" or "the most recent case" (S1 defects #6-#10). Reproduced: a
dishwasher and an oven became one case; "wifi is back" confirmed the fix on a gas-smell case.

## Decision

- **Problem** (`prb_`): one real-world fault/need instance, identified by a fingerprint
  `object + location + symptom + time window` (category is classification, never identity). New facts
  update the same problem; a different object/symptom is a new problem.
- **Case** (`cas_`): the unit of work and accountability. Owns one primary problem and possibly more
  (only via an explained link). Has an owner team/assignee (the agent contributes, never owns), an
  `agentMode` (`autonomous | assist | paused`) and the state machine below.
- **Incident** (`inc_`): a shared cause (building system, device, provider outage) that links several
  cases. Linking and unlinking always records a `LinkExplanation` (reason code, summary, evidence, who).
- A problem always belongs to exactly one case; splitting moves it to a new/other case (`problem.moved`).
- State-changing guest input (fixed / still broken / confirm move) must name its case (`GuestSignal`
  or the guest case path). Otherwise the planner asks (`clarification.required`). No "latest case" fallback.

State machine (`CASE_TRANSITIONS` is the authority, `canTransition()` the check):

```
new → investigating → executing → waiting → needs_human → verifying → resolved | failed | cancelled
```

- `resolved` only from `verifying`, and only with a `Resolution` (problem-type verifier, or explicit
  `human_override`). "Message sent" or "job created" never resolves.
- Entering a state requires its data (`CASE_STATE_REQUIREMENTS`): `needs_human` → `Escalation` with an
  `EscalationReason`; `waiting` → `waitingOn`; every non-terminal state → `nextEvent` with a deadline.
- Every non-terminal state may be cancelled (with a reason); `resolved`/`failed` reopen to `investigating`;
  `cancelled` is final. Legacy `merged` maps to `cancelled(duplicate)`.
- Migration from `packages/tickets` statuses: `LEGACY_STATUS_MAPPING` (e.g. `fix_reported` and
  `resolved_pending_guest_notice` → `verifying`; `closed` → `resolved` with a human_override resolution).

## Consequences

- W3 adds `problem_id` to the case core and removes the category joins (`station.ts:883`,
  `case-service.ts:597`, `intents.ts:80-97`); a bot can no longer confirm a fix.
- Evals E-007 ("lock + heating never merge") become contract-level acceptance tests.
