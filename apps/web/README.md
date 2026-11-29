# Arbio Station web

The guest app and staff operations workspace for Arbio Station, built with React 19, React Router, Vite and Tailwind CSS. The browser connects to the central API: guest conversations, operational cases, evidence, approvals and verified outcomes share one backend.

See the [project overview](../../README.md), [API setup](../api/README.md), [voice service source](../voice/) and [API contract](../../docs/api/openapi.yaml).

## Start locally

From the repository root, use Node 24 and the pinned pnpm version:

```sh
corepack enable
pnpm install --frozen-lockfile
# Configure the API and voice environment files first; see their READMEs.
pnpm dev
```

The stack starts the web app at **http://localhost:5174**, API at **:8787** and voice service at **:3001**. Start individual processes with `pnpm dev:web`, `pnpm dev:api` and `pnpm dev:voice`. Vite uses a strict port; an occupied port is an error.

| Browser setting | Behavior |
|---|---|
| `VITE_API_URL` | Optional API base URL. When omitted, `/v1` uses Vite's local API proxy. |
| `VITE_VOICE_URL` | Voice HTTP proxy target; defaults to `http://localhost:3001`. |
| `VITE_VOICE_WS_URL` / `VITE_WS_URL` | Voice WebSocket proxy override. |
| `VITE_DEV_PORT` | Override port 5174. Update the API's allowed origins to match. |
| `VITE_STAFF_MOCK=1` | Explicit staff fixture mode for isolated UI development. Leave unset for integration testing. |

Variables prefixed `VITE_` are public browser configuration. Provider keys and authentication secrets belong in the server environment. Production hosting must serve the SPA for deep links and route API/voice traffic to the appropriate services; Vite's development proxy is not a production reverse proxy.

## Guest journey

A guest opens a reservation-scoped link, `/s/<reservationId>#t=<token>`. The client removes the token fragment and keeps the credential in session storage; requests use bearer authentication. The main branch's entry page explains secure-link access. Booking-reference sign-in belongs to the separate `simplified-workflow` branch.

1. Open the stay overview and property guide.
2. Report a problem, submit a request or speak to the voice assistant.
3. Follow the resulting case and guest-safe updates.
4. See progress and the verified resolution without internal notes, another guest's details or unrestricted access information.

The interface supports English, German, French and Italian. Guest data comes from authenticated API projections; a configured API and valid guest link are required for a real end-to-end demonstration.

## Routes

Guest routes below are relative to `/s/:reservationId`:

| Route | Screen |
|---|---|
| `/` | Stay overview |
| `/issues` | Guest cases |
| `/issues/new` | Report a problem |
| `/issues/:caseId` | Case progress and detail |
| `/emergency` | Urgent help |
| `/requests` | Stay requests |
| `/guide`, `/stay` | House information and reservation details |
| `/station` | Voice station interface |
| `/more`, `/settings`, `/roadmap` | Navigation, preferences and planned capabilities |
| `/history`, `/device` | Explicit placeholder screens; not completed device/history workflows |

| Staff route | Screen |
|---|---|
| `/staff` | Password + second-factor sign-in, then the operations sheet |
| `/staff/cases/:caseId` | Case workspace: ranked evidence, plan, approvals, timeline and copilot |

Staff authentication uses the API's Better Auth flow. TOTP is the default second factor; the feature-flagged Vonage email challenge is configured on the API. Roles and action policy are enforced server-side. The staff workspace reconciles durable state with refresh/polling as well as SSE so a missed live frame does not permanently hide an update.

## Voice and modular hardware

The station screen streams microphone audio through the voice service. Final guest turns feed the central conversation/case workflow; the voice UI renders transcripts, captions and playback. Browser microphone permission and configured speech/model providers are required. The station is one client of the API, alongside the guest browser and external device integrations.

Physical NFC/card-reader and checkout hardware are documented in the project overview. The web `/device` placeholder is not evidence that every physical device has been validated. External action adapters currently run in explicit simulation: a simulated receipt demonstrates the workflow, not a live lock change, payment or technician booking.

## Checks and demo evidence

From the repository root:

```sh
pnpm --filter @arbio-station/web check
pnpm --filter @arbio-station/web build
```

`check` runs TypeScript and Vitest. The package's `lint` script currently reports that no web linter is configured. Browser verification is separate:

```sh
# Start and configure the full stack first.
# The pitch scripts default to isolated ports 15174 / 18787.
# Set PITCH_WEB_URL and PITCH_API_URL when using standard dev ports.
pnpm test:pitch
# Also configure PITCH_SPEECH_WAV and live voice provider credentials:
pnpm test:pitch:voice
```

The [Playwright pitch smoke](../../scripts/pitch-browser.mjs) exercises staff TOTP sign-in, guest reporting, case claim, approval, worker execution, fix verification and guest-visible resolution. The [voice smoke](../../scripts/pitch-voice.mjs) checks a final transcript, one audible reply, one caption and microphone restart. These scripts use ignored local demo credentials and write artifacts under `test-results/pitch`; they make live provider calls when providers are enabled. Never publish credential files or guest tokens with screenshots.

The legacy `pnpm e2e:local` flow covers the older ticket/demo routes. Passing it does not establish that the central staff and guest workflow passes Playwright.

## Source map

| Directory | Responsibility |
|---|---|
| `src/screens/`, `src/ui/` | Guest screens, shared shell and interface components |
| `src/auth/` | Guest token handling and authenticated session state |
| `src/staff/` | Staff sign-in, operations sheet and case workspace |
| `src/i18n/` | Locale dictionaries and translation helpers |
| `src/App.tsx` | Browser route definitions |
| `vite.config.ts` | Development ports and API/voice proxies |

For payloads and authorization rules, follow the shared contracts and API implementation rather than inventing browser-only state transitions.
