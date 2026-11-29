# Arbio guest app

The web app a guest opens during their stay: a greeting with what needs their answer (lime), their issues with live status, requests, the house guide, emergency help and a chat or voice line to Station (AI). Vite + React 19 + Tailwind v4 on the shared design system (`@arbio-station/ui`, Arbio ark tokens). Served at `/` on the one origin (docs/product/ARCHITECTURE.md §3).

There is no mock data, no demo mode and no bundled reference data: everything comes from the API with the guest's token, and a feature without a backend is not shown.

## Entry

Staff mint a guest link per reservation: `/s/<reservationId>#t=<token>` (ARCHITECTURE §6).

- On load, `src/auth/token.ts` takes the token out of the fragment (a legacy `?t=` is accepted once), keeps it in `sessionStorage` for this tab and replaces the URL without it. It is never logged.
- No token: "Open the link from your booking message". A 401 from any call (expired, revoked or invalid link) ends access in the tab and shows the same screen with a matching line.
- The reservation always comes from the token: a different reservation in the path redirects to the token's own.

## Screens and where their data comes from

| Route | Screen | Data |
|---|---|---|
| `/` | Open your link | none (token only) |
| `/s/:id` | Home: greeting, action-needed banner, latest issue, backup code when approved, check-out and Wi-Fi, ask Station | `GET /guest/stay`, `GET /guest/tickets` (shared poll), answers via `POST /guest/intents` (`question.answers[].intent`) |
| `/s/:id/stay` | Stay and access: facts, check-in steps, door codes, backup code, Wi-Fi | `GET /guest/stay`, `GET /guest/access`, `POST /guest/backup-code` |
| `/s/:id/issues` | Issues, open and resolved, with the real ticket id | `GET /guest/tickets`, polled every 10 s while visible |
| `/s/:id/issues/:ticketId` | Issue detail: stages, history, question, tips, photos, "still not working?" | `GET /guest/tickets/:id` every 10 s, photos from `GET /attachments/:id` with the token, `POST /guest/intents` |
| `/s/:id/issues/new` | Report a problem: category, description, photos with progress | `POST /guest/attachments` (XHR, progress), then `POST /guest/reports` |
| `/s/:id/emergency` | 112 first, Arbio's lines, what to do, tell Arbio | `stay.contacts`, `POST /guest/reports` |
| `/s/:id/requests` | Late check-out, early check-in, extension (no prices); your requests and their status | `POST /guest/intents` (`GuestRequestKind`), `GET /guest/requests` |
| `/s/:id/guide` | House rules, amenities, guide entries, search | `GET /guest/stay`, `GET /guest/guide` |
| `/s/:id/station` | Talk to Station: chat and push-to-talk, confirm-before-ticket card | `POST /voice/api/sessions` with the guest token, then the session WebSocket (`@arbio-station/voice-client`) |
| `/s/:id/settings` | Language, theme, accessibility (this browser only) | none |
| bell | Notifications with unread badge | `GET /guest/notifications` (every 30 s), `POST /guest/notifications/read` |

Polling backs off while the tab is hidden (60 s doubling to 5 min) and after errors, and reloads at once when the tab is visible again. When a refresh fails the screen says so instead of pretending to be live.

**Talk to Station.** When the agent proposes a ticket the voice server sends `ticket_proposal`; the card asks "Shall I send this to the Arbio team?" with Send / Not now (`ticket_proposal_answer`), then shows sending, sent (with the real ticket id and a link to the issue), failed (still retrying, or for good) or declined. If the voice server is unreachable, refuses the token or has no provider keys, the screen says Station is not available and points to reporting in the app. There are no scripted replies. Italian sessions speak English until the voice protocol has Italian (one mapping in `src/clients/voice.ts`).

Not shown, because there is no backend: payments and prices, the device panel, co-guests, SMS/WhatsApp/email switches, history, roadmap and notices.

## Run it

From the repo root (Node 24, pnpm): `pnpm dev` starts everything behind one origin. To run only this app on http://127.0.0.1:5174, `pnpm dev:guest`; it forwards `/api` to `http://127.0.0.1:8787` and `/voice` to `http://127.0.0.1:3001` (override with `GUEST_DEV_API_TARGET` / `GUEST_DEV_VOICE_TARGET`).

Config: `VITE_API_URL` (default `/api`) and `VITE_VOICE_URL` (default `/voice`).

## Build and checks

```sh
pnpm typecheck
pnpm test     # unit + jsdom component tests, the i18n parity check and the no-leak build check
pnpm build
```

The build fails if anything imports `arbio_data/` or if a chunk is over 250 kB (`guestBundleGuard` in `vite.config.ts`); `src/test/noLeak.test.ts` builds the app and also checks that no id or e-mail address from the reference data is in the output. Every screen is its own lazy chunk.

Fonts: `packages/ui` serves Arbio's licensed fonts; check the licence before a public deploy.
