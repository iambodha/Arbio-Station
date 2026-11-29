# Guest requests

Guests ask for things in the guest app (Requests tab). Station checks each request against the real data right away, tells the guest honestly what it sees, and puts one plain decision card in front of the team. A person confirms; Station does the rest (moves the cleaning, puts the job in the plan, tells the guest). The playbook problems this fixes: requests get lost when the wrong team is asked (HOW_WE_WORK §5), and the cleaning does not move with the check-out (§1, §3).

## The flow

1. **The guest picks a tile** (only what makes sense for the stay: nothing after departure, no early check-in once in house, extra cleaning only if a day between arrival and departure is left) and answers one small picker.
2. **Instant answer.** `POST /guest/intents` runs the same feasibility check the planner uses (`checkGuestRequest`) and returns it as template text in the guest's language:
   - "Looks possible: check-out at 13:00. Arbio confirms shortly."
   - "Not at 13:00: a new guest arrives at 15:00. Check-out until 12:00 works." with a button **Ask for 12:00 instead**.
   - Where Arbio may charge: "If there is a fee, Arbio tells you before confirming." No prices, no payment UI.
3. **One ticket per request** (category `stay_change`, `item_request`, `parking` or `cleaning`; owner Guest Communication) with one decision card in ops: headline, why, based on, options.
4. **Live status** for the guest: Received → Checking → Confirmed / Not possible (with the reason) / Done, one timeline per request, a status line on Home, an in-app notice and a bell entry when it changes.
5. **Learning.** Every decision on a card is observed. After 3 unchanged confirmations (≥ 90 %) of an action type the Learning page shows "You approved 3 of 3 late check-outs unchanged. Let Station approve feasible late check-outs on its own?". A lead decides. After a promotion Station approves feasible requests of that kind without a card; anything that does not fit still comes to a person (the policy re-checks feasibility every time).

## The catalog

| Group | Request | Guest picks | Station checks (agent step) | Card (example) | Human step | Owner |
|---|---|---|---|---|---|---|
| Your stay | Late check-out | 12:00 / 13:00 / 14:00 / later | Next arrival that day, cleaning start and duration (`assessLateCheckout`). | "Approve late check-out until {time} for {guest}: no new guest arrives {day}; the cleaning moves to {time}" · "Offer Anna check-out until 12:00 instead of 13:00: a new guest arrives on Tue 1 Dec at 15:00" · "Decline the late check-out for Markus: a new guest arrives today at 15:00" | One tap. The approval records the change, **moves the departure cleaning** (`planCleaningForReservationChange` → `RecordJobChange`) and the guest's check-out time in `GET /guest/stay`. | Guest Communication |
| Your stay | Early check-in (before arrival only) | 3 times before check-in, or another time | When the departure cleaning before is done (`assessArrivalReadiness`). | "Approve early check-in at {time} for {guest}: the flat is clean by {ready} today" · "Offer Emma check-in at 14:45 instead of 12:00: the flat is clean at 14:45" | One tap; the check-in time in `/guest/stay` follows. Not settled in the playbook whether it is paid, so the fee note shows. | Guest Communication |
| Your stay | Stay longer | 1–7 nights | Other bookings in the flat until the new departure; else a free Arbio flat nearby. | "Extend Sarah's stay to 1 Dec: nobody is booked in Lindenhof Balcony 21 until then" · "Decline the extension: Lindenhof Loft 31 is booked from Tue 1 Dec; offer Lindenhof Balcony 21 for the extra night" | One tap; the departure cleaning moves to the new last day. A new booking in another flat is made by hand (the old departure cleaning removed). `extend_stay` is human_only when the flat is booked. | Guest Communication |
| Things for the flat | Baby cot, high chair, extra towels, extra bedding | nothing more | The flat's equipment list (`units.json`, operational items; a travel cot counts as a baby cot). | "Tell Anna where the travel cot is in Lindenhof Loft 31" (alternative: bring one) · "Bring extra bedding to Lindenhof Loft 31 before 18:00 today" | One tap opens the cleaning-partner task (Guest Communication owns it, due 18:00) and the `deliver_item` job in the plan. The task is marked done when it is there → the guest sees Done. | Guest Communication (cleaning partner does it) |
| Things for the flat | Something else | free text (≤ 300 in the app) | Nothing to check: the words are free text. | "Check what Anna needs in Lindenhof Loft 31 and whether the cleaning partner can bring it" | A person reads the guest's words (a redacted internal note on the ticket, never in a proposal or the guest view) and brings it with a job or answers. | Guest Communication |
| Services | Extra cleaning | a day between arrival and departure | Nothing else (housekeeping) planned in the flat that day. | "Plan an extra cleaning of Lindenhof Loft 31 tomorrow for Anna" · "Tell Anna a cleaning is already planned tomorrow" | One tap puts an `extra_cleaning` job in the plan; the partner confirms the time. | Guest Communication |
| Services | Parking space | first and last day | The building's parking data (spaces on site, a space that comes with the flat). Station has **no parking calendar**, and says so. | "Check the parking calendar and hold a space for Carlos, 28 Nov–2 Dec" · "Tell Anna there is no parking at Lindenhof Loft 31 and recommend the nearest garage" | A person checks the calendar, holds the space with the reservation number, sends the payment link and shares the garage access **only after payment** (§4 "what goes wrong"). | Guest Communication |

Examples with names come from the data pack at its snapshot (Sat 28 Nov 2026); `{…}` marks the form where the pack has no such case.

Tiers: the action steps go through the normal policy (`approve_late_checkout` / `approve_early_checkin` / `extend_stay` one tap, human_only when they do not fit; `create_job` runs as soon as the card is confirmed). Cards are always one tap at least; Station never does a request on its own unless a lead promoted that action type.

## What the guest sees (templates)

- Texts live in `packages/tickets/src/guest-view/requests.ts` (EN/DE/IT/FR), filled only with times, dates, an item and another flat's public name. The app asks for its own language with `?lang=`.
- "Declined" always carries a reason: Station's check when it was not possible ("Not possible: a new guest arrives at 15:00 and the flat has to be cleaned first."), otherwise "Arbio could not arrange it this time." Staff never type text that reaches the guest.
- Status from the ticket: approved = the request's action is approved or done; declined = it was rejected, a person confirmed Station's "not possible", or the ticket was cancelled; done = the ticket is closed or the work for the request (task) is finished; checking = a person is on it.

## Where it lives

- Core: `IntentKind` `guest_requests_item | _parking | _cleaning`, `RequestCheck` (`domain/request.ts`), plans and cards (`agent/intents.ts`), rules (`config/requests.ts`, RULES.md "Guest requests"), guest texts (`guest-view/requests.ts`).
- API: `POST /guest/intents`, `GET /guest/requests`, `GET /guest/notifications`, `GET /guest/stay` (CONTRACTS.md §5 "Guest requests"); Station's own approval after a promotion (`Station.#applyOnItsOwn`).
- Guest app: `apps/guest/src/screens/Requests.tsx` (catalog, sheets, answer, timeline), Home status line, `ui/RequestToast.tsx`.

## What Arbio must provide later

- **Parking calendar** (spaces per building, holds, bookings), so Station can answer "free" or "full" itself and hold a space; today a person checks.
- **Item inventory per building and storage room** (cots, high chairs, spare bedding and towels, where they are). Today Station only knows the flat's own equipment list and otherwise asks the cleaning partner.
- **Prices and payment links** per request (late check-out, early check-in, parking, extra cleaning; the playbook disagrees on early check-in). Today the app only says "If there is a fee, Arbio tells you before confirming"; there is no payment backend, and a parking hold must not turn into access before payment.
- **Cleaning partner capacity** per day, so "the plan has room" can mean more than "nothing else in this flat that day".
- **A sent-message channel** back to the guest for the human step (today Guest Communication answers through its usual channels; the app shows the status).
