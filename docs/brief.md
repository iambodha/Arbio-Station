# Arbio Station Guest Dashboard — Context & Implementation Plan

> **For the building agent.** This document is your full brief. Read it top to bottom before writing code.
> **Your owner is Yashveer.** He decides everything about look and feel. **Before you build any screen, ask him about its UI** (see §9, "UI questions you must ask"). Do not invent a visual style and run with it.

---

## 1. What we are building and why

We are a team at the **BIG BERLIN HACK (28–29 Nov 2026), Arbio track**. Arbio rents furnished apartments in Berlin and Vienna. When a guest has a problem, today a human reads the whole chat, opens tickets, routes them to teams (cleaning, maintenance, local team) and chases them. It is slow and the guest sits waiting without knowing what is happening.

Our product is called **Arbio Station**. It has several parts built by different team members:

| Part | Owner | What it does |
|---|---|---|
| **Arbio Station web app** (guest dashboard) — **this brief** | Yashveer | Guest-facing web app: stay info, issues with live stage, requests, voice/chat, photo upload, house guide, notices, history, settings |
| **Guest status** — **this brief** | Yashveer | Plain-language status shown to the guest, derived from internal tickets |
| Station device | Ivan | M5Stack CoreS3 in the apartment: voice, button, mute, sensors, NFC key tracking |
| Station voice runtime | Vibbodh | Gemini Live + Gradium transcription, house-guide lookup, human takeover, translation |
| Playbook | Vibbodh + Arbio mentors | problem → steps → team, urgency, guest messages |
| Case extraction | Yashveer + Ivan | transcript + photos → `GuestCase` (Zod); re-runs on every correction |
| Ticket service, staff workspace, connectors | Myron | Tickets, ownership, due times, timeline, one-tap approvals |

**The judges' bar:** "Would we use it on Monday?" UX counts as much as function. The guest must always know **what stage their issue is at, who owns it, and what happens next** — without hearing internal noise.

**Reference design:** Arbio's current dashboard is in `docs/reference/arbio-current-dashboard.png`. It is their **owner** product (revenue, occupancy, forecast), not a guest one. We copy its **structure and visual language** and adapt it to a guest staying in the apartment. See §1.1.

### 1.1 The reference dashboard and how to adapt it

**What the reference looks like**
- **Left sidebar** (narrow, light grey, thin right border):
  - "Arbio" wordmark at the top
  - primary nav: `Chat` (active, grey pill highlight) and `Analysis`, each with a small icon
  - a "Chats" group label, a `+ New chat` item and a list of recent chats, truncated with an ellipsis
  - at the bottom: `☀ Light` (theme toggle) and `🌐 En` (language toggle)
- **Main area is chat-first and centred:**
  - a big greeting, "Good morning, Sebastian.", with a one-line subtitle ("Ask anything about your revenue, occupancy, or forecast.")
  - a small context line ("Current month · May 2026")
  - a row of **4 small KPI cards** (white, rounded, tiny label on top, larger value below)
  - **suggestion chips** (pill-shaped, small text)
  - a wide, rounded **chat input** with a mic button and a send button inside it
- **Visual language:**
  - near-monochrome: off-white/light-grey background, white cards, subtle 1px borders, very soft or no shadows, generous whitespace
  - a light neo-grotesk sans with tight, elegant headings
  - rounded corners around 10–16px
  - black as the accent for primary buttons; Arbio's marketing site uses uppercase monospace on buttons ("BOOK A DEMO", "LOGIN")
  - no bright colours anywhere

**Mapping to the guest dashboard (default plan, confirm with Yashveer)**

| Reference element | Guest version |
|---|---|
| Wordmark "Arbio" | "Arbio" (+ small "Station" label?) — ask |
| `Chat` | **Home / Station**: chat-first home (§5.1 + §5.3 merged on one screen) |
| `Analysis` | Replaced by: **Issues**, **Requests**, **My stay & access**, **House guide**, **History** |
| "Chats" list + `New chat` | **Recent conversations and open cases**, each with a small stage dot; `+ Report a problem` |
| `☀ Light` toggle | Keep (light/dark) |
| `🌐 En` toggle | Keep: this is the **language switcher** (EN/DE/IT/FR), the same setter as Settings and the voice command |
| "Good morning, Sebastian." | "Good evening, Anna." + "Ask anything about your stay, or tell us what's wrong." |
| "Current month · May 2026" | "Lindenhof Loft 31 · 28 Nov – 1 Dec · Night 2 of 4" |
| 4 KPI cards | 4 stay cards: **Door code**, **Wi-Fi** (tap to copy), **Check-out** (time), **Open issue** (current stage, e.g. "Technician booked · 16:00") |
| Suggestion chips | Context-aware: "The heating isn't working", "Can I check out late?", "Where's the fuse box?", "Extend my stay" |
| Chat input with mic | Same, plus a **📷 photo attach** button; the mic opens voice mode |
| (nothing) | Above the cards: an **action-needed banner** ("We need your answer: technician entry tomorrow 08:00?") and a **building notice** banner when active |

Keep the calm monochrome look. Use colour only for meaning: stage dots, the action-needed state, the emergency button and notice severity. Guests open this on phones, so the sidebar needs a mobile pattern (drawer or bottom tabs). Ask which one.

---

## 2. Tech stack (match Arbio's)

- **TypeScript end to end**
- **Next.js (App Router) + React** for the app
- **Zod** for every data contract (shared with the case extraction and the ticket service)
- **Turborepo** monorepo, **Biome** for lint/format, **Vitest** for tests, **Knip** for dead code
- Backend later: Node.js + PostgreSQL/MongoDB on AWS. **For now everything runs on mock adapters** (see §6).
- **Styling library: ask Yashveer** (default proposal: Tailwind + shadcn/ui + lucide icons, but confirm before installing).
- **i18n:** `next-intl` (or equivalent — confirm). Languages at minimum: **EN, DE, IT, FR** (the mock guests write in all four).
- **Realtime:** design behind an interface (`useCaseStream`) so we can swap polling → websockets/SSE later. Start with polling every 5 s against the mock.

Suggested layout:

```
apps/
  guest-web/              # Next.js app (this brief)
packages/
  contracts/              # Zod schemas: GuestCase, GuestStage, Notice, Request, HistoryEntry, DeviceStatus…
  mock-data/              # loaders for Arbio's data pack + mock ticket/case store + event replayer stub
  ui/                     # shared components (only if Yashveer wants it split out)
docs/
  reference/              # Arbio's current dashboard screenshot(s)
  cases/                  # generated case Markdown files for Arbio staff agents (see §5.8)
```

---

## 3. Source data you have

Arbio's data pack is the repo **https://github.com/Namainchick/arbio-bbh-2026**. Clone it into `packages/mock-data/arbio/`. Read its `README.md`, `HOW_WE_WORK.md` and `SITUATIONS.md` — they explain the world.

Snapshot time is **Saturday 28 Nov 2026, 10:00 Europe/Berlin.** The app's "now" must be a configurable clock (`NEXT_PUBLIC_DEMO_NOW`), not the real system time.

| File | What the dashboard uses it for |
|---|---|
| `reservations.json` | My stay: dates, times, guests, channel, `lifecycleState`, `paymentState`, `guest.preferredLanguage` |
| `units.json` + `properties.json` | Apartment info, wifi, rooms/beds, facilities, technical (fuse box etc.), `equipmentAndAmenities[]` with `status`, check-in steps, house rules |
| `smart_locks.json` | `accessCodes[]` for this reservation (code, `validFrom`, `validUntil`, `status`) and `devices[]` (battery, online) |
| `knowledge.json` | House-guide and local tips — **only** entries with `status: "published"`, `aiEligible: true`, tag `guest-faq` |
| `conversations.json` | Seed chat history for the reservation |
| `cleaning_and_repairs.json` | Internal — do not show directly; only via guest-visible stages |

**Linking:** `reservation.unitResourceId = unit.resourceId`; access codes via `reservationResourceId`; knowledge via `links[].resourceId` (unit, property or city).

**Inheritance (important):** units inherit fields from building → property → city, and the unit's own value wins. Example: `houseRules` is `null` on Lindenhof units and lives on the property; check-in steps are split across property (gate), building (house door) and unit (apartment door). Write one `resolveUnit(unitId)` helper that merges the layers and **unit-test it**.

### 3.1 Guest-visible allowlist (hard rule)

The data mixes guest info with internal notes. Example: `operationalInfo.notes` on Studio 11 contains the backup key box code. **Never render raw internal fields.** Build an explicit `toGuestView()` mapper with a Vitest test that fails if any of these appear in guest output:

- `operationalInfo.notes`, `pointOfContacts`, owner data, `customFieldValues`, cleaner/technician names from `cleaning_and_repairs`, other reservations, internal pricing beyond the guest's own totals
- Backup key steps (`accessMethods[].type === "key_box"`) are hidden **unless** an active case unlocks them (placeholder flag `case.unlocks.backupKey`).

---

## 4. Demo setup

- Default demo guest: **Anna Zielińska**, reservation `rsv-3eeb36b503f1`, Lindenhof Loft 31 (`unt-a80ad179fd0b`), heating broken (situation S01).
- Add a **dev-only reservation switcher** (hidden behind `?demo=1` or a keyboard shortcut) so we can jump between guests from the situations: Daniel `rsv-198d6c3f0eda` (late arrival, lock battery), Carlos `rsv-7d4f21c4d58c` (garage, broken washer, code change on 1 Dec), Arjun `rsv-42e3c5922f83` (extension), Laura `rsv-0a334b7e3d49` (Italian, cot, parking), Owen `rsv-4008fed7aa7f` (post-checkout compensation).
- Real login is out of scope. Use the path `/s/[reservationId]` as a stand-in for a magic link and a QR code. Show a placeholder "enter booking reference" screen at `/`.

---

## 5. Features

Every feature has a **status**:
- **BUILD** — implement fully against mock data now.
- **PLACEHOLDER** — build the UI and a typed interface with mocked responses, mark it in the UI with a subtle "Coming soon / not connected" state (ask Yashveer how that should look), and leave a `// TODO(connect): …` that names the owning service. We will connect these one by one.

### 5.1 Home / My stay — BUILD
*Layout follows the reference (§1.1): greeting → stay context line → 4 stay cards → suggestion chips → chat input. The chat itself (§5.3) is a placeholder, but the input, chips and cards are real. Tapping a chip like "The heating isn't working" opens the report flow (§5.2) with the category pre-filled.*
- Apartment name, photo placeholder, address/location in building, dates, check-in/check-out times, number of guests, booking channel.
- Stay progress (e.g. "Night 2 of 4") that adapts to `lifecycleState`: pre-arrival, during stay and post-checkout look different. The dashboard must keep working **before arrival and after checkout** — Owen (S12) needs it two weeks after leaving.
- Quick tiles: Wi-Fi (copy password), door code, check-out time, "Report a problem", "Talk to Station".
- Summary of open issues with their current stage.
- Notices banner if any notice is active (§5.5).

### 5.2 Issues — BUILD (UI and mock), status feed is PLACEHOLDER
The heart of the app. One **guest case** may map to several internal tickets; the guest sees one card per case.

**Guest stages** (proposal — confirm the wording with Yashveer and later with Myron's ticket states):

```
reported → understood → in_progress → scheduled → on_the_way → fixed_pending_confirmation → resolved
                                       ↘ waiting_on_you (any time a guest action is needed)
```

Each issue card shows:
- Title in plain language, category icon, created time
- **Stage stepper** with the current stage highlighted
- **Owner, in guest terms** ("Our maintenance team", "Marco, technician") — never internal team codes
- **Next expected moment** ("Technician Thu 10:00–12:00", "Update by 11:30")
- Photos the guest attached
- Plain-language update feed (guest-visible events only)
- **Action buttons that write back to the ticket service** (stubbed through `TicketServiceClient`, see §6):
  - ✅ "Yes, it's fixed" / ❌ "Still not working" (reopens with history)
  - 🔑 "Allow technician to enter" + time-window picker / "I'll be home" / "Don't enter"
  - 🔁 Accept / decline a **move to another apartment** (clearly shows any downgrade)
  - 💶 Accept / decline a **compensation offer**
  - 📅 Pick a visit slot
  - 💳 Pay (payment link placeholder) for paid extras
  - These are the most important UX moment in the product. Arbio's rules: a case closes only after the guest confirms; nobody enters without consent; "no answer is not a yes".
- Filter: Open / Resolved.

**Report a problem flow** — BUILD UI, extraction is PLACEHOLDER:
1. Pick a category (heating/hot water, internet, door/access, cleanliness, appliance, noise, pests, safety, other) or describe it freely.
2. Optional guided self-fix cards first (e.g. router restart using this unit's actual `wifiDetails.routerLocation`; fuse box at `technical.electrical`), followed by "Did that fix it?". Content comes from the playbook later — mock 2–3 now.
3. **Photo/video upload** with preview, multiple files, camera capture on mobile (`<input accept="image/*,video/*" capture>`). Upload goes to `UploadClient` (mock: object URLs).
4. Urgency question + **Emergency** path (gas smell, flooding, fire, someone locked inside, medical) → shows safety steps and "call 112" prominently and escalates immediately (mock).
5. Submit → new case appears at stage `reported`.

### 5.3 Talk to Station (voice and chat) — PLACEHOLDER
- One conversation thread that mixes voice and text. Push-to-talk button, live transcript area, text input, attach photo inside the chat.
- Shows "Station (AI)" vs a human ("Anna from the guest team has joined") — never pretend the AI is human.
- Voice commands must be able to **change the app language** ("Station, switch to Italian") → wire to the same `setLocale()` used by Settings. Mock this with a text command for now.
- `VoiceClient` interface wraps Vibbodh's runtime; mock it with scripted replies.

### 5.4 Requests (stay management) — BUILD UI, actions PLACEHOLDER
Many guest contacts are requests, not faults. Each request shows availability, price (if any) and a status, exactly like an issue card:
- **Late check-out** (pick 1–2 h; shows price if sold as an extra; "subject to cleaning schedule")
- **Early check-in**
- **Extend stay** (pick new end date → available / alternative apartment offered / not available)
- **Parking** (hold → pay → access instructions appear **only after payment**)
- **Items**: baby cot, high chair, extra towels/bedding
- **Bring a pet** (shows the house rule; may be declined)
- **Luggage drop** before check-in / after check-out
- **Invoice details** (company name for business guests like Arjun)
- **Cancel / change booking** → link out to the booking channel (placeholder)

### 5.5 Notices for your building — BUILD UI with mock notices, feed is PLACEHOLDER
- A section plus banner for issues that affect the **building or property**, not only this flat: "Central heating maintenance in the front building, back Monday", "Lift out of order", "Fiber outage in 12047, fix expected 13:00".
- Each notice: scope (unit / building / property / city), severity, start, expected end, what to do now, last updated.
- Notices are shared across all reservations in that building (S04 + S02 are in the same front building).

### 5.6 Access & codes — BUILD
- Step-by-step check-in from the merged `checkInSteps` (gate → house door → apartment door) with each step's instructions and this reservation's code(s) and validity window.
- **Push alert on code change**: when a code's `validFrom`/`validUntil` boundary passes or a new code is issued (e.g. building door changes to the December code on **Tue 1 Dec 00:00** for Carlos), show an in-app alert + a notification-center entry: "Your house-door code changes tonight at 00:00. New code: ••••". Web Push itself is PLACEHOLDER (`NotificationClient`); the in-app alert is BUILD.
- Lock health (battery low, offline) affects the guest only when relevant: "We noticed the door lock battery is low and a technician will change it before you arrive." — PLACEHOLDER feed.

### 5.7 House guide — BUILD
Searchable, with sections:
- House rules (inherited, merged), quiet hours, smoking, pets, parties, trash
- Wi-Fi, heating, hot water, fuse box, appliances — from `profile.technical`, `facilities`, `equipmentAndAmenities`
- **Amenity list with live status** — show `out_of_order` / `maintenance` honestly (S05: the washing machine was broken while the auto-reply said it worked)
- Check-out instructions
- Local tips from allowed knowledge entries (Sundays in Berlin, pharmacies, etc.)
- "Ask Station about this" button on every section → opens §5.3 with context

### 5.8 History (guest timeline + staff Markdown) — BUILD
One event log is the single source of truth and produces **two renderings**:

1. **Guest History page**: a chronological timeline of everything in this stay — issues opened/updated/resolved, requests, guest decisions, notices, code changes, voice/chat summaries, uploaded photos. Only guest-visible events. Filter by type.
2. **Case Markdown files for Arbio's staff agents**: for every case, generate `docs/cases/<reservationId>/<caseId>.md` (mock: written via an API route to local disk; later S3). The file is regenerated on every new event. Template:

```md
---
caseId: …
reservationId: …
unitId: …
scope: unit | building | property | reservation
category: …
urgency: urgent | high | medium | low
guestStage: …
language: …
createdAt: …
updatedAt: …
---
# <Short title>

## Summary
<2–3 sentences, latest facts win>

## Guest & stay
## What the guest reported (verbatim quotes, translated if needed)
## Evidence (photos, sensor readings, device events)
## What was already tried
## Guest decisions & consents (with timestamps)
## Open questions / what is still unknown
## Timeline
| Time | Source | Event |
## Suggested next step (from playbook — placeholder)
```

Write the generator as a pure function `renderCaseMarkdown(case, events): string` with a Vitest snapshot test. The guest page must **never** render this file directly.

### 5.9 Settings — BUILD
- **Language** (EN/DE/IT/FR, default `guest.preferredLanguage`), stored per guest; same setter as the voice command
- Notification preferences (push / SMS / WhatsApp / email — channels other than in-app are PLACEHOLDER)
- Contact details for updates
- Accessibility: larger text, high contrast, reduced motion
- **"What the Station device senses"** — a privacy page (§5.10)
- Co-guests: share access with others on the reservation (PLACEHOLDER)

### 5.10 Station device panel — PLACEHOLDER (UI with mock readings)
Shows the in-apartment device's state and what it senses. See §7 for the hardware. Guest-facing, privacy-first:
- Device online/offline, microphone **muted/unmuted** (mirrors the hardware mute), last seen
- Room comfort: temperature and humidity (once the ENV unit is attached), with friendly thresholds ("15 °C — below comfort range; we've been notified")
- **Night-time loudness indicator** (decibel level only, never audio): a gentle "It's past 22:00 — quiet hours" nudge shown on the device and in the app before anything is escalated
- Key status (NFC): "Backup key: in place / taken at 23:52 / returned"
- Plain-language explanation of what is and isn't recorded

### 5.11 Notification center — BUILD (in-app), external channels PLACEHOLDER
A bell with unread count: stage changes, actions needed, notices, code changes, replies from the team. Each entry deep-links to its source.

### 5.12 Proposed features (roadmap page or section) — BUILD as static content
Show these as "coming next" in a small roadmap section (ask Yashveer whether it's a page, a settings section, or only for the pitch):
- **Out-of-app reach**: SMS/WhatsApp/email fallback with deep links, for guests whose phone is dying or who are outside the flat (S02: 8 % battery, standing in the stairwell)
- **Live technician ETA** and before/after photos from the cleaner/technician
- **Transparent goodwill**: compensation shown and accepted in-app
- **Proactive fixes from sensors**: e.g. lock battery at 5 % detected hours before arrival → fixed before the guest notices
- **Offline-capable PWA** (codes and house guide cached)
- **Post-stay**: rating, reopen, invoice download

---

## 6. Interfaces and mocks (so features can be connected one by one)

Put all external calls behind typed clients in `packages/contracts` + `apps/guest-web/lib/clients/`. Each has a `Mock…` implementation selected by env flag `NEXT_PUBLIC_USE_MOCKS=true`.

```ts
interface TicketServiceClient {        // Myron
  listCases(reservationId: string): Promise<GuestCase[]>;
  getCase(caseId: string): Promise<GuestCase>;
  submitGuestAction(caseId: string, action: GuestAction): Promise<GuestCase>; // confirm fixed, consent entry, accept move…
  createCase(input: NewCaseInput): Promise<GuestCase>;
}
interface RequestsClient { list(...); create(...); respond(...); }
interface NoticesClient { listForReservation(reservationId: string): Promise<Notice[]>; }
interface CaseExtractionClient { extract(transcript: string, photos: UploadRef[]): Promise<GuestCaseDraft>; } // Yashveer + Ivan
interface VoiceClient { start(); stop(); sendText(t: string); onTranscript(cb); onAgentMessage(cb); } // Vibbodh
interface DeviceClient { getStatus(unitId: string): Promise<DeviceStatus>; onEvent(cb); }             // Ivan
interface UploadClient { upload(file: File): Promise<UploadRef>; }
interface NotificationClient { subscribe(...); }                                                    // Web Push later
interface HistoryClient { list(reservationId: string): Promise<HistoryEntry[]>; writeCaseMarkdown(caseId: string): Promise<void>; }
```

Zod schemas to define first (`GuestCase`, `GuestStage`, `GuestAction`, `Notice`, `StayRequest`, `HistoryEntry`, `DeviceStatus`, `SensorReading`, `AccessCodeView`, `GuestStayView`). **Myron's ticket schema doesn't exist yet**, so define `GuestStage` from the guest's side and keep a single `mapTicketStateToGuestStage()` function as the one place to adapt later.

**Mock case store:** seed it with cases derived from the situations (Anna's heating at `in_progress → waiting_on_you` with a move/compensation choice; Daniel's door; Carlos's washer). Keep a hook for an **event replayer** (`packages/mock-data/replay.ts`, stub only) that will later push situation events on the demo clock. Do not build the replayer now.

---

## 7. Hardware context: M5Stack CoreS3 (Ivan's device)

Built into the CoreS3:

| Part | Chip | Use in Station |
|---|---|---|
| Dual microphones | ES7210 codec | Voice to Station; **loudness level (dB) for quiet hours** — compute the level on the device, never send audio for noise monitoring |
| Speaker 1 W | AW88298 amp | Station's voice, gentle quiet-hours reminder |
| 2.0" touch screen 320×240 | ILI9342C, FT6336U touch | Status, QR code to the dashboard, issue stage, mute state |
| Camera 0.3 MP | GC0308 | Possible "show me the boiler display" photo (low resolution; the guest's phone is better) — keep off by default for privacy |
| Proximity + ambient light | LTR-553ALS-WA | Wake the screen when someone approaches; light level (lights left on, night mode) |
| 6-axis IMU + magnetometer | BMI270 + BMM150 | Tamper or "device moved/knocked off the wall" detection |
| RTC | BM8563 | Quiet-hours schedule, timestamps when offline |
| Battery 500 mAh + PMU | AXP2101 | Keeps working briefly in a power cut, so it can report "power out" |
| microSD, Wi-Fi, USB-C, 3 × HY2.0 ports (A/B/C) | ESP32-S3 | Connectivity and add-ons |

**Not built in — needs add-on units on the ports:**
- **Temperature/humidity → Unit ENV-IV** (SHT40 + BMP280, I2C): cold flat (S01: 15 °C), radiators off (S04), high humidity / mould risk (S03).
- **NFC key tracking → Unit RFID2** (WS1850S, 13.56 MHz, ISO 14443A/B, reads < 20 mm): tag on the backup key; tap on/off = key out/in. Matches Arbio's rule "a job stays open until the key is back".
- Optional: PIR motion unit (occupancy), smoke/air quality unit.

**Dashboard implication:** model `DeviceStatus` with optional sensor fields, because an add-on may not be attached. The UI must handle "sensor not available" gracefully.

**Privacy (needs a decision with mentors):** a listening device in a rental flat in DE/AT raises GDPR and booking-platform disclosure questions. Plan for: a hardware mute shown in the app, wake-word only, noise measured as dB levels only, and the §5.10 "what this device senses" page.

---

## 8. Build order (phases)

Ask the UI questions (§9) before each phase's screens.

1. **Foundation** — monorepo, Biome, Vitest, Next.js app, i18n setup (EN/DE/IT/FR), demo clock, data loaders, `resolveUnit()` with inheritance, `toGuestView()` allowlist + tests, Zod contracts, mock clients. App shell **matching the reference layout in §1.1**: sidebar with nav, recent conversations/cases, and the Light/Dark and language toggles at the bottom. Add design tokens (colours, radii, type scale) taken from the screenshot in a `theme` file. Add the mobile drawer or tab bar, whichever Yashveer picks.
2. **Home / My stay, Access & codes (with code-change alert), House guide (with amenity status), Settings (language).**
3. **Issues**: list, card with stage stepper, guest action buttons (mock write-back), report-a-problem flow with photo upload and emergency path.
4. **Requests**: late check-out, early check-in, extension, parking, items, pet, luggage, invoice.
5. **Notices for your building** + **Notification center**.
6. **History** timeline + `renderCaseMarkdown()` + writer API route.
7. **Placeholders**: Talk to Station (voice/chat incl. the voice language command), Station device panel, external notification channels, roadmap section.
8. **Polish**: empty/loading/error states, mobile-first checks at 375 px, accessibility (keyboard, contrast, screen-reader labels), lifecycle variants (pre-arrival / during stay / post-checkout).

**Definition of done for each phase:** typecheck + Biome clean, Vitest green, works at 375 px and desktop, all copy goes through i18n (no hard-coded strings), Yashveer has seen it and approved the look.

---

## 9. UI questions you must ask Yashveer (before building)

Ask in small batches, at the start of the phase where they matter. Show 2–3 quick options (sketch, description or a tiny prototype) instead of asking open questions.

**Before phase 1** (the reference in §1.1 already answers the layout; confirm the mapping)
1. Is the §1.1 mapping right? Should Home really be chat-first like the reference, or status-first with chat below?
2. Brand: "Arbio" wordmark only, or "Arbio Station"? Which font: the reference looks like a light neo-grotesk (e.g. Inter Tight / Geist / Neue Montreal — ask which). Monospace uppercase on primary buttons like Arbio's site?
3. Styling library: Tailwind + shadcn/ui OK?
4. Mobile: should the sidebar become a slide-out drawer, or a bottom tab bar with 4–5 items? Which items?
5. The reference is quite cool and businesslike, built for owners. Should the guest version stay exactly that, or get slightly warmer (an apartment photo, softer copy)?

**Before phase 2–3**
6. Home: what's above the fold? Hero photo of the apartment, or status-first?
7. Issue stage: horizontal stepper, vertical timeline, or progress ring + text?
8. How prominent should guest action buttons be — inline on the card, a sticky banner "We need your answer", or both?
9. Emergency button: always visible (e.g. in the header) or only inside "Report a problem"?
10. Photo upload: full-screen camera flow or a simple attachment picker?

**Before phase 4–7**
11. Requests: a separate tab, or merged with issues under one "Help" tab?
12. Notices: a banner on Home, a dedicated section, or both? Colour for severity?
13. How should "PLACEHOLDER / not connected yet" features look — hidden, greyed out with "Coming soon", or fully clickable with mock data?
14. Talk to Station: a full-screen voice screen, a floating button available everywhere, or both?
15. History: one combined timeline, or tabs per case?
16. Device panel: a card on Home or its own page?

Record every answer in `docs/ui-decisions.md` so the rest of the team can see them.

---

## 10. Guardrails

- Never show internal notes, backup codes, owner info or other guests' data (§3.1, enforced by tests).
- Guest copy is plain language, short and honest: always say **until when**. Arbio's rule is "never ask a guest to wait without telling them until when".
- Never promise money or dates that the ticket service hasn't confirmed; show them as "proposed" until confirmed.
- Every string through i18n; dates and times in `Europe/Berlin` / `Europe/Vienna` according to the unit's city.
- Keep the clients' interfaces stable; when something isn't connected, mock it — don't skip the UI.
- All data is fictional; do not call or email anyone from the data pack.
