# Arbio Station: Guest Web App — Design

Date: 2026-11-28 · Owner: Yashveer · Branch: `UI_for_users` (branched from `voice`)
Source brief: `docs/brief.md`. References: `docs/reference/` (Arbio guest page mock with fonts, approved mockups `home-minimal.html` and `issue-stage.html`, owner dashboard screenshot). Arbio data pack: `arbio_data/`.

## 1. Intent

A guest-facing web app for Arbio guests, built at BIG BERLIN HACK (28–29 Nov 2026, Arbio track). The guest must always know **what stage their issue is at, who owns it, and what happens next**, and answer any request from us (allow a technician in, accept a move, confirm a fix) in one tap. The judges' bar: "Would we use it on Monday?"

**Goal for the demo on 29 Nov:** every screen below works on mock data. Anna's heating story (S01) and the other demo guests click through without dead ends. Voice uses Vibbodh's real runtime.

**Non-goals:** real login, real payments, Web Push, the staff/ticket UI (Myron), the device firmware (Ivan), the case-extraction model.

**Anti-goals (fail even if it works):**
- Any internal field reaches the guest (owner data, `operationalInfo.notes`, backup key box codes, staff names from `cleaning_and_repairs`, other guests).
- A screen that tells the guest to wait without saying until when.
- Money or dates shown as confirmed when the ticket service has not confirmed them (show them as "proposed").
- The AI pretending to be a human.
- Clutter. Yashveer rejected every crowded layout; when in doubt, show less.

## 2. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | Separate Next.js app, contracts in a folder, branch off `main` | Fast to start; duplicates contracts and the voice client, two stacks in one repo | Rejected after recon |
| **A′** | **New `apps/guest` inside the existing pnpm workspace on the `voice` branch: Vite + React 19, imports `@arbio-station/contracts`, reuses the voice web client** | Follows Vibbodh's tooling; depends on an unmerged branch | **Chosen** |
| B | Turborepo as the brief describes | ~1 h of setup; Myron's backend isn't in the repo yet | Rejected |
| R | Build Station into Arbio's existing guest reservation page (single scroll, no sidebar) | Most "Monday-ready" | Rejected by Yashveer; keep the sidebar layout, borrow its tokens and fonts |

## 3. Constraints

- **Stack (from the `voice` branch):** pnpm workspace (`apps/*`, `packages/*`), Node ≥ 24, TypeScript strict, Vite, React 19, zod 4, lucide-react, Vitest (node env), Express server on :3001, web on :5173 with `/api` proxied (including WebSocket).
- **Add:** `react-router` (routes), Tailwind CSS v4 (styling, tokens below), and a small typed i18n module (no library). No shadcn: the design is text-first with few components.
- **Data:** read `arbio_data/data/*.json` (restored on this branch from `main`). "Now" is the demo clock `VITE_DEMO_NOW`, default `2026-11-28T10:00:00+01:00`. Times show in the unit city's timezone (Berlin or Vienna).
- **Languages:** EN, DE, IT, FR. The shared contract's `language` enum is `en|de|fr`; ask Vibbodh to add `it` (one-line change). Until then, the guest app keeps its own `Locale` type.
- Must work at 375 px and on desktop; keyboard focus visible; reduced motion respected; light and dark.

## 4. Visual system (decided with Yashveer)

**Look:** Arbio's own guest-hub design system ("ark"), taken from `guest-reservation-page-mock.html` (Arbio's real page).
- Colours (`--ark-*` tokens, light and dark sets copied verbatim): lime `#DDF299`, ink `#121212`, white, greys `#F3F3F3`, `#E2E2E2`, `#939393`. **Lime only means "your turn"**: the answer pill, the answer block, the active nav dot or pill, and the night progress tag. Amber `#E0A030` = in progress. Red = safety and Emergency. No other colour.
- Fonts: Neue Haas Grotesk Display Pro (text and headlines), ABC Monument Grotesk Mono (uppercase buttons, codes). They are extracted from the mock into `apps/guest/public/fonts/`. They are Arbio's licensed files: use them for the demo, and ask a mentor before any public deploy. Fallback: Inter / JetBrains Mono.
- **No boxes.** Content sits on whitespace and thin dividers (`--ark-divider`), like Arbio's page. No cards with shadows. The chat input is an underlined line. Suggestions are dotted-underline text, not pills. Buttons: black pill with uppercase mono label (`ark-btn-primary ark-btn-pill`), secondary actions as underlined text links.

**Layout (desktop):** a text-only sidebar with no background or border: "Arbio" wordmark, then Home · Issues · Requests · Guide · More. A black dot marks the current page; an amber dot on Issues means something is in progress. Footer: Emergency (red), theme toggle, language. The main column is centred, about 560–600 px wide, with lots of empty space.

**Layout (mobile):** the same column. Bottom tabs: Home, Issues, Requests, Guide, More. A red SOS button in the top bar.

**Home** (approved mockup: `home-minimal.html`, "answer needed" state):
```
            Good morning, Anna.
   Night 3 of 5 at Lindenhof Loft 31 · Door code & Wi-Fi
 ( Can a technician come in today at 16:00?  Other options [ALLOW] )   ← lime, only when we need an answer
 ──────────────────────────────────────────── 📷 🎙 (↑)
   Can I check out late?   Where's the fuse box?   Extend my stay
```
The status slot under the subtitle: **lime pill** when an answer is needed → otherwise a **grey line with the open issue's stage** ("Heating · technician booked 16:00") → otherwise an active **building notice** (amber/red dot) → otherwise nothing. "Door code & Wi-Fi" links to Stay & access. The night count comes from the data (Anna = night 3 of 5; the brief's "2 of 4" is wrong).

**Issue stage = vertical list "V"** (approved mockup `issue-stage.html`): stages and guest-visible updates are one list. Done = black dot, current = amber dot with halo, future = grey ring. The lime answer block sits directly under the current stage. The owner is shown in guest terms under the title.

## 5. Screens and behaviour

Routes live under `/s/:reservationId`. `/` is a "Enter your booking reference" screen that accepts a reservation ID or `externalId`. A dev guest switcher appears with `?demo=1` or Ctrl/Cmd+Shift+D, listing: Anna `rsv-3eeb36b503f1`, Daniel `rsv-198d6c3f0eda`, Carlos `rsv-7d4f21c4d58c`, Arjun `rsv-42e3c5922f83`, Laura `rsv-0a334b7e3d49`, Owen `rsv-4008fed7aa7f`.

| Route | Screen | What it does |
|---|---|---|
| `/` | Home | As above. Greeting by local time of day (morning/afternoon/evening). Adapts to lifecycle: **pre-arrival** ("Arriving in 3 days", check-in steps link), **during stay** (night X of Y), **post-checkout** ("Thanks for staying", open cases, request an invoice; Owen's compensation case lives here). Chips are context-aware and pre-fill the report flow or a request. The chat line opens Talk to Station with the typed text. |
| `/issues` | Issues | Open / Resolved filter; one row per guest case with stage dot, title, next moment. Building notices listed at the top. "Report a problem" link. |
| `/issues/:caseId` | Issue | V stepper, owner, next moment with time, attached photos, the answer block. Actions: **Yes, it's fixed / Still not working** (reopens and keeps history) · **Allow entry** with time window / **I'll be home** / **Don't enter** · **Accept / decline a move** (shows any downgrade in plain words) · **Accept / decline compensation** · **Pick a visit slot** · **Pay** (mock payment link). Rule: no answer ≠ yes; a case only closes after the guest confirms. |
| `/issues/new` | Report a problem | 1) category (heating/hot water, internet, door/access, cleanliness, appliance, noise, pests, safety, other) or free text → 2) 2–3 self-fix steps built from this unit's real data (router location from `wifiDetails.routerLocation`, fuse box from `technical`), then "Did that fix it?" → 3) photos/video (`<input accept="image/*,video/*" capture multiple>`, thumbnails, object URLs) → 4) urgency → 5) submit → new case at `reported`. **Emergency path** (gas, flooding, fire, someone locked inside, medical): safety steps and a big **Call 112** button first, then the case is created as urgent. The same Emergency screen is reachable from the sidebar and SOS. |
| `/requests` | Requests | One list in the style of Arbio's "Upgrade Your Stay": late check-out (1–2 h, price, "subject to cleaning schedule"), early check-in, extend stay (pick an end date → available / alternative apartment / not available), parking (hold → pay → **access instructions shown only after payment**), items (baby cot, high chair, towels, bedding), bring a pet (shows the house rule, can be declined), luggage drop, invoice details (company name), cancel/change (links out to the booking channel). Each request shows price, availability and status like an issue. |
| `/guide` | House guide | Search box over everything below; sections: house rules (merged), Wi-Fi, heating and hot water, fuse box, appliances, **amenities with live status** (`out_of_order` / `maintenance` shown honestly), check-out steps, local tips (knowledge entries with `status: published`, `aiEligible: true`, tag `guest-faq`, linked to unit/property/city). Every section has "Ask Station about this". |
| `/more` | More | Links to the pages below plus the roadmap. |
| `/stay` | Stay & access | Stay facts (dates, times, guests, channel, address in building). Check-in steps merged from property → building → unit, with this reservation's code(s) and validity window. **Code-change alert:** when a code's `validFrom`/`validUntil` boundary passes in the next 24 h or a new code exists, show an in-app alert and a notification entry ("Your house-door code changes tonight at 00:00. New code: ••••", reveal on tap). This is Carlos's 1 Dec code change. Backup key steps (`key_box`) are hidden unless a case unlocks them (`case.unlocks.backupKey`). |
| `/history` | History | One timeline with filter chips (Issues, Requests, Codes, Notices, Conversations). Guest-visible events only. |
| `/station` | Talk to Station | Full-height conversation. Text and push-to-talk voice in one thread, photo attach. Labels "Station (AI)" vs "Lena · Arbio guest team". Typing or saying "switch to Italian" calls the same `setLocale()` as Settings. |
| `/device` | Station device | Mock readings: online, mic muted/unmuted, last seen, temperature and humidity (or "sensor not attached"), night loudness in dB only with the quiet-hours nudge after 22:00, backup key status, and a plain list of what is and isn't recorded. |
| `/settings` | Settings | Language (default `guest.preferredLanguage`, saved per reservation in localStorage), notification channels (in-app on; SMS/WhatsApp/email shown with a "Demo" tag), contact details, larger text / high contrast / reduced motion, co-guests (Demo). |
| Bell | Notifications | A slide-over list with unread count: stage changes, answers needed, notices, code changes, team replies. Each entry deep-links to its source. Desktop: in the sidebar footer. Mobile: top bar. |
| `/roadmap` (under More) | Coming next | Static list from brief §5.12. |

**"Not connected yet" look:** everything stays clickable with mock data. A small grey "Demo" tag appears only on items whose data is fake and that a judge might mistake for real (external channels, device readings, payment).

## 6. Data and contracts

**Folder layout:**
```
apps/guest/
  index.html, vite.config.ts            # port 5174, proxies /api → :3001 (same as apps/web)
  public/fonts/                         # extracted ark fonts
  src/
    main.tsx, App.tsx, routes/…         # one file per screen
    ui/                                 # Sidebar, Tabs, Stepper, AnswerBlock, ChatLine, Button, Notice, Sheet…
    styles/ark.css                      # tokens copied from Arbio's page + Tailwind @theme mapping
    i18n/{en,de,it,fr}.ts, i18n.ts      # typed message keys; setLocale(); Intl for dates
    domain/
      types.ts                          # guest-side zod: GuestStage, GuestCaseView, GuestAction, Notice, StayRequest, HistoryEntry, DeviceStatus, AccessCodeView, GuestStayView
      resolveUnit.ts (+ .test.ts)       # city → property → building → unit merge, unit wins
      toGuestView.ts (+ .test.ts)       # allowlist mapper; test fails if any forbidden field/value appears
      stage.ts (+ .test.ts)             # mapTicketToGuestStage()
      caseMarkdown.ts (+ .test.ts)      # renderCaseMarkdown(case, events): string, snapshot test
      clock.ts                          # demo now
    clients/
      index.ts                          # picks Mock* when VITE_USE_MOCKS=true (default)
      tickets.ts, requests.ts, notices.ts, history.ts, device.ts, upload.ts, notifications.ts, voice.ts
      mock/                             # in-memory stores seeded from arbio_data + seed cases
```
Data is loaded on the client with `import … from '../../../arbio_data/data/x.json'` (Vite bundles it). The data is fictional and the pack is small (~0.5 MB), so this is acceptable for the demo. `toGuestView()` is the **only** way data reaches components.

**Guest stages:** `reported → understood → in_progress → scheduled → on_the_way → fixed_pending_confirmation → resolved`, plus `waiting_on_you` at any point.

**`mapTicketToGuestStage(ticket)`**, from the shared `Ticket` in `packages/contracts/src/cases.ts`. This is the one place to adapt when Myron's service lands:

| Ticket | Guest stage |
|---|---|
| `new` | reported |
| `triaged` | understood |
| `assigned`, `in-progress` | in_progress |
| `waiting` + `waitingOn: guest` | waiting_on_you |
| `waiting` + `vendor`/`parts`/`owner`/`approval`/`access` | scheduled if `dueBy` is set, else in_progress |
| `resolved` | fixed_pending_confirmation |
| `closed` | resolved |

`on_the_way` comes from a guest-visible timeline event (e.g. a technician en route). Copy for the guest comes from `ticket.guestStatus` and timeline events with `guestVisible: true`, never from other fields.

**Clients:** the interfaces are as in the brief §6 (`TicketServiceClient`, `RequestsClient`, `NoticesClient`, `HistoryClient`, `DeviceClient`, `UploadClient`, `NotificationClient`, `VoiceClient`). Each mock keeps state in memory and in localStorage, so actions survive a reload during the demo. Each has a `// TODO(connect): <owner>` comment. `useCaseStream(reservationId)` polls every 5 s and hides the transport, so it can be swapped for SSE/WebSocket later.

**Seed cases (mock store):**
- Anna (S01): heating and hot water, `waiting_on_you`. The technician-entry question (today 16:00 with weekend surcharge, or Mon 08:00), then later a move/compensation choice.
- Daniel (S02): pre-arrival, lock battery notice ("will be changed before you arrive").
- Carlos (S05): washer out of order (amenity status), cleanliness issue, garage remote, code change 1 Dec 00:00.
- Arjun (S07): extension request pending, invoice to company.
- Laura (S14): cot + high chair + parking requests, Italian UI.
- Owen (S12): post-checkout compensation offer to accept or decline.

**Building notices (mock):** "Central heating work in the front building, back Monday" (Lindenhof front building, S04/S02). "Fiber outage in 12047, fix expected 13:00" (Kanalblick, S09).

**Case Markdown for staff agents:** `renderCaseMarkdown()` is a pure function using the brief §5.8 template. A small Vite dev-server middleware in `apps/guest/vite.config.ts` (`POST /guest-api/cases/:caseId/markdown`) writes `docs/cases/<reservationId>/<caseId>.md`, so Vibbodh's server is not touched. Mock clients call it on every new case event; it fails silently in a production build. The guest UI never renders this file.

## 7. Voice (Talk to Station)

Reuses Vibbodh's runtime on the same branch: `POST /api/sessions {language, humanLanguage, transport:'local'}` returns tokens; the WebSocket protocol (`authenticate`, `text`, `audio` frames, `ServerEvent`s) and the web modules `apps/web/src/lib/wsClient.ts`, `media/microphoneCapture.ts`, and `media/playback.ts` are imported directly into `apps/guest`. Our `VoiceClient` wraps them. `MockVoiceClient` (scripted replies) is used when the server or provider keys are missing, so the demo never hard-fails.

**Decided (Yashveer): real voice on stage.**
- The guest starts in `ai` mode. "Lena" is a real person on a second browser using Vibbodh's existing human view (the `human` link from the session), so the judges see a live human takeover. The guest UI labels messages "Station (AI)" vs the human's name.
- **Ask Vibbodh for two small changes:** (1) `POST /api/sessions` accepts the reservation's `unitId` (today the unit is fixed by `ARBIO_STATION_UNIT_ID`), and a Lindenhof Loft 31 house guide is loaded so Anna's questions get answers about her flat; (2) add `it` to the language enum.
- **Fallback:** if the server, provider keys or (1) are not ready, `VoiceClient` falls back automatically to `MockVoiceClient` with scripted replies for Anna's story. The demo never hard-fails.

## 8. Testing

Vitest, matching the root config:
- `resolveUnit` (inheritance: house rules from property, check-in steps across three layers)
- `toGuestView` (forbidden fields and values, including Studio 11's backup key box code, never appear; key-box steps hidden unless unlocked)
- `mapTicketToGuestStage` (every row of the table)
- night count and lifecycle (Anna = night 3 of 5 at the snapshot)
- code-change detection (Carlos, 1 Dec 00:00)
- `renderCaseMarkdown` snapshot

UI is checked by hand at 375 px and desktop in light and dark. Typecheck must pass (`pnpm typecheck`). Biome and Knip from the brief are not set up on this branch; adding them is left out unless the team adds them for all apps.

## 9. Build order

1. Foundation: `apps/guest` scaffold, ark tokens and fonts, i18n, clock, data loaders, `resolveUnit`, `toGuestView`, stage map, mock clients and seeds, shell (sidebar, tabs, top bar, bell), the `/` entry screen and the demo switcher.
2. In parallel, after the foundation: (a) Home + Stay & access + code-change alert · (b) Issues list + Issue detail + actions + Report flow + Emergency · (c) Requests · (d) Guide + Settings + More/Roadmap · (e) Notifications + History + case Markdown route · (f) Talk to Station (voice) + Device panel.
3. Polish: lifecycle variants (Daniel pre-arrival, Owen post-checkout), empty/loading/error states, 375 px pass, accessibility pass, all four languages.

## 10. Left to the builder

Component breakdown, exact copy (plain, short, always "until when"), icon choices (lucide), animation (one subtle reveal at most), the mock reply scripts, and how the time-window picker looks within the system above.

## 11. Calls made after the builder review (Claude's calls, confirm or correct)

1. **Demo clock = presets.** `VITE_DEMO_NOW` is only the default (28 Nov 10:00). The demo switcher picks a guest **and** a moment from that guest's story, e.g. Anna 28 Nov 10:00; Carlos 28 Nov 15:50 (flat dirty, washer broken) and 30 Nov 20:00 (code changes in 4 h); Daniel 28 Nov 18:30 (lock battery); Owen 28 Nov 10:00. Seeds are "the story so far" at each preset. The clock does not tick by itself. Tests pin the clock explicitly.
2. **Missing codes are invented in the mock** (e.g. Carlos's November and December house-door codes), defined in the seed file next to the situation they come from. All data in the pack is fictional anyway, so there is no "Demo" tag for codes.
3. **Seeds are `Ticket` objects** from `packages/contracts`. Guest views are always derived through `mapTicketToGuestStage` and `ticket.guestStatus` + guest-visible timeline events. Guest actions write to the mock ticket (status, `waitingOn`, a new guest-visible timeline event), which is exactly what Myron's service will receive.
4. **Dependencies go in the root `package.json`**, following the existing pattern (one root manifest, root `tsc` and `vitest`). Only `react-router`, `tailwindcss`, `@tailwindcss/vite`. Vibbodh gets a heads-up.
5. **Voice server access without touching his code:** the guest app's Vite proxy rewrites `Origin` to `http://localhost:5173` for `/api` (or set `WEB_ORIGIN`). The voice server keeps its own config.
