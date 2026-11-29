# Gradium Integration — Real-Time Voice Stack (ASR + Streaming TTS + Native S2S)

> **Track: "Best use of voice with Gradium"**
> *Integrate Gradium's realtime voice API: make a voice agent, or build an app that listens and talks back.*

Arbio Station integrates **all three Gradium real-time WebSocket voice APIs** (`wss://api.gradium.ai/api/speech/{asr,tts,s2s}` — or EU/US regional endpoints via `GRADIUM_API_URL`) across the full hospitality voice lifecycle:

| Gradium API | Endpoint | Role in Arbio Station | Implementation | Status |
|---|---|---|---|---|
| **Gradium Streaming ASR** | `wss://.../api/speech/asr` | Live transcript of record (24 kHz 80 ms PCM16 frames), dead-air safety net for Gemini Live, and Stage 1 of the Gradium Voice Concierge pipeline | [`apps/voice/packages/providers/src/transcription.ts`](../../apps/voice/packages/providers/src/transcription.ts) | **Live & Verified** |
| **Gradium Native S2S Translation** | `wss://.../api/speech/s2s` | Dual concurrent duplex streams (`guest ↔ human`) for real-time multilingual human handover interpretation (`s2s-translate`) | [`apps/voice/packages/providers/src/translation.ts`](../../apps/voice/packages/providers/src/translation.ts) | **Live & Verified** |
| **Gradium Streaming TTS + Cascaded Voice Pipeline** | `wss://.../api/speech/tts` + `/asr` + Gemini Flash | **Feature-flagged full Gradium Voice Concierge (`VOICE_PIPELINE_MODE=gradium` / `GRADIUM_VOICE_PIPELINE_ENABLED=true`)**: **Gradium ASR → Gemini Flash Streaming LLM (with real tool calling) → Incremental `SentenceChunker` → Gradium Streaming TTS (`pcm_24000`)**, optionally bridged directly into **Vonage Video Audio Rooms** at 24 kHz with zero resampling | [`tts.ts`](../../apps/voice/packages/providers/src/tts.ts), [`gradium-voice.ts`](../../apps/voice/packages/providers/src/gradium-voice.ts), [`vonage-audio-bridge.ts`](../../apps/voice/apps/server/src/vonage-audio-bridge.ts) | **Implemented, Flagged & Tested** |

---

## 1. Feature-Flag Switch (`VOICE_PIPELINE_MODE` / `GRADIUM_VOICE_PIPELINE_ENABLED`)

Arbio Station keeps **Gemini Live** as the zero-regression default on `main` while exposing a clean, single-switch production architecture to run the **entire AI voice concierge on Gradium**:

| Flag Setting | Active AI Voice Engine | Behavior |
|---|---|---|
| **Default (`VOICE_PIPELINE_MODE=gemini_live` or unset; `GRADIUM_VOICE_PIPELINE_ENABLED=false`)** | **Gemini Live** (`voice.ts`) + **Gradium Streaming ASR** safety net + **Gradium S2S** human handover | Existing `main` behavior stays 100% untouched. Zero extra sockets or timers created. |
| **Gradium Full Voice Pipeline (`VOICE_PIPELINE_MODE=gradium` or `GRADIUM_VOICE_PIPELINE_ENABLED=true`)** | **Gradium Cascaded Voice Pipeline** (`gradium-voice.ts`) | Routes `connectVoice()` cleanly into **Gradium Streaming ASR → Gemini Flash Streaming LLM → Incremental `SentenceChunker` → Gradium Streaming TTS (`pcm_24000`)**, implementing the full `VoiceConnection` contract (`sendAudio`, `sendText`, `guide`, `announce`, `provideContext`, `provideToolResult`, `restoreContext`, `interrupt`, `close`). |
| **With Vonage Bidirectional Audio Room (`VONAGE_AUDIO_CONNECTOR_ENABLED=true` + `VONAGE_AUDIO_CONNECTOR_WS_URL`)** | **Vonage Video Audio Connector ↔ Gradium 24 kHz Loop** | Streams raw binary PCM16 @ **24,000 Hz** bidirectionally between a Vonage Video Audio Room and the Gradium pipeline via `VonageAudioBridge` (`/api/vonage/audio/:sessionId`) — **zero sample-rate conversion** end-to-end! |

Conflicting flag combinations (e.g. `VOICE_PIPELINE_MODE=gemini_live` with `GRADIUM_VOICE_PIPELINE_ENABLED=true`) fail fast at startup (`ConfigError`).

---

## 2. Full Cascaded Gradium Voice Concierge Architecture (`gradium-voice.ts` + `tts.ts`)

```text
Guest Mic / Vonage Audio Room (24 kHz raw binary PCM16; 20 ms frames coalesced -> 80 ms / 3,840 B)
   │
   ▼
Stage 1: Gradium Streaming ASR  (wss://api.gradium.ai/api/speech/asr)
   │  • 24 kHz PCM16 @ 80 ms cadence, word alignment (`end_text`), VAD silence flush
   │  • Live language detection (`en | de | fr | it`) + dual-signal barge-in (RMS energy + ASR text)
   ▼
Stage 2: Gemini Flash Streaming LLM  (@google/genai `generateContentStream`, e.g. `gemini-2.5-flash`)
   │  • Exact `VOICE_SYSTEM_PROMPT` + bounded 20-turn memory + `restoreContext()` + `guide()` + `announce()`
   │  • Real Zod-validated tool-calling loop (`get_house_context`, `get_unit_context`, `get_stay_status`,
   │    `search_public_web`, `inspect_public_page`, `pin_guest_card`; max 3 rounds, 6s timeout)
   │  • Strips all hidden `part.thought === true` blocks so reasoning never leaks into captions or TTS
   ▼
Stage 3: `SentenceChunker` -> Gradium Streaming TTS  (wss://api.gradium.ai/api/speech/tts)
   │  • Pipelined in PARALLEL while Gemini Flash is still generating tokens (first clause opens TTS!)
   │  • Strips markdown/URLs, protects decimals (`21.5`), times (`15:30`), abbreviations (`Dr.`, `z.B.`)
   │  • Dynamic multilingual voice switching: Everly (`en`) · Carlotta (`de`) · Clémence (`fr`) · Romance (`it`)
   │  • Emits native `pcm_24000` (24 kHz PCM16) directly to Browser Playback & Vonage Audio Room (20 ms binary)
   ▼
Barge-In / Interruption Synchronization
   • Guest speech aborts Gemini Flash (`AbortController`), cancels Gradium TTS (`tts.cancel()`),
     marks partial caption `delivery: 'interrupted'`, emits `onInterrupted`, clears Browser WebAudio,
     and sends `{"event":"websocket:clear"}` to the Vonage Audio Room!
```

### Why This Pipeline Is Engineered for Low Latency & Production Reliability

1. **True Pipelined Streaming (Sub-Turn TTFA):** Rather than waiting for Gemini Flash to finish generating a full paragraph, [`SentenceChunker`](../../apps/voice/packages/providers/src/tts.ts) flushes the opening speakable clause (at punctuation or soft clause break after `>= 28` chars) directly into a live Gradium TTS WebSocket while Gemini Flash continues streaming remaining tokens. Unit tests in [`gradium-voice-pipeline.test.ts`](../../apps/voice/packages/providers/src/__tests__/gradium-voice-pipeline.test.ts) verify that 24 kHz PCM audio arrives **before** Gemini Flash emits its final sentence.
2. **24 kHz Native End-to-End Alignment with Vonage Audio Rooms:** Vonage Video Audio Connector (`AudioRate['24KHZ'] = 24000`), Gradium ASR (`24,000 Hz`, 80 ms = 3,840 B), and Gradium TTS (`output_format: 'pcm_24000'`) all run natively at **24,000 Hz PCM16**. [`VonageAudioBridge`](../../apps/voice/apps/server/src/vonage-audio-bridge.ts) coalesces four 20 ms raw binary inbound frames (960 B × 4 = 3,840 B) straight into Gradium's exact 80 ms cadence and slices outbound Gradium TTS audio into paced 20 ms (960 B) binary frames back into the Vonage room (with automatic resampling if Vonage negotiates 16 kHz).
3. **Dual-Signal Barge-In & Monotonic Turn Fencing:** Both sustained acoustic energy (`computePcm16Rms`, 4 consecutive frames above threshold) and incoming Gradium ASR tokens during an active reply immediately trigger `abortActiveTurn(true)`. Every turn carries an immutable `turnGeneration` fence so late LLM chunks, tool responses, or TTS frames from a cancelled turn can never leak into playback.
4. **Full Tool & Safety Parity with Gemini Live:** Every tool argument is validated with strict Zod schemas, every text boundary runs through `guardModelText` (`redactCodes`) so door/keybox/Wi-Fi secrets never reach LLMs or speech, and every `sourceId` returned by approved speakable sources is linked honestly onto the assistant transcript.

---

## 3. Core Live Gradium Paths (Always Active on `main`)

### Streaming STT: `wss://api.gradium.ai/api/speech/asr` (`transcription.ts`)
- Opens one streaming ASR WebSocket per speaking role (`guest`, `human`) resampled to **24 kHz mono** in **80 ms frames (3,840 bytes)**.
- Passes language hints (`en / de / fr / it / es / pt`) or Gradium's documented `language: 'any'` auto-detection, reading back detected language on every frame.
- Uses word-level alignment (`end_text` spans) + VAD inactivity flushing (`step.vad`) to produce the authoritative `gradium-stt` transcript sent to the central Conversations API (`POST /v1/conversations/:id/turns`).
- Acts as a **2.2-second dead-air rescue** next to Gemini Live so guests never sit in silence if audio VAD misses an utterance.

### Native Speech-to-Speech Interpretation: `wss://api.gradium.ai/api/speech/s2s` (`translation.ts`)
- In `translated` human-handover mode, runs **two independent, concurrent native S2S streams** (`guest → human` and `human → guest`, `model_name: 's2s-translate'`, `tts_model_name: 'default'`, `output_format: 'pcm_24000'`).
- Uses Gradium's authenticated catalog voices (overridable via `GRADIUM_VOICE_ID` / config):
  - English: *Everly* (`vjFyp2BcCyTlUmYb`)
  - German: *Carlotta* (`KTGOT2zKx4qk7BbF`)
  - French: *Clémence* (`m8gFF1h4OyN25fRO`)
  - Italian: multilingual Romance catalog voice (`m8gFF1h4OyN25fRO`, overridable with an explicit voice ID)
- Strictly prevents feedback loops: translated audio is never fed back into STT and never poses as `kind: 'original'`.

---

## 4. Resilience, Security & Edge-Case Matrix

| Edge Case / Threat | Defense Implemented | Source Reference | Automated Test Coverage |
|---|---|---|---|
| **Upstream socket congestion / memory growth** | `BoundedQueue` enforces strict item, byte (`64 KiB` TTS / `512 KiB` ASR/S2S), and max-age limits with single-flight drain retry timers and honest `degraded` health reporting. | `audio.ts`, `transcription.ts`, `translation.ts`, `tts.ts` | `gradium-transport.test.ts`, `gradium-voice-pipeline.test.ts` |
| **Connect / synthesis / LLM hang** | Explicit bounded timeouts on every network operation (`10s` WS connect, `8s` TTS ready, `15s` TTS idle, `4s` EOS drain, `18s` LLM turn, `6s` tool call) with guaranteed timer teardown (`0` leaked timers). | `tts.ts`, `gradium-voice.ts`, `transcription.ts` | `gradium-voice-pipeline.test.ts`, `gradium-transport.test.ts` |
| **Barge-in race / stale audio leak** | Synchronous `tts.cancel()`, `AbortController.abort()`, monotonic `turnGeneration` fencing, `modeEpoch` checks, and Vonage `{"event":"websocket:clear"}` flush. | `gradium-voice.ts`, `tts.ts`, `vonage-audio-bridge.ts` | `gradium-voice-pipeline.test.ts`, `vonage-audio-bridge.test.ts` |
| **SSRF / non-TLS endpoint or secret leak** | `resolveGradiumEndpoints()` and `wssUrlOf()` enforce `https:`/`wss:`, block loopback/private/metadata IPs & credentials/queries; `sanitizeErrorMessage()` scrubs `GRADIUM_API_KEY`, `GOOGLE_API_KEY`, and PEM blocks from every error. | `sanitize.ts`, `config.ts`, `tts.ts`, `vonage.ts` | `providers.test.ts`, `gradium-voice-pipeline.test.ts`, `vonage-audio-bridge.test.ts` |
| **Unauthenticated Vonage Audio Connector hijacking** | Per-session 256-bit random capability token stored only as SHA-256 digest and verified via `crypto.timingSafeEqual` on `x-vonage-bridge-token` header; query strings rejected (`400`). | `vonage-audio-bridge.ts` | `vonage-audio-bridge.test.ts` |
| **Hidden chain-of-thought / code leakage** | Strips `part.thought === true` before captions or TTS; strips markdown/URLs via `sanitizeForSpokenTts`; runs every text path through `guardModelText` (`redactCodes`). | `gradium-voice.ts`, `tts.ts`, `runtime.ts` | `gradium-voice-pipeline.test.ts`, `codeGuard.test.ts` |
| **Default `main` regression risk** | Strictly feature-flagged (`VOICE_PIPELINE_MODE=gemini_live` default; `VONAGE_AUDIO_CONNECTOR_ENABLED=false` default); default `connectVoice()` and `createArbioStationServer()` execute zero new paths. | `config.ts`, `voice.ts`, `app.ts`, `index.ts` | `gradium-voice-pipeline.test.ts`, `vonage-audio-bridge.test.ts`, `app.test.ts` |

---

## 5. Configuration & Verification Commands

### Environment Variables (`apps/voice/.env.local`)

```dotenv
# Core Gradium credentials (always powers live STT + human S2S handover)
GRADIUM_API_KEY=<your-gradium-api-key>
GRADIUM_API_URL=wss://api.gradium.ai

# Feature flag: 'gemini_live' (default on main) vs 'gradium' (full Gradium STT -> Gemini Flash -> Gradium TTS)
VOICE_PIPELINE_MODE=gradium
# Boolean alias (equivalent to VOICE_PIPELINE_MODE=gradium):
# GRADIUM_VOICE_PIPELINE_ENABLED=true
GRADIUM_LLM_MODEL=gemini-2.5-flash
# Optional voice override (defaults to Everly en / Carlotta de / Clémence fr)
# GRADIUM_VOICE_ID=vjFyp2BcCyTlUmYb

# Optional: stream 24 kHz bidirectional raw binary PCM16 directly into Vonage Video Audio Rooms
VONAGE_AUDIO_CONNECTOR_ENABLED=true
VONAGE_AUDIO_CONNECTOR_WS_URL=wss://voice.your-domain.example
```

### Automated Verification

```bash
# Gradium TTS, SentenceChunker, cascaded STT->Flash->TTS pipeline, barge-in & tool tests
pnpm --filter @arbio-station/voice exec vitest run \
  packages/providers/src/__tests__/gradium-voice-pipeline.test.ts \
  packages/providers/src/__tests__/gradium-transport.test.ts \
  apps/server/src/vonage-audio-bridge.test.ts

# Full voice package typecheck, build & test suite
pnpm --filter @arbio-station/voice check
```
