# Gradium integration

Gradium supplies realtime transcription and human-call translation. It also powers an optional full voice engine that combines Gradium ASR and TTS with Gemini Flash reasoning.

| Capability | Implementation | Activation |
|---|---|---|
| Streaming ASR | [transcription.ts](../../apps/voice/packages/providers/src/transcription.ts), `/api/speech/asr`, mono PCM16 at 24 kHz in 80 ms frames | Configured `GRADIUM_API_KEY` |
| Native speech-to-speech translation | [translation.ts](../../apps/voice/packages/providers/src/translation.ts), `/api/speech/s2s` | Human handover translation with configured provider |
| Streaming speech synthesis | [tts.ts](../../apps/voice/packages/providers/src/tts.ts), `/api/speech/tts` | Optional cascaded engine |
| Cascaded voice concierge | [gradium-voice.ts](../../apps/voice/packages/providers/src/gradium-voice.ts) | Explicit engine flag |

## Default voice path

`VOICE_PIPELINE_MODE=gemini_live` is the default. Gemini Live provides native voice while dedicated Gradium ASR supplies final guest transcripts. The central API receives the final utterance, owns reasoning and returns the answer for the voice service to announce. Central authority suppresses independent local rescue replies. Final transcript handling preserves multiword utterances.

## Optional cascaded engine

```text
24 kHz guest PCM → Gradium ASR → Gemini Flash streaming response
  → sentence chunker → Gradium TTS → 24 kHz assistant PCM
```

Enable this in `apps/voice/.env.local`:

```dotenv
VOICE_PIPELINE_MODE=gradium
GRADIUM_API_KEY=your_server_side_key
GOOGLE_API_KEY=your_server_side_key
GRADIUM_LLM_MODEL=gemini-2.5-flash
```

Alternatively set `GRADIUM_VOICE_PIPELINE_ENABLED=true`. Conflicting engine settings fail fast. Leave the engine unset or choose `gemini_live` for the default. `GRADIUM_API_URL` can override the provider endpoint where supported by the account. See the [server entry point](../../apps/voice/apps/server/src/index.ts) for flag parsing.

The cascaded provider implements the common voice connection contract, including interruption, tools, context restoration and announcements. In centrally connected sessions, final ASR does **not** start an independent local LLM response: the central API remains the authority. The ASR → LLM → TTS diagram describes the standalone provider capability, not a second planner running alongside the API.

## Human handover and the audio bridge

Native translation supports guest-to-human and human-to-guest speech streams during handover. This is separate from the optional cascaded concierge engine.

The [Vonage audio bridge](../../apps/voice/apps/server/src/vonage-audio-bridge.ts) can connect a Video Audio Room to the voice pipeline with `VONAGE_AUDIO_CONNECTOR_ENABLED=true` and a configured `VONAGE_AUDIO_CONNECTOR_WS_URL`. The capability-protected WebSocket route is `/api/vonage/audio/:sessionId`. It carries 24 kHz PCM, batches inbound 20 ms frames into ASR-sized 80 ms input and supports clearing queued audio on interruption. This bridge is implemented and tested; it requires a separately configured live Vonage room to demonstrate end to end.

## Setup and verification

```powershell
pnpm --filter @arbio-station/voice test
pnpm --filter @arbio-station/voice typecheck
pnpm --filter @arbio-station/voice test:browser
```

With provider credentials and the required live-call opt-in in the server environment:

```powershell
pnpm --filter @arbio-station/voice test:providers:live
```

Provider smoke scripts require `ALLOW_LIVE_SMOKE_TESTS=true`. The default central microphone workflow has been exercised with live transcription and a central reply. Injected tests cover the cascaded engine and bridge behavior; do not describe those tests as proof of a live bridged call. Capture the selected engine and actual provider results in the final demo. See [voice README](../../apps/voice/README.md) for run commands and [challenge](../CHALLENGE.md) for judging evidence.
