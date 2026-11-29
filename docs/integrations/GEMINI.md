# Gemini integration

Gemini is the reasoning and realtime voice layer of Arbio Station. The central API owns case interpretation, planning, policy-governed execution and guest replies; the voice service presents that approved outcome to the guest.

## Models and configuration

| Component | Current default | Override / source |
|---|---|---|
| Central reasoning and fast tasks | `gemini-3.8-flash` | `GEMINI_MODEL`, `GEMINI_FAST_MODEL`; [LLM gateway](../../apps/api/src/llm) |
| Native realtime voice | `gemini-3.8-live`, voice `Puck` | `GEMINI_LIVE_MODEL`; [voice provider](../../apps/voice/packages/providers/src/voice.ts) |
| Local voice supervisor | `gemini-3.5-flash` | `GEMINI_SUPERVISOR_MODEL`; [supervisor](../../apps/voice/packages/providers/src/supervisor.ts) |
| Optional Gradium cascaded voice LLM | `gemini-2.5-flash` | `GRADIUM_LLM_MODEL`; [cascaded provider](../../apps/voice/packages/providers/src/gradium-voice.ts) |

The central API accepts `GEMINI_API_KEY` or `GOOGLE_API_KEY`. The voice service reads `GOOGLE_API_KEY`; configure it in `apps/voice/.env.local`. Keep keys out of frontend `VITE_*` variables, screenshots and committed files. Model availability depends on the configured account.

## One central authority

```text
guest audio → Gradium final transcript → central conversation turn
  → interpretation → evidence/context → Gemini plan
  → policy gates → action execution/result → central guest answer
  → voice announcement → guest audio + caption
```

Gemini Live handles native realtime audio in the default engine. Dedicated Gradium transcription supplies the final guest transcript. In centrally connected sessions, `centralAuthority` gates local autonomous replies until the central API announces an answer. Typed central turns do not also trigger a separate native reply. The same boundary applies to the optional cascaded Gradium engine.

The local supervisor and missed-VAD rescue are available in standalone voice scenarios, but central sessions suppress them. This matters for the pitch: one guest request should produce one centrally approved response, rather than competing audio from two response paths.

See [voice setup and flags](../../apps/voice/README.md), [core](../../apps/voice/packages/core/src) and [server](../../apps/voice/apps/server/src/index.ts).

## Structured planning and limits

The API uses a shared gateway with task-level budgets, attempt records and strict output validation. Current task configuration includes:

| Task | Timeout | Retries | Maximum output tokens |
|---|---:|---:|---:|
| Plan | 30 seconds | 1 | 4096 |
| Interpret guest turn | 12 seconds | 1 | 2048 |
| Guest answer | 12 seconds | 1 | 2048 |
| Copilot answer | 30 seconds | 1 | 3072 |

Gemini 3.x requests use `LOW` thinking; live testing rejected `MINIMAL` for the configured Flash model. The structured-output schema adapter preserves open dictionaries for action arguments. Decoder-unsupported length/item constraints are carried as description hints, with strict Zod validation after generation. A valid model response is still subject to deterministic policy checks before actions execute.

## Verification and demonstration

From the repository root:

```powershell
pnpm --filter @arbio-station/api test
pnpm --filter @arbio-station/voice test
pnpm --filter @arbio-station/voice typecheck
pnpm --filter @arbio-station/voice test:browser
```

Injected provider tests establish contracts and error handling. Browser checks establish UI/audio behavior under the harness configuration. Live provider calls require configured credentials and explicit opt-in where the smoke script requires `ALLOW_LIVE_SMOKE_TESTS=true`. A successful local test suite alone does not establish a live provider call.

The implementation session exercised live central reasoning and a microphone-to-central-reply workflow, including a repair report and its resolved case state. Operational actions used simulated adapters. Record a fresh run and the active model IDs for submission evidence.

The supplied Gemini side-challenge wording names other model families. This document reports the code's defaults; it does not assert partner-prize model eligibility. See [challenge criteria](../CHALLENGE.md).
