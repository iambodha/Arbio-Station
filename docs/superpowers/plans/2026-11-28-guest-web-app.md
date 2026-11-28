# Arbio Station Guest Web App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A guest-facing web app (`apps/guest`) where an Arbio guest sees their stay, each issue's stage/owner/next moment, answers our questions in one tap, makes requests, reads the house guide and talks to Station — all on mock data, voice on Vibbodh's real runtime.

**Architecture:** Vite + React 19 SPA inside the existing pnpm workspace on branch `UI_for_users`. A pure `domain/` layer (data loaders, `resolveUnit`, `toGuestView`, stage mapping, stay maths, case Markdown) feeds typed `clients/` (mock implementations seeded with contract `Ticket`s). Screens consume only clients and domain view types. Tasks 1–4 are sequential (foundation); Tasks 5–10 run in parallel, each owning disjoint files; Task 11 integrates.

**Tech Stack:** TypeScript strict, React 19, react-router 7, Tailwind CSS v4 (`@tailwindcss/vite`), zod 4, lucide-react, Vitest (node env).

**Spec:** `docs/superpowers/specs/2026-11-28-guest-ui-design.md` (read it first; also `docs/ui-decisions.md`, `docs/brief.md`, mockups in `docs/reference/`).

## Global Constraints

- Node ≥ 24, pnpm. Deps go in the **root** `package.json`; only add `react-router`, `tailwindcss`, `@tailwindcss/vite`. No shadcn, no i18n library, no state library.
- Guest app dev server: port **5174**, `strictPort`. Proxy `/api` (incl. `ws: true`) → `http://127.0.0.1:3001`, rewriting the `Origin` header to `http://localhost:5173`.
- Colours only via ark tokens: lime `#DDF299` = "your turn" only; amber `#E0A030` = in progress; red `#E5484D` = safety/Emergency. No other hues.
- **No boxes:** no card backgrounds/shadows. Whitespace + 1px `--ark-divider` lines. Chat input = underlined line. Suggestions = dotted-underline text. Primary button = black pill, uppercase Monument Mono (`.ark-btn .ark-btn-primary .ark-btn-pill`); secondary = underlined text link.
- Fonts: Neue Haas Grotesk Display Pro (400/500), ABC Monument Grotesk Mono (400), served from `apps/guest/public/fonts/`.
- Every user-visible string goes through `t()`; all four locales `en`, `de`, `it`, `fr` present for every key.
- Dates/times formatted with `Intl` in the unit's city zone: `Europe/Berlin` or `Europe/Vienna`.
- "Now" is `now()` from `domain/clock.ts`, never `Date.now()` / `new Date()` in UI or domain code.
- Components never import `arbio_data` JSON directly; only `domain/data.ts` does, and only `toGuestView()` output reaches screens.
- Guest copy always says until when; unconfirmed money/dates labelled "proposed"; AI messages labelled "Station (AI)".
- Must work at 375 px and desktop, light and dark, keyboard focus visible (`.ark-focusable`), `prefers-reduced-motion` respected.
- Verification for every task: `pnpm typecheck` and `pnpm test` both pass.

## Review Focus

1. **Reservation ID that doesn't exist** (`/s/rsv-nope`) → entry screen with "We couldn't find that booking" — test in Task 2 (`loadStay` returns `null`) and Task 4 (route renders not-found).
2. **Unit missing a layer value** (e.g. no `wifiDetails`, no `technical.electrical`, sensor not attached) → section hides or says "Not available", never crashes — test in Task 2 (`resolveUnit` with nulls) and Task 10 (`DeviceStatus` with no `temperatureC`).
3. **Guest double-taps an action / answers an already-answered question** → second call is a no-op, no duplicate timeline event — test in Task 3 (`submitGuestAction` idempotent by `questionId`).
4. **Locale with a missing key** → falls back to English, never shows a raw key — test in Task 4 (`t()` fallback).
5. **Reload mid-demo** → answers, new cases and requests persist (localStorage) and a "Reset demo" in the switcher clears them — test in Task 3 (store round-trip through a fake `Storage`).

---

## File map

```
package.json                                   # Task 1: deps + "dev:guest" script
apps/guest/
  index.html                                   # Task 1
  vite.config.ts                               # Task 1 (proxy); Task 9 adds markdown middleware
  public/fonts/*                               # Task 1 (extracted)
  scripts/extract-fonts.ts                     # Task 1
  src/main.tsx, src/App.tsx                    # Task 4 (all routes registered up front)
  src/styles/ark.css                           # Task 1
  src/domain/types.ts                          # Task 2
  src/domain/clock.ts                          # Task 2
  src/domain/data.ts                           # Task 2
  src/domain/resolveUnit.ts (+.test.ts)        # Task 2
  src/domain/toGuestView.ts (+.test.ts)        # Task 2
  src/domain/stay.ts (+.test.ts)               # Task 2
  src/domain/stage.ts (+.test.ts)              # Task 3
  src/domain/codes.ts (+.test.ts)              # Task 3
  src/domain/caseMarkdown.ts (+.test.ts)       # Task 9
  src/clients/types.ts                         # Task 3
  src/clients/index.ts                         # Task 3
  src/clients/mock/store.ts (+.test.ts)        # Task 3
  src/clients/mock/seeds.ts                    # Task 3
  src/clients/mock/*.ts                        # Task 3 (tickets, requests, notices, history, device, upload, notifications)
  src/clients/voice.ts, src/clients/mock/voice.ts   # Task 10
  src/clients/useCaseStream.ts                 # Task 3
  src/i18n/i18n.ts (+.test.ts)                 # Task 4
  src/i18n/<area>.ts                           # Task 4 creates every area file with shell keys; owning task fills its own
  src/ui/*                                     # Task 4 (shared primitives)
  src/screens/<Screen>.tsx                     # Task 4 creates stubs; owning task replaces
```

i18n areas and owners: `shell` (4), `home` + `stay` (5), `issues` + `report` (6), `requests` (7), `guide` + `settings` + `more` (8), `notifications` + `history` (9), `station` + `device` (10).

---

### Task 1: Scaffold `apps/guest` with ark styling

**Files:**
- Modify: `package.json` (deps, script `"dev:guest": "vite --config apps/guest/vite.config.ts"`)
- Create: `apps/guest/index.html`, `apps/guest/vite.config.ts`, `apps/guest/scripts/extract-fonts.ts`, `apps/guest/public/fonts/` (generated), `apps/guest/src/styles/ark.css`, temporary `apps/guest/src/main.tsx` rendering "Arbio"

**Interfaces:**
- Produces: CSS variables `--ark-*` (light set on `:root`, dark set on `html[data-theme="dark"]`), plus `--ark-amber: #E0A030`, `--ark-red: #E5484D`; utility classes copied verbatim from `docs/reference/guest-reservation-page-mock.html`: `.ark-t-*` type scale, `.ark-btn*`, `.ark-focusable`, `.ark-eyebrow`; Tailwind v4 `@theme` mapping `--color-lime`, `--color-ink`, `--color-muted`, `--color-amber`, `--color-red`, `--font-display`, `--font-mono` to those vars.

- [ ] **Step 1:** `pnpm add react-router tailwindcss @tailwindcss/vite` at root. Add `dev:guest` script.
- [ ] **Step 2:** Write `scripts/extract-fonts.ts` (run with `node --import tsx`): read the mock HTML, pull the three `@font-face` data URLs, write `NeueHaasDisplay-400.ttf`, `NeueHaasDisplay-500.ttf`, `MonumentGroteskMono-400.woff2` to `public/fonts/`. Run it. Expected: three files, each > 20 KB.
- [ ] **Step 3:** Write `ark.css`: `@import "tailwindcss";`, `@font-face` rules pointing at `/fonts/…`, the token sets and utility classes from the mock (only the token, type-scale, button, focus, eyebrow, divider rules — not page-specific ones), `@theme` mapping, base `body` font = display, `@media (prefers-reduced-motion: reduce) { *{transition:none!important;animation:none!important} }`.
- [ ] **Step 4:** `vite.config.ts`: react plugin, tailwind plugin, alias `@arbio-station/contracts` (same as `apps/web/vite.config.ts`), port 5174 strict, `/api` proxy with `ws: true` and `configure: proxy => proxy.on('proxyReq', r => r.setHeader('origin','http://localhost:5173'))` (also on `proxyReqWs`).
- [ ] **Step 5:** Run `pnpm dev:guest`, open `http://127.0.0.1:5174`. Expected: "Arbio" in Neue Haas. Run `pnpm typecheck`. Expected: pass.
- [ ] **Step 6:** Commit `feat(guest): scaffold apps/guest with ark tokens and fonts`.

---

### Task 2: Domain — data, clock, `resolveUnit`, `toGuestView`, stay maths

**Files:**
- Create: `src/domain/types.ts`, `clock.ts`, `data.ts`, `resolveUnit.ts`, `resolveUnit.test.ts`, `toGuestView.ts`, `toGuestView.test.ts`, `stay.ts`, `stay.test.ts`

**Interfaces:**
- Produces (exact, later tasks rely on these):

```ts
// clock.ts
export function now(): Date;                       // from setNow() override, else VITE_DEMO_NOW, else 2026-11-28T10:00:00+01:00
export function setNow(iso: string | null): void;  // persists to localStorage 'arbio.demoNow'
// data.ts — raw JSON, typed loosely (Raw* = the JSON shapes)
export const raw: { units; properties; reservations; smartLocks; knowledge; conversations; situations };
export function findReservation(idOrExternalId: string): RawReservation | null;
// resolveUnit.ts
export type ResolvedUnit = { unit: RawUnit; property: RawLayer; building: RawLayer; city: RawLayer;
  timeZone: 'Europe/Berlin' | 'Europe/Vienna'; houseRules: RawHouseRules | null;
  checkInSteps: RawCheckInStep[];  /* property → building → unit, sorted by layer then order */
  wifi: { ssid: string; password: string; routerLocation: string | null } | null;
  technical: { heating?: string; boiler?: string; water?: string; electrical?: string };
  amenities: RawAmenity[]; };
export function resolveUnit(unitId: string): ResolvedUnit;   // throws Error('unit not found: <id>')
// types.ts (zod schemas + inferred types)
export type Locale = 'en' | 'de' | 'it' | 'fr';
export type Lifecycle = 'pre_arrival' | 'during_stay' | 'post_checkout';
export type GuestStayView = { reservationId: string; guestFirstName: string; locale: Locale;
  unitName: string; floor: number | null; city: string; timeZone: string;
  arrival: string; departure: string; checkInTime: string; checkOutTime: string;   // ISO dates, "HH:mm"
  guests: { adults: number; children: number; infants: number; pets: number };
  channel: string; lifecycle: Lifecycle; night: { current: number; total: number } | null;
  wifi: ResolvedUnit['wifi']; technical: ResolvedUnit['technical'];
  amenities: { id: string; name: string; location: string | null; status: 'operational'|'out_of_order'|'maintenance'|'not_available'|'to_be_replaced'; statusNote: string | null }[];
  houseRules: { checkOutInstructions: {name: string; description: string}[]; garbage: string | null; quietHours: string | null; smoking: string | null; pets: string | null; parties: string | null };
  checkInSteps: { id: string; order: number; name: string; layer: 'property'|'building'|'unit'; instructions: string[]; lockId: string | null }[];
  accessCodes: AccessCodeView[]; guideTips: { id: string; title: string; bodyMarkdown: string }[] };
export type AccessCodeView = { code: string; lockId: string; accessPoint: string; validFrom: string; validUntil: string; status: string };
// stay.ts
export function lifecycleOf(r: RawReservation, at: Date): Lifecycle;
export function nightOf(r: RawReservation, at: Date, timeZone: string): { current: number; total: number } | null;
// toGuestView.ts
export function toGuestView(reservationId: string, opts?: { unlockBackupKey?: boolean }): GuestStayView | null;  // null if unknown
```

- [ ] **Step 1: Failing tests** — `resolveUnit.test.ts`:
  - `resolveUnit('unt-a80ad179fd0b').houseRules?.checkOutTime === '11:00'` (inherited from property `prp-0efd576848a5`; unit's own `houseRules` is `null`).
  - its `checkInSteps.map(s => s.layer)` starts with `'property'` and contains `'building'` and `'unit'` (gate → house door → apartment door).
  - `timeZone` is `'Europe/Berlin'`; for a Hofgarten unit (`unt-a3bd2dc97b50`) it is `'Europe/Vienna'`.
  - `wifi.ssid === 'Lindenhof-31'`, `technical.electrical === 'Fuse box next to the entrance'`.
  - `expect(() => resolveUnit('unt-nope')).toThrow('unit not found')`.
  `stay.test.ts`: at `2026-11-28T10:00:00+01:00` Anna `rsv-3eeb36b503f1` → `lifecycleOf` = `during_stay`, `nightOf` = `{current:3,total:5}`; Owen `rsv-4008fed7aa7f` → `post_checkout`, `nightOf` = null; Daniel `rsv-198d6c3f0eda` → `pre_arrival`.
  `toGuestView.test.ts`:
  - `toGuestView('rsv-nope') === null`.
  - For every one of the 6 demo reservations: `JSON.stringify(view)` contains none of: the strings `operationalInfo`, `pointOfContacts`, `customFieldValues`, `notes`; any `name` from `people.json`; any guest name/email of a different reservation; the Studio 11 backup key box code (read it from `unt-04d1cfc2733a` `operationalInfo.notes` in the test with a regex for a 4–6 digit code).
  - Daniel's view has no step whose access method type was `key_box`; with `{unlockBackupKey:true}` it has one.
  - Anna's `accessCodes` has code `446749` with `validUntil` `2026-12-01T11:00:00+01:00`.
- [ ] **Step 2:** `pnpm test apps/guest` → FAIL (modules missing).
- [ ] **Step 3:** Implement. `resolveUnit`: walk `unit.parent` → building by `pmsId`, its `parent` → property, its `parent` → city; for each field take the first non-null of unit → building → property → city; concat `accessInfo.checkInSteps` from property, building, unit. City zone: Vienna if city `profile`/name says Vienna or `pmsId` starts `7002`, else Berlin. `toGuestView` builds the view **only by picking allowlisted fields** (never spread raw objects); knowledge tips = `status==='published' && aiEligible && tags.includes('guest-faq')` linked to unit, property or city `resourceId`.
- [ ] **Step 4:** `pnpm test apps/guest` → PASS. `pnpm typecheck` → PASS.
- [ ] **Step 5:** Commit `feat(guest): domain layer with inheritance and guest allowlist`.

---

### Task 3: Stage mapping, seeds, mock clients, code changes

**Files:**
- Create: `src/domain/stage.ts` (+test), `src/domain/codes.ts` (+test), `src/clients/types.ts`, `src/clients/index.ts`, `src/clients/useCaseStream.ts`, `src/clients/mock/store.ts` (+test), `src/clients/mock/seeds.ts`, `src/clients/mock/{tickets,requests,notices,history,device,upload,notifications}.ts`

**Interfaces:**
- Consumes: `Ticket`, `TicketStatus`, `ticketSchema` from `@arbio-station/contracts` (`packages/contracts/src/cases.ts`); `now()`, `toGuestView`, `GuestStayView` from Task 2.
- Produces:

```ts
// stage.ts
export type GuestStage = 'reported'|'understood'|'in_progress'|'scheduled'|'on_the_way'|'fixed_pending_confirmation'|'resolved'|'waiting_on_you';
export const STAGE_ORDER: Exclude<GuestStage,'waiting_on_you'>[];
export function mapTicketToGuestStage(t: Ticket): GuestStage;   // table in spec §6; on_the_way if latest guestVisible event text starts with '[on_the_way]'
// clients/types.ts
export type GuestQuestion = { id: string; kind: 'allow_entry'|'confirm_fixed'|'accept_move'|'accept_compensation'|'pick_slot'|'pay';
  prompt: string; detail?: string; options: { id: string; label: string; primary?: boolean }[];
  proposed: boolean; answeredOptionId?: string; answeredAt?: string };
export type GuestCaseView = { id: string; reservationId: string; title: string; category: CaseCategory; stage: GuestStage;
  ownerLabel: string; nextMoment: { text: string; at?: string } | null; createdAt: string; updatedAt: string;
  updates: { at: string; text: string }[]; photos: UploadRef[]; question: GuestQuestion | null; urgent: boolean };
export type GuestAction = { questionId: string; optionId: string; note?: string; window?: { from: string; to: string } };
export type NewCaseInput = { reservationId: string; category: CaseCategory; description: string; photos: UploadRef[]; urgency: 'emergency'|'urgent'|'today'|'can_wait'; selfFixTried: string[] };
export type UploadRef = { id: string; url: string; kind: 'image'|'video'; name: string };
export type Notice = { id: string; scope: 'unit'|'building'|'property'|'city'; severity: 'info'|'disruption'|'safety';
  title: string; whatToDo: string; startsAt: string; expectedEnd: string | null; updatedAt: string };
export type StayRequestKind = 'late_checkout'|'early_checkin'|'extend'|'parking'|'item'|'pet'|'luggage'|'invoice'|'change_booking';
export type StayRequest = { id: string; reservationId: string; kind: StayRequestKind; title: string;
  status: 'draft'|'requested'|'available'|'unavailable'|'awaiting_payment'|'confirmed'|'declined';
  price: { amount: number; currency: 'EUR'; proposed: boolean } | null; detail: string; payload: Record<string, unknown>; updatedAt: string };
export type HistoryEntry = { id: string; at: string; type: 'issue'|'request'|'decision'|'notice'|'code'|'conversation'|'photo'; title: string; detail?: string; link?: string };
export type AppNotification = { id: string; at: string; title: string; body: string; link: string; read: boolean; kind: 'stage'|'action'|'notice'|'code'|'reply' };
export type DeviceStatus = { online: boolean; micMuted: boolean; lastSeenAt: string; temperatureC?: number; humidityPct?: number;
  loudnessDb?: number; quietHours: { from: '22:00'; to: '07:00' }; backupKey?: { state: 'in_place'|'taken'|'returned'; at: string } };
export interface TicketServiceClient { listCases(reservationId: string): Promise<GuestCaseView[]>; getCase(caseId: string): Promise<GuestCaseView | null>;
  submitGuestAction(caseId: string, action: GuestAction): Promise<GuestCaseView>; createCase(input: NewCaseInput): Promise<GuestCaseView>;
  reopenCase(caseId: string, note: string): Promise<GuestCaseView>; }
export interface RequestsClient { list(reservationId: string): Promise<StayRequest[]>; create(reservationId: string, kind: StayRequestKind, payload: Record<string, unknown>): Promise<StayRequest>; respond(requestId: string, response: 'accept'|'decline'|'pay'): Promise<StayRequest>; }
export interface NoticesClient { listForReservation(reservationId: string): Promise<Notice[]>; }
export interface HistoryClient { list(reservationId: string): Promise<HistoryEntry[]>; }
export interface DeviceClient { getStatus(unitId: string): Promise<DeviceStatus | null>; }   // null = no device in this unit
export interface UploadClient { upload(file: File): Promise<UploadRef>; }
export interface NotificationClient { list(reservationId: string): Promise<AppNotification[]>; markRead(id: string): Promise<void>; subscribe(cb: () => void): () => void; }
// clients/index.ts
export const clients: { tickets: TicketServiceClient; requests: RequestsClient; notices: NoticesClient; history: HistoryClient; device: DeviceClient; upload: UploadClient; notifications: NotificationClient };
export function resetDemo(): void;   // clears 'arbio.*' localStorage keys, reseeds
// useCaseStream.ts
export function useCaseStream(reservationId: string): { cases: GuestCaseView[]; loading: boolean; error: Error | null; refresh(): void };  // polls every 5000 ms
// codes.ts
export type CodeChange = { lockId: string; accessPoint: string; at: string; newCode: string | null; kind: 'starts'|'ends'|'changes' };
export function upcomingCodeChanges(codes: AccessCodeView[], at: Date, withinHours?: number /*24*/): CodeChange[];
// mock/store.ts
export function createStore<T>(key: string, seed: () => T, storage?: Pick<Storage,'getItem'|'setItem'|'removeItem'>): { get(): T; set(v: T): void; reset(): void };
```

Mock tickets store **contract `Ticket`s** (validated with `ticketSchema.parse` at seed time) plus a side map `questions: Record<ticketId, GuestQuestion>`; `GuestCaseView` is derived (stage via `mapTicketToGuestStage`, updates = `timeline.filter(e => e.guestVisible)`, `ownerLabel` from `team`: maintenance → "Our maintenance team", cleaning → "Our cleaning partner", guest-support → "Arbio guest team", local-ops → "Our local team", vendor → "A technician we work with"). `submitGuestAction` sets `answeredOptionId`, appends a guest-visible timeline event, updates `status`/`waitingOn` (allow_entry accept → `waiting`+`vendor`; confirm_fixed yes → `closed`; confirm_fixed no → `in-progress` + event "Reopened by guest"). Every action also pushes a `HistoryEntry` and an `AppNotification`. Every write calls the optional hook `onCaseEvent(caseId)` exported from `mock/tickets.ts` (Task 9 wires the Markdown writer to it).

Seeds (`seeds.ts`, one exported `SEEDS` object, each tied to the spec §6 seed list and situation): Anna heating ticket (`team: maintenance`, `status: waiting`, `waitingOn: guest`, `guestStatus`: "A technician can come today at 16:00 (weekend surcharge, we pay) or Monday 08:00.", question `allow_entry` with options Today 16:00 [primary] / Monday 08:00 / I'll be home / Don't enter, timeline from S01 incl. 09:04 heater message); Daniel lock-battery notice-style ticket (`guestStatus`: "We'll change the door lock battery before you arrive."); Carlos washer (out_of_order) + cleanliness + garage-remote tickets; Owen compensation ticket with `accept_compensation` question (`proposed: true`). Requests: Arjun `extend` to 2026-12-07 `requested` with invoice to "Fennwick & Doyle"; Laura `item` cot + high chair, `parking` `awaiting_payment`. Notices: Lindenhof front building heating ("back Monday 30 Nov", disruption); Kanalblick fiber outage 12047 (expected end 28 Nov 13:00, disruption). Device: Lindenhof Loft 31 online, 15 °C, 58 %, backup key in place; Studio 11 key taken 23:52 if clock ≥ 28 Nov 23:52; other units `null`. Invented Carlos codes: house door `"2611"` valid to `2026-11-30T23:59:59+01:00`, December `"0112"` from `2026-12-01T00:00:00+01:00` (comment: invented, S05).

Demo presets (exported from `seeds.ts`, used by Task 4's switcher): `DEMO_PRESETS: { label: string; reservationId: string; now: string }[]` = Anna 28 Nov 10:00; Daniel 28 Nov 18:30; Carlos 28 Nov 15:50; Carlos 30 Nov 20:00; Arjun 28 Nov 12:00; Laura 28 Nov 11:00 (IT); Owen 28 Nov 15:00.

- [ ] **Step 1: Failing tests** — `stage.test.ts`: one assertion per spec §6 table row, incl. `waiting`+`guest` → `waiting_on_you`, `waiting`+`vendor` with `dueBy` → `scheduled`, without → `in_progress`, `resolved` → `fixed_pending_confirmation`, `closed` → `resolved`, and the `[on_the_way]` event rule. `codes.test.ts`: Carlos codes at `2026-11-30T20:00+01:00` → one change, `kind:'changes'`, `at` `2026-12-01T00:00:00+01:00`, `newCode '0112'`; at `2026-11-28T15:50+01:00` → `[]`. `store.test.ts` with an in-memory fake Storage: set → new store with same key reads it back; `reset()` restores seed. Tickets mock (`mock/tickets.test.ts`): answering Anna's question twice with the same `questionId` leaves exactly one new timeline event (Review Focus 3); answering "Today 16:00" moves stage to `scheduled`; all seed tickets pass `ticketSchema.parse`.
- [ ] **Step 2:** `pnpm test apps/guest` → FAIL.
- [ ] **Step 3:** Implement per Interfaces. Mock latency: `await new Promise(r => setTimeout(r, 250))` per call (`// ponytail: fake latency so loading states are visible`). Each mock file starts with `// TODO(connect): <owner>` (tickets/requests/notices/history → Myron; device → Ivan; notifications → Web Push later; upload → S3 later).
- [ ] **Step 4:** `pnpm test apps/guest` → PASS; `pnpm typecheck` → PASS.
- [ ] **Step 5:** Commit `feat(guest): stage mapping, contract-ticket seeds and mock clients`.

---

### Task 4: i18n, app shell, routing, entry screen, demo switcher

**Files:**
- Create: `src/i18n/i18n.ts` (+test), `src/i18n/{shell,home,stay,issues,report,requests,guide,settings,more,notifications,history,station,device}.ts`, `src/ui/{Shell,Sidebar,BottomTabs,TopBar,Button,TextLink,ChatLine,AnswerBlock,StageList,StatusDot,DemoTag,Divider,Sheet,EmptyState,ErrorState,Loading,DemoSwitcher}.tsx`, `src/StayContext.tsx`, `src/App.tsx`, `src/main.tsx`, `src/screens/{Entry,Home,Issues,IssueDetail,ReportProblem,Emergency,Requests,Guide,More,Stay,History,Station,Device,Settings,Roadmap,NotFound}.tsx` (stubs except Entry, NotFound)

**Interfaces:**
- Consumes: Task 2 `toGuestView`, `now`, `setNow`; Task 3 `clients`, `resetDemo`, `DEMO_PRESETS`.
- Produces:

```ts
// i18n.ts
export type Messages = Record<string, string>;                       // flat keys, '{name}' placeholders
export type AreaMessages = Record<Locale, Messages>;
export function t(key: string, vars?: Record<string, string | number>): string;   // falls back to en, then returns key only in dev with console.warn
export function useT(): typeof t;                                    // re-renders on locale change
export function setLocale(l: Locale): void;                          // persists 'arbio.locale.<reservationId>', sets <html lang>
export function getLocale(): Locale;
export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions, timeZone: string): string;
// each area file: export default { en: {...}, de: {...}, it: {...}, fr: {...} } satisfies AreaMessages; keys prefixed '<area>.'
// StayContext.tsx
export function useStay(): { stay: GuestStayView; reservationId: string };   // provided by Shell for /s/:reservationId/*
// ui
export function AnswerBlock(p: { question: GuestQuestion; onAnswer(optionId: string): void; variant: 'pill' | 'block' }): JSX.Element;  // lime; pill = Home, block = issue
export function StageList(p: { stage: GuestStage; updates: GuestCaseView['updates']; question?: GuestQuestion | null; onAnswer?(optionId: string): void }): JSX.Element; // design "V"
export function ChatLine(p: { placeholder: string; onSubmit(text: string): void; onPhoto?(): void; onMic?(): void; suggestions?: { label: string; onClick(): void }[] }): JSX.Element;
export function DemoTag(): JSX.Element;   // small grey "Demo"
export function Sheet(p: { open: boolean; onClose(): void; title: string; children: React.ReactNode }): JSX.Element;
```

Routes (all registered in `App.tsx` now): `/` Entry · `/s/:reservationId` Shell with children `''` Home, `issues`, `issues/new`, `issues/:caseId`, `emergency`, `requests`, `guide`, `more`, `stay`, `history`, `station`, `device`, `settings`, `roadmap`; `*` NotFound. Unknown reservation inside `/s/` → NotFound with link back to `/` (Review Focus 1).

Shell layout per spec §4: desktop ≥ 640 px text-only sidebar (Arbio wordmark; Home, Issues [amber dot if any open case not resolved], Requests, Guide, More; footer: bell with unread count opening a `Sheet` (content filled by Task 9 via `screens/NotificationsPanel.tsx` stub), Emergency in red, theme toggle light/dark/system on `html[data-theme]`, language EN/DE/IT/FR); centred main column `max-w-[600px]`. Mobile: top bar (wordmark, red SOS → `emergency`, bell) and bottom tabs Home/Issues/Requests/Guide/More with lime pill on active. DemoSwitcher: visible with `?demo=1` or Ctrl/Cmd+Shift+D; lists `DEMO_PRESETS`, choosing one calls `setNow(preset.now)` then navigates to `/s/<id>`; has "Reset demo" → `resetDemo()`.

- [ ] **Step 1: Failing test** `i18n.test.ts`: every area file has identical key sets across `en/de/it/fr`; `t('shell.nav.home')` in `de` returns German; a key present only in `en` returns the English text in `it` (Review Focus 4); `{name}` substitution works.
- [ ] **Step 2:** `pnpm test apps/guest` → FAIL.
- [ ] **Step 3:** Implement i18n, contexts, ui primitives, shell, Entry (input accepts `rsv-…` or `externalId`; error copy "We couldn't find that booking. Check the reference in your confirmation email."), NotFound, stubs (each stub renders its screen title via `t('<area>.title')`).
- [ ] **Step 4:** `pnpm test apps/guest` + `pnpm typecheck` → PASS. Manually: `/?demo=1` → pick Anna → shell renders at 375 px (bottom tabs) and 1280 px (sidebar); theme and language toggles work.
- [ ] **Step 5:** Commit `feat(guest): i18n, shell, routing and demo switcher`.

---

> **Tasks 5–10 run in parallel after Task 4**, each in its own worktree. Each task edits **only** the files listed under it plus its own i18n area files. Do not edit shared `ui/` primitives; if one is missing a prop, add a local wrapper in your screen file and note it in the commit message for Task 11.

### Task 5: Home + Stay & access + code-change alert

**Files:** `src/screens/Home.tsx`, `src/screens/Stay.tsx`, `src/screens/home/*`, `src/i18n/home.ts`, `src/i18n/stay.ts`, test `src/screens/home/homeSlot.test.ts`

**Interfaces:** Consumes `useStay`, `useCaseStream`, `clients.notices`, `clients.requests`, `upcomingCodeChanges`, `AnswerBlock`, `ChatLine`, `formatDate`. Produces `export function homeSlot(cases: GuestCaseView[], notices: Notice[]): { kind: 'answer'; caseId: string; question: GuestQuestion } | { kind: 'stage'; caseId: string; text: string } | { kind: 'notice'; notice: Notice } | null` in `screens/home/homeSlot.ts`.

- [ ] **Step 1: Failing test** `homeSlot.test.ts`: a case with an unanswered question wins over everything; else the most recently updated non-resolved case → `kind:'stage'`; else the most severe active notice (safety > disruption > info); else `null`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Home per spec §4/§5: greeting by time of day in unit zone (`home.greeting.morning|afternoon|evening` with `{name}`); subtitle by lifecycle (`during_stay`: "Night {n} of {total} at {unit} · Door code & Wi-Fi" link to `stay`; `pre_arrival`: "Arriving {date} · How to get in"; `post_checkout`: "Thanks for staying at {unit}"); slot from `homeSlot` (answer → `AnswerBlock variant="pill"`, answering calls `clients.tickets.submitGuestAction`); code-change line if `upcomingCodeChanges` non-empty (amber dot, "Your {door} code changes {when}. New code: ••••", tap to reveal); `ChatLine` → navigates to `station?q=<text>`; 📷 → `issues/new`; 🎙 → `station?voice=1`; 3 context chips (during stay: "The heating isn't working" only if no open heating case, "Can I check out late?" → `requests?kind=late_checkout`, "Where's the fuse box?" → `guide#technical`, "Extend my stay" → `requests?kind=extend`; pre-arrival and post-checkout get their own 3). Stay page: facts list, check-in steps in order with codes and validity windows ("Valid until Tue 1 Dec, 11:00"), copy buttons (`navigator.clipboard`), code-change alert at top.
- [ ] **Step 4:** Tests + typecheck PASS; check Anna, Daniel, Carlos 30 Nov 20:00, Owen at 375 px.
- [ ] **Step 5:** Commit `feat(guest): home and stay & access`.

### Task 6: Issues, issue detail, report flow, emergency

**Files:** `src/screens/{Issues,IssueDetail,ReportProblem,Emergency}.tsx`, `src/screens/issues/*`, `src/i18n/{issues,report}.ts`, test `src/screens/issues/selfFix.test.ts`

**Interfaces:** Consumes `useCaseStream`, `clients.tickets`, `clients.upload`, `clients.notices`, `StageList`, `AnswerBlock`, `useStay`. Produces `export function selfFixSteps(category: CaseCategory, stay: GuestStayView): { id: string; text: string }[]` in `screens/issues/selfFix.ts`.

- [ ] **Step 1: Failing test** `selfFix.test.ts`: Anna + `internet-tv` → a step containing "Gallery, on the floor next to the stairs"; Anna + `electricity` → a step containing "Fuse box next to the entrance"; a stay with `wifi: null` + `internet-tv` → no router step (Review Focus 2); `heating-hot-water` → includes the boiler reset step and the electric heater location when present in amenities.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Issues: Open/Resolved toggle, notices list on top (amber/red dot, scope, "until {expectedEnd}" or "No end time yet — we'll update you by {updatedAt+2h}"), rows (dot, title, next moment), "Report a problem" link. Detail: title, `ownerLabel`, `StageList` with the lime `AnswerBlock variant="block"` under the current stage, photos, actions per `question.kind` (allow_entry shows a time-window picker `<input type="time">` pair when "Other time" chosen; confirm_fixed "Yes, it's fixed" / "Still not working" → `reopenCase`; accept_move shows downgrade text from `question.detail`; compensation/pay show "proposed" amounts). Report: steps per spec §5 with category grid (lucide icons), self-fix cards + "Did that fix it?" (Yes → no case, thank-you; No → continue), photos `<input type="file" accept="image/*,video/*" capture="environment" multiple>` with thumbnails and remove, urgency radio, submit → `createCase` → navigate to the new case. Emergency: red header, steps for gas / flooding / fire / locked inside / medical, a full-width `<a href="tel:112">Call 112</a>`, then "Tell Arbio" → `createCase` with `urgency:'emergency'`.
- [ ] **Step 4:** Tests + typecheck PASS; walk Anna: Home → answer → Issue shows `scheduled`; report an internet issue with a photo at 375 px.
- [ ] **Step 5:** Commit `feat(guest): issues, report flow and emergency`.

### Task 7: Requests

**Files:** `src/screens/Requests.tsx`, `src/screens/requests/*`, `src/i18n/requests.ts`, test `src/screens/requests/catalog.test.ts`

**Interfaces:** Consumes `clients.requests`, `useStay`. Produces `export const REQUEST_CATALOG: { kind: StayRequestKind; price: { amount: number } | null; showWhen: (s: GuestStayView) => boolean }[]` and `export function parkingInstructionsVisible(r: StayRequest): boolean` in `screens/requests/catalog.ts`.

- [ ] **Step 1: Failing test** `catalog.test.ts`: `parkingInstructionsVisible` is `false` for `requested`/`awaiting_payment` and `true` only for `confirmed`; post-checkout stay shows only `invoice` and `change_booking`; prices: late checkout 30, early check-in 30 (Arbio's page values, `proposed: true`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement the list in Arbio's "Upgrade Your Stay" style (rows on dividers: name, price, status, action). Forms inline under the row: late checkout (1 h / 2 h, "Subject to the cleaning schedule. We'll answer today."), early check-in, extend (`<input type="date">` → mock answers: Arjun 7 Dec → `unavailable` + alternative "Hofgarten Top 12, desk + fibre" offer, others `available`), parking (hold → `awaiting_payment` → Pay (DemoTag) → `confirmed` → instructions appear), items (cot, high chair, towels, bedding steppers), pet (shows the unit's pet rule; Lindenhof → declined politely with the rule), luggage drop, invoice details (company, address, VAT ID), change/cancel → link "Change it on {channel}". `?kind=` query opens that row.
- [ ] **Step 4:** Tests + typecheck PASS; Laura in IT at 375 px. **Step 5:** Commit `feat(guest): requests`.

### Task 8: House guide, settings, more, roadmap

**Files:** `src/screens/{Guide,Settings,More,Roadmap}.tsx`, `src/screens/guide/*`, `src/i18n/{guide,settings,more}.ts`, test `src/screens/guide/search.test.ts`

**Interfaces:** Consumes `useStay`, `setLocale`, `getLocale`. Produces `export function searchGuide(sections: GuideSection[], q: string): GuideSection[]` and `type GuideSection = { id: string; title: string; body: string[] }` in `screens/guide/search.ts`.

- [ ] **Step 1: Failing test** `search.test.ts`: `"fuse"` finds the technical section for Anna; case-insensitive; empty query returns all; a query with no match returns `[]` (screen shows "Nothing found. Ask Station instead." with link).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Guide sections with anchors (`#rules`, `#wifi`, `#technical`, `#amenities`, `#checkout`, `#tips`); amenities list with status dot and honest label ("Out of order — {statusNote}" for Carlos's washer); tips render `bodyMarkdown` as plain paragraphs/lists (split on blank lines and `- `; no markdown library); each section has "Ask Station about this" → `station?q=<section title>`. Settings: language (calls `setLocale`), notification channels (in-app on; SMS/WhatsApp/email toggles with DemoTag), contact details (email/phone fields saved to localStorage), larger text / high contrast / reduced motion (set `data-*` attributes on `<html>` that `ark.css` handles — add those three CSS rules in `src/screens/settings/a11y.css` imported by Settings), co-guests (DemoTag), link to `device` ("What the Station device senses"). More: links to Stay & access, History, Station device, Settings, Coming next. Roadmap: the six items from brief §5.12.
- [ ] **Step 4:** Tests + typecheck PASS. **Step 5:** Commit `feat(guest): guide, settings, more and roadmap`.

### Task 9: Notifications, history, case Markdown

**Files:** `src/screens/{History,NotificationsPanel}.tsx`, `src/i18n/{notifications,history}.ts`, `src/domain/caseMarkdown.ts` (+test, snapshot), `src/clients/mock/markdownHook.ts`, modify `apps/guest/vite.config.ts` (add middleware plugin only)

**Interfaces:** Consumes `clients.notifications`, `clients.history`, `onCaseEvent` hook from `mock/tickets.ts`, `Ticket`. Produces `export function renderCaseMarkdown(t: Ticket, ctx: { reservationId: string; unitId: string; guestStage: GuestStage; language: Locale; quotes: string[]; photos: UploadRef[]; decisions: { at: string; text: string }[] }): string`.

- [ ] **Step 1: Failing test** `caseMarkdown.test.ts`: Anna's seed ticket renders front-matter with `caseId`, `reservationId: rsv-3eeb36b503f1`, `unitId: unt-a80ad179fd0b`, `guestStage: waiting_on_you`, all brief §5.8 headings in order, a `| Time | Source | Event |` table with one row per timeline event; `toMatchSnapshot()`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement `renderCaseMarkdown` (pure, template from brief §5.8; urgency P0→urgent, P1→high, P2→medium, P3→low; "Suggested next step" = "_Playbook not connected yet._"). Vite plugin `caseMarkdownWriter()` in `vite.config.ts`: `configureServer` middleware for `POST /guest-api/cases/:caseId/markdown` with JSON `{ reservationId, markdown }`, validate ids with `/^[a-z]{3}-[0-9a-f]{12}$|^case-[\w-]{1,40}$/`, write `docs/cases/<reservationId>/<caseId>.md` under repo root (reject path traversal), respond 204. `markdownHook.ts` registers on `onCaseEvent` and `fetch`es it (errors swallowed). NotificationsPanel: list in the Sheet from Task 4, unread bold, tap → `markRead` + navigate to `link`. History: filter chips Issues/Requests/Codes/Notices/Conversations, chronological (newest first), seeded with Anna's conversation summary from `conversations.json` (guest-visible messages only).
- [ ] **Step 4:** Tests + typecheck PASS; answer Anna's question in the browser → `docs/cases/rsv-3eeb36b503f1/<id>.md` updates. **Step 5:** Commit `feat(guest): notifications, history and staff case markdown`.

### Task 10: Talk to Station (voice) + Station device

**Files:** `src/screens/{Station,Device}.tsx`, `src/screens/station/*`, `src/clients/voice.ts`, `src/clients/mock/voice.ts`, `src/i18n/{station,device}.ts`, test `src/screens/station/commands.test.ts`

**Interfaces:** Consumes `setLocale`, `clients.device`, `clients.upload`, Vibbodh's `apps/web/src/lib/wsClient.ts`, `apps/web/src/media/microphoneCapture.ts`, `apps/web/src/media/playback.ts`, `ServerEvent`/`ClientCommand`/`SessionCreated` from `@arbio-station/contracts` (read those files first). Produces:

```ts
export type ChatMessage = { id: string; from: 'guest' | 'station' | 'human' | 'system'; author?: string; text: string; at: string; photo?: UploadRef; final: boolean };
export interface VoiceClient { start(opts: { locale: Locale; unitId: string }): Promise<void>; stop(): Promise<void>; sendText(text: string): void;
  startTalking(): void; stopTalking(): void; onMessage(cb: (m: ChatMessage) => void): () => void; readonly live: boolean; }
export function createVoiceClient(): VoiceClient;   // RealVoiceClient if POST /api/sessions succeeds, else MockVoiceClient
export function parseLocaleCommand(text: string): Locale | null;   // in commands.ts
```

- [ ] **Step 1: Failing test** `commands.test.ts`: `"Station, switch to Italian"` → `'it'`; `"auf Deutsch bitte"` → `'de'`; `"passe en français"` → `'fr'`; `"switch to English"` → `'en'`; `"the heating is broken"` → `null`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Real client: `POST /api/sessions {language, humanLanguage:'de', transport:'local'}` (map `it` → `en` until Vibbodh adds `it`; send `unitId` in the body too — ignored until he supports it), connect with his `wsClient` using `tokens.guest`, push-to-talk with his mic capture, play audio with his playback; map `snapshot.transcript` items to `ChatMessage` (`role:'arbio-station'` → `station` "Station (AI)", `role:'human'` → `human` with author "Arbio guest team"). Show the `links.human` URL in the DemoSwitcher area (console + small copy link only when `?demo=1`) so a teammate can join as "Lena". Mock client: scripted replies for Anna (heater location, technician time, "I'll connect you with a person" → after 3 s a `human` message "Lena from the guest team has joined"). Station screen: full-height thread, "Station (AI)" vs human labels, ChatLine with 📷 (attach via `clients.upload`) and 🎙 (hold to talk; keyboard: Space while focused), `?q=` prefill sends on load, `?voice=1` starts talking UI; every guest text goes through `parseLocaleCommand` first → `setLocale` + system message "Language switched to Italiano". Banner "Demo voice" (DemoTag) when `!live`. Device screen: online/mic muted/last seen, temperature with comfort copy (< 18 °C: "{t} °C — below comfort range; we've been notified"), humidity, loudness dB with quiet-hours nudge after 22:00, backup key state, "What this device does and doesn't record" list; `getStatus` → `null` shows "There's no Station device in this apartment." (Review Focus 2).
- [ ] **Step 4:** Tests + typecheck PASS; with server running (`pnpm dev:server`) and keys present, a voice session starts; with the server stopped, the mock answers. **Step 5:** Commit `feat(guest): talk to station and device panel`.

---

### Task 11: Integrate, polish, verify

**Files:** any `apps/guest` file (merge fixes only), `docs/ui-decisions.md` (append changes, if any)

- [ ] **Step 1:** Merge the six worktree branches into `UI_for_users` in order 5→10; resolve conflicts (expected: none outside `vite.config.ts`).
- [ ] **Step 2:** `pnpm typecheck && pnpm test` → PASS (also Vibbodh's existing tests).
- [ ] **Step 3:** Walk every preset in `DEMO_PRESETS` at 375 px and 1280 px, light and dark, in its locale: no raw i18n keys, no crowded screens, lime only on "your turn", every empty/loading/error state reads as direction ("No open issues. Something wrong? Report a problem."). Keyboard-only pass on Home → answer → Issue.
- [ ] **Step 4:** Write `apps/guest/README.md` (how to run: `pnpm dev:server` + `pnpm dev:guest`, `?demo=1`, presets, voice fallback, what's mocked and who connects it).
- [ ] **Step 5:** Commit `chore(guest): integrate and polish`; push.
