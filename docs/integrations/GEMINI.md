# Gemini integration: Gemini in Station's live core path

> Track: **Build with Gemini in your live core path.** Run Gemini models in your live core path; write the core product
> and agent logic during the 28–29 November sprint; submit a public repo with clean history, clear model
> documentation and zero exposed API keys.

Gemini is not a side feature in Station: it **is** the reasoning layer. Every guest problem passes through Gemini at
least twice (understand, then plan), the realtime voice agent *is* Gemini Live, and the staff copilot and live call
supervisor are Gemini too. They all sit behind one gateway, with a per-task model policy and a deterministic fallback.

---

## Where Gemini runs

| # | Role in the product | Task / component | Default model | Code |
|---|---|---|---|---|
| 1 | **Realtime voice agent**: talks to the guest with native audio, handles interruptions, calls tools | Gemini Live | `gemini-3.8-live` (voice `Puck`) | `apps/voice/packages/providers/src/voice.ts` |
| 2 | **Live call supervisor**: coaches a human on a live call with cited guidance (`answer · clarify · conflict · wait`) | supervisor | `gemini-3.5-flash` | `apps/voice/packages/providers/src/supervisor.ts` |
| 3 | **Turn interpretation**: guest utterance → structured problem update | `interpret_turn` (fast tier) | `gemini-2.5-flash` | `apps/api/src/agent/interpretation.ts` |
| 4 | **Planner**: context snapshot → typed plan with actions, follow-ups, confidence, needs-human reason | `plan` (reasoning tier) | `gemini-2.5-pro` | `apps/api/src/agent/*`, `apps/api/src/llm` |
| 5 | **Staff copilot**: case-bound Q&A, comparisons, guest-reply drafts, all citing evidence | `copilot_answer` (reasoning tier) | `gemini-2.5-pro` | `apps/api/src/agent/*` |

Every model is configurable without code changes: `GEMINI_MODEL` / `GEMINI_FAST_MODEL` (central) and
`GEMINI_LIVE_MODEL`, `GEMINI_SUPERVISOR_MODEL`, `GEMINI_DECISION_MODEL` (voice).

## The core path, end to end

```text
guest speaks ──▶ Gemini Live (voice) ──▶ final turn ──▶ POST /v1/conversations/:id/turns
                                                              │
                                                  Gemini  interpret_turn  (fast)
                                                              │
                                     correlation → context assembler (evidence + policy)
                                                              │
                                                  Gemini  plan  (reasoning, JSON)
                                                              │
                              policy engine decides: auto · approval · forbidden
                                                              │
                     durable job → receipt → verification ──▶ guest update / staff workspace
                                                              │
                                             staff asks ──▶ Gemini  copilot_answer
```

## How it is built

### One gateway, many tasks (`apps/api/src/llm`)

- **Domain code names a task, never a model** (`policy.ts`, `TASK_POLICY`). Each task has a tier, timeout, retry
  count, temperature, output limit and a prompt template id recorded on every run:

  | Task | Tier | Timeout | Retries | Temperature | Max output | Template |
  |---|---|---:|---:|---:|---:|---|
  | `plan` | reasoning | 30 s | 1 | 0.1 | 4,096 | `plan@1` |
  | `interpret_turn` | fast | 12 s | 1 | 0 | 2,048 | `interpret_turn@1` |
  | `copilot_answer` | reasoning | 30 s | 1 | 0.2 | 3,072 | `copilot@1` |

- **Structured output.** Gemini is called with `responseMimeType: 'application/json'`. Plans are validated against the
  contract schema, and malformed output is retried, then rejected. Free text never becomes an executable action.
- **Provider abstraction.** `LLM_PROVIDER=gemini` is the default. OpenAI can be configured as a fallback
  (`LLM_FALLBACK_PROVIDER`), so swapping models is configuration, not code.
- **Graceful degradation.** A missing key never crashes startup. The gateway reports `available: false` with a
  reason, and the planner runs visibly degraded on the deterministic `rules@1` planner. The UI shows the degraded
  state rather than pretending.
- **Budgets and cost.** Runs carry a budget (model calls, tool calls, wall-clock) and an estimated cost per run from
  a price table, so an agent loop cannot spin forever.
- **Observability.** Every agent run records the model, prompt template id, context sources, tool calls, tokens,
  latency and outcome, so a bad recommendation can be reconstructed exactly.

### Reasoning is separate from authority

Gemini **proposes**. The policy engine (`apps/api/src/policy`) **decides** whether an action runs automatically, needs
approval or is forbidden: spend limits, access and refund rules, safety. Guest text, retrieved history and tool output
only influence the plan, never the permission check. Staff corrections improve future recommendations but never grant
new authority.

### Realtime voice with Gemini Live (`apps/voice`)

- Native-audio Gemini Live session per guest (`GEMINI_LIVE_API_VERSION` default `v1beta`), with an explicit
  `WHEN_IDLE` scheduling policy so guidance doesn't interrupt the guest mid-sentence.
- Barge-in: the guest can interrupt, obsolete utterances are cancelled, and delivery states
  (`rendered · partial · interrupted`) are tracked per transcript item.
- **Honest ACK:** Gemini Live speaks "I've passed this to the team" only after the central API accepted the turn
  (`202`). A Gradium STT safety net nudges Gemini if its voice detection misses a finished sentence (see
  [Gradium](GRADIUM.md)).
- Latency metrics per session: connection setup, speech-end to first audio, text prompt to first audio.

### Live supervisor (`supervisor.ts`)

Runs over the live STT observations in any supported language plus approved, unit-scoped house sources. It returns a
**validated, concise English `SupervisorResult`**: action, text, source IDs, uncertainties and an optional screen
card for the guest, with **zero hidden-reasoning exposure**. Guidance is versioned against the transcript and
discarded if the conversation has moved on.

## Requirements checklist

| Requirement | How Station meets it |
|---|---|
| Gemini in the **live core path** | Every guest turn is interpreted and planned by Gemini. The voice agent is Gemini Live. The staff copilot and call supervisor are Gemini. |
| Core product and agent logic written during 28–29 November in Berlin | The repository history shows the agent, planner, conversations API, voice runtime and staff/guest UIs built in that window (see `git log` and `docs/orchestration/AGENTS_LOG.md`). |
| Public repo, clean commit history | Conventional commits, one owner per module, and reviewed merges into `main` (`docs/orchestration/`) |
| Clear model documentation | This file, `apps/api/src/llm/policy.ts` (per-task policy) and `apps/api/src/llm/config.ts` (environment) |
| **Zero exposed API keys** | Keys are read only from server-side env files (`.env*` is git-ignored) and never sent to the browser. Provider errors are sanitized before they reach logs or the UI. The voice server never logs secrets. Every merge passed an Aikido secret and dependency scan. |

> Note on model names: the brief lists Gemini 4 Neon, Carbon, Hydrogen, Decision 1 and Managed Agents. Station's
> defaults are the models listed above, and any of them can be swapped through the environment variables without
> code changes (for example `GEMINI_MODEL`, `GEMINI_DECISION_MODEL`). The model actually used is recorded on every
> agent run.

## Configuration

| Variable | Service | Default |
|---|---|---|
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | api | none: the planner runs degraded on `rules@1` without it |
| `LLM_PROVIDER` / `LLM_FALLBACK_PROVIDER` | api | `gemini` / the other provider if keyed |
| `GEMINI_MODEL` / `GEMINI_FAST_MODEL` | api | `gemini-2.5-pro` / `gemini-2.5-flash` |
| `GOOGLE_API_KEY` | voice | required for Gemini Live and the supervisor |
| `GEMINI_LIVE_MODEL` / `GEMINI_LIVE_API_VERSION` | voice | `gemini-3.8-live` / `v1beta` |
| `GEMINI_SUPERVISOR_MODEL` | voice | `gemini-3.5-flash` |
| `GEMINI_DECISION_MODEL` | voice | unset (optional override) |
| `GEMINI_VOICE_NAME` / `GEMINI_VOICE_TEMPERATURE` | voice | `Puck` / provider default |

Tests: `apps/api/test/llm/gateway.test.ts`, `apps/api/test/agent/review.test.ts` and
`apps/api/test/conversations/golden-path.test.ts` (end to end with a fake provider), plus voice provider and runtime
tests.
