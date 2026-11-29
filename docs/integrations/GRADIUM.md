# Gradium integration: realtime voice in Arbio Station

> Track: **Best use of voice with Gradium**. *Integrate Gradium's realtime voice API: make a voice agent, or build an
> app that listens and talks back.*

Station is an app that **listens and talks back** to hotel and apartment guests, and to the staff who help them.
Gradium is in the live core path in two places where reliability and language matter most:

1. **Streaming speech-to-text (ASR)** for the guest-facing voice agent. It is the transcript of record and a
   dead-air safety net next to Gemini Live.
2. **Native speech-to-speech translation (S2S)** for human handover calls. A staff member and a guest who speak
   different languages talk naturally, interpreted in both directions in real time.

All Gradium code is in `apps/voice/packages/providers/src/` (`transcription.ts`, `translation.ts`, `audio.ts`,
`health.ts`) and is wired in `apps/voice/packages/core/src/runtime.ts`.

---

## 1. Streaming STT: `wss://api.gradium.ai/api/speech/asr`

**Where:** `transcription.ts` (`connectGradiumStt…`, health id `gradium-stt`).

**What it does:**

- Opens one streaming ASR WebSocket per speaking role (guest, human).
- Resamples microphone PCM16 to **24 kHz mono** and sends it in **80 ms frames (3,840 bytes)**, matching Gradium's
  expected cadence (`GRADIUM_INPUT_SAMPLE_RATE = 24_000`, `GRADIUM_80MS_FRAME_BYTES_24K`).
- Language handling: passes a hint for `en / de / fr / es / pt` and otherwise uses Gradium's documented
  `language: 'any'` auto-detection. The detected language is read back from each message.
- Uses Gradium's word-level alignment (`end_text` spans) to build accurate, timestamped transcript items with
  start/end offsets, measured against the samples actually written to the socket.
- Model: `model_name: 'default'`.

**Why it matters for the product:**

- **Transcript of record.** The final guest utterance that goes to the central Conversations API
  (`POST /v1/conversations/:id/turns`) carries ASR provenance (`provider: 'gradium-stt'`). The case timeline, the staff
  workspace and the audit trail show what the guest actually said.
- **Dead-air rescue.** Gemini Live handles the conversation, but voice-activity detection sometimes misses a guest
  who finished speaking. If Gradium commits a substantive utterance and Gemini hasn't responded within **2.2 s**, the
  runtime feeds Gradium's transcript to Gemini so the guest never sits in silence or has to repeat themselves
  (`runtime.ts`, "If live Gradium STT commits a substantive guest utterance while Gemini Live's audio VAD failed…").
- **Live listening for staff.** In `direct` and `translated` modes, both sides are transcribed live for the
  handover console and the Gemini supervisor that coaches the staff member (see [Gemini](GEMINI.md)).

## 2. Speech-to-speech interpretation: `wss://api.gradium.ai/api/speech/s2s`

**Where:** `translation.ts` (health id `gradium-s2s`).

**What it does:**

- In `translated` mode, opens **two independent, concurrent native S2S streams**: `guest → human` and
  `human → guest`. Each is a continuous duplex `s2s-translate` stream (`model_name: 's2s-translate'`,
  `tts_model_name: 'default'`).
- Output is PCM at 24 kHz (`GRADIUM_OUTPUT_PCM_FORMAT = 'pcm_24000'`), played directly to the other participant.
- Target voices per language come from Gradium's public catalog and can be overridden by configuration:
  - English: *Everly* (`vjFyp2BcCyTlUmYb`)
  - German: *Carlotta* (`KTGOT2zKx4qk7BbF`)
  - French: *Clémence* (`m8gFF1h4OyN25fRO`)
  - Italian: no verified catalog voice yet. Interpreting *into* Italian needs an explicitly configured voice; without
    one, the stream honestly reports "unsupported" instead of faking it.
- Human interpretation uses Gradium only. It is independent of Google keys and the supervisor model.
- **No feedback loops:** generated (translated) audio is never fed back into STT, and translated items never pose as
  `kind: 'original'`.

**Why it matters for the product:** Arbio's guest-communication team is German/Austrian, and guests are
international. With Gradium S2S, a German-speaking teammate can resolve an Italian or French guest's problem *by
voice*, in real time, without a third-party interpreter. This is the strongest example of layer two: helping the
person who takes over.

## Engineering quality

| Concern | How it is handled |
|---|---|
| Missing key | `STT_UNCONFIGURED` / health `unconfigured`. The session continues with an honest notice; nothing pretends to transcribe. |
| Endpoint config | `GRADIUM_API_URL` is optional; `resolveGradiumEndpoints()` derives the `asr` and `s2s` WebSocket URLs and validates them. |
| Connection health | Every stream reports `connecting → active → ready / degraded / failed` to the operator diagnostics panel (`health.ts`). |
| Timeouts and errors | Connect timeouts, malformed JSON and stream errors are caught. Messages are sanitized, so keys never appear in logs or the UI (`sanitize.ts`). |
| Barge-in and mode switches | Each mode change bumps a *mode epoch*. Audio and transcripts from a previous mode are discarded, never misattributed. |
| Coverage gaps | If a stream drops, the gap is recorded on the session (`CoverageGap`) and shown, rather than silently missing speech. |
| Tests | `providers/src/__tests__/gradium-transport.test.ts` (wire protocol and framing), `providers.test.ts`, `voice-context.test.ts`, `voice-resumption.test.ts`, and runtime tests covering the dead-air rescue |

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `GRADIUM_API_KEY` | yes, for STT and S2S | Gradium API key (server side only, never sent to the browser) |
| `GRADIUM_API_URL` | no | Override the API base; the ASR and S2S WebSocket URLs are derived from it |

At startup the voice server logs capabilities, for example
`configured (not live-validated): voice=true transcription=true translation=true supervisor=true vonage=false`.

## Try it

1. Set `GRADIUM_API_KEY` (and `GOOGLE_API_KEY` for the AI voice) in `apps/voice/.env.local`, then run
   `corepack pnpm dev`.
2. **STT + dead-air rescue:** open the guest Station page and speak a full sentence. The transcript appears with
   `gradium-stt` provenance, and the case timeline in `/staff` shows the same words.
3. **Interpretation:** create a session with guest language `it` or `fr` and human language `de`, switch the mode to
   `translated`, and talk. Each side hears the other in their own language.
