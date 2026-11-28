# Arbio guest app

The web app a guest opens during their stay: one greeting, what needs their answer (lime), their issues, requests, the house guide, and a chat or voice line to Station (AI). Vite + React 19 + Tailwind v4 with Arbio's ark tokens and fonts.

Design: `docs/superpowers/specs/2026-11-28-guest-ui-design.md`, decisions: `docs/ui-decisions.md`.

## Run it

From the repo root (Node 24+, pnpm):

```sh
pnpm install
pnpm dev:server   # Vibbodh's voice server on :3001 (only needed for real voice)
pnpm dev:guest    # this app on http://localhost:5174
```

`/api` (HTTP and WebSocket) is proxied to `http://127.0.0.1:3001`. Without the server everything works except live voice (see below).

Open a booking at `http://localhost:5174/` (reservation ID or booking reference), or go straight to `/s/<reservationId>`.

## Demo mode

Add `?demo=1` to any URL (or press Ctrl/Cmd+Shift+D). A small "Demo" link appears bottom right. It opens the guest switcher, which also sets the demo clock. Typing a reference on `/` opens the stay but keeps the current clock, so use the switcher for a demo.

| Preset | Reference | What it shows |
|---|---|---|
| Anna, 28 Nov 10:00 | `rsv-3eeb36b503f1` | Boiler F.28. Lime "When can the technician come in?" on Home and in the issue. Pick a slot or "Other time": about 10 s later the mock confirms it and the issue moves to "Scheduled" by itself. |
| Daniel, 28 Nov 18:30 | `rsv-198d6c3f0eda` | Late arrival; lock battery case with a deadline tonight. |
| Carlos, 28 Nov 15:50 | `rsv-7d4f21c4d58c` | Three open issues (washer, cleaning, garage remote), washer out of order in the guide. |
| Carlos, 30 Nov 20:00 | `rsv-7d4f21c4d58c` | Home warns that the house door code changes at midnight. |
| Arjun, 28 Nov 12:00 | `rsv-42e3c5922f83` | Requests: extending to 7 Dec is not available, Hofgarten Top 12 is offered instead. |
| Laura, 28 Nov 11:00 (IT) | `rsv-0a334b7e3d49` | Italian UI; parking held until 1 Dec 18:00 with a demo payment; cot and high chair being checked. |
| Owen, 28 Nov 15:00 | `rsv-4008fed7aa7f` | After the stay: lime "Do you accept a partial refund?" (proposed amount). |

A preset sets the demo clock (`arbio.demoNow` in localStorage) and reloads. Answers, new issues and requests persist across reloads; "Reset demo" in the switcher clears them (the clock stays). `VITE_DEMO_NOW` sets the default clock.

In dev, every case change also writes staff Markdown to `docs/cases/<reservationId>/<caseId>.md`.

## Voice

"Talk to Station" uses Vibbodh's runtime (`apps/web` socket and audio code, `apps/server` session API). If the server is not running, has no provider keys, or the socket drops, the app falls back to a scripted mock Station, labelled "Demo voice"; typing always works. His server speaks en/de/fr only, so Italian sessions use English for now. With `?demo=1` and a live session, Station shows "Copy team join link" (also logged to the console) that a teammate opens to join as the human.

Staff workspace (`/staff`): set `VITE_STAFF_MOCK=1` to run it on fixtures with no API or login (shows a "MOCK DATA" tag). Without it the new staff screens are not wired to the API yet.

## What is mocked, and who connects it

Every screen reads only `toGuestView()` output (`src/domain/toGuestView.ts`) and the clients in `src/clients/index.ts`. Swap a client to connect a real service; look for `TODO(connect)`.

| Mock | Real source | Owner |
|---|---|---|
| `clients/mock/tickets.ts` (issues, answers, staff confirmation after 10 s) | Ticket service | Myron |
| `clients/mock/requests.ts` (answers and prices are instant and invented) | Requests / upsell service | Myron |
| `clients/mock/notices.ts`, `clients/mock/history.ts` | Ticket service | Myron |
| `clients/mock/device.ts` (sensor readings, backup key) | Station device | Ivan |
| Carlos's door codes (`domain/data.ts`, invented: the data pack has none) | Lock service | — |
| `clients/mock/upload.ts` (photos stay in the browser) | Object storage (S3) | — |
| `clients/mock/notifications.ts` (in-app only) | Web Push / SMS / WhatsApp | — |
| Payments, co-guests, SMS/WhatsApp/email switches | Not built; marked with a grey "Demo" tag | — |

Prices are proposed until paid; dates the ticket service has not confirmed are labelled "proposed".

## Before any public deploy

This is a localhost demo. Do not put it on the internet until these are fixed:

1. **The client bundle contains the whole fictional data pack.** `src/domain/data.ts` imports `arbio_data` JSON, so the browser gets every reservation, other guests' names and emails, and internal notes, including backup key-box codes. `toGuestView()` filters what screens show, but not what is downloaded. Move `toGuestView()` behind an authenticated API (guest token per reservation) and stop importing the JSON in the client.
2. **The voice server hands operator tokens to the guest.** `POST /api/sessions` in `apps/server` returns the human/operator tokens along with the guest token, and the guest browser receives them. That has to be split server-side (guest gets only the guest token; the human link goes to staff tools) in `apps/server`, which this app does not own.
3. **Fonts are Arbio's licensed fonts.** `public/fonts/` holds Neue Haas Grotesk Display and ABC Monument Grotesk Mono, extracted from Arbio's own page for this demo. Check the licence or have Arbio serve them before deploying anywhere public.

## Checks

```sh
pnpm typecheck
pnpm test
```
