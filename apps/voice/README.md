# Voice service

The voice workspace connects the guest's microphone, realtime providers, human handover and the central API. The central API owns the case and approved guest answer. A centrally connected voice session is an interaction surface for that workflow.

## Engines and authority

| Engine | Configuration | Behavior |
|---|---|---|
| Native Gemini Live (default) | Unset `VOICE_PIPELINE_MODE` or `gemini_live` | Gemini Live audio, dedicated Gradium final transcription and central announcements |
| Cascaded Gradium | `VOICE_PIPELINE_MODE=gradium` or `GRADIUM_VOICE_PIPELINE_ENABLED=true` | Gradium ASR, Gemini Flash and Gradium TTS behind the shared voice interface |

Conflicting engine flags fail fast. With `centralAuthority` enabled, final guest transcripts go to the central conversation API; both engines wait for central announcements rather than creating a competing reply. Local supervisor/rescue behavior is suppressed in these sessions. This boundary prevents duplicate spoken replies.

## Layout

- `apps/server`: session API, provider wiring, central connection and optional Vonage audio bridge.
- `apps/web`: standalone browser voice client and harness.
- `packages/core`: session state and orchestration.
- `packages/providers`: Gemini, Gradium, Vonage, transcription and translation adapters.
- `scripts`: credential/access checks and opt-in live smoke tests.

## Run locally

Use Node 22.7+ and the repository's pnpm version. Install dependencies from the repository root:

```powershell
pnpm install
pnpm --filter @arbio-station/voice dev
```

Configure server credentials in `apps/voice/.env.local`. Check the root [setup guide](../../README.md) for the complete central API and web application workflow; the voice workspace can also run its standalone client. Do not expose provider keys through frontend `VITE_*` variables.

```dotenv
GOOGLE_API_KEY=your_server_side_key
GRADIUM_API_KEY=your_server_side_key
VOICE_PIPELINE_MODE=gemini_live
```

Model overrides include `GEMINI_LIVE_MODEL`, `GEMINI_SUPERVISOR_MODEL` and `GRADIUM_LLM_MODEL`. See [Gemini](../../docs/integrations/GEMINI.md) for actual defaults.

## Optional handover and authentication

[Vonage Video](../../docs/integrations/VONAGE.md) provides guest/staff rooms. Its optional audio connector uses `VONAGE_AUDIO_CONNECTOR_ENABLED=true` and `VONAGE_AUDIO_CONNECTOR_WS_URL`; the server exposes `/api/vonage/audio/:sessionId` with a capability requirement. Configure a public secure WebSocket endpoint for a live connector.

Vonage Verify v2 email 2FA belongs to the central API, enabled with `VONAGE_2FA_ENABLED=true`. It requires `VONAGE_APPLICATION_ID` and an RSA private key through `VONAGE_PRIVATE_KEY_PATH` or `VONAGE_PRIVATE_KEY`. Local TOTP is the default when that flag is disabled. It is separate from voice-engine selection.

## Session surface

The server provides health, session creation/read, mode changes, session end, exports, guidance and document context, plus realtime session events. See [server source](apps/server/src) for the route definitions. The browser streams microphone input and renders captions and assistant audio; interruption and lifecycle handling belong to the session orchestrator.

## Checks

From the repository root:

```powershell
pnpm --filter @arbio-station/voice typecheck
pnpm --filter @arbio-station/voice test
pnpm --filter @arbio-station/voice test:browser
pnpm --filter @arbio-station/voice build
```

The browser suite uses Playwright. Provider calls in injected tests do not prove live service availability. For an explicitly enabled provider smoke run, configure `ALLOW_LIVE_SMOKE_TESTS=true` and the required credentials in the server environment, then run:

```powershell
pnpm --filter @arbio-station/voice test:providers:live
pnpm --filter @arbio-station/voice test:vonage:live
```

A live default-engine microphone flow and central repair workflow were exercised during implementation. The cascaded Gradium engine and optional Vonage audio bridge also have injected tests; record fresh live evidence before describing either as a demonstrated bridged call. Operational adapters behind the central API are simulated.

## Related documentation

[Challenge and judging evidence](../../docs/CHALLENGE.md) · [Gemini](../../docs/integrations/GEMINI.md) · [Gradium](../../docs/integrations/GRADIUM.md) · [Vonage](../../docs/integrations/VONAGE.md) · [Hardware](../../docs/hardware/README.md)
