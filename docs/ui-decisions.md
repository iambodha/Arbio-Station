# Guest app — UI decisions

Decided by Yashveer on 2026-11-28. Full design: `docs/superpowers/specs/2026-11-28-guest-ui-design.md`.

| # | Question | Decision |
|---|---|---|
| 1 | Home: chat-first or status-first? | Minimal: greeting, one stay line, a lime answer pill only when we need the guest, then the chat line. Everything else is one tap away. |
| 2 | Brand and fonts | "Arbio" wordmark. Arbio's own guest-hub tokens and fonts (Neue Haas Grotesk Display, Monument Grotesk Mono for uppercase buttons). |
| 3 | Styling | Tailwind v4 mapped to the ark tokens. No shadcn. |
| 4 | Mobile navigation | Bottom tabs: Home, Issues, Requests, Guide, More. |
| 5 | Warmth | Calm and sparse. No boxes or cards: whitespace and thin dividers only. Colours: black, white, lime. |
| 6 | Above the fold | Greeting and whatever needs the guest's answer. |
| 7 | Issue stage | Vertical list: stages and updates in one list. |
| 8 | Action buttons | Both: lime pill on Home, lime block in the issue. |
| 9 | Emergency | Sidebar footer on desktop, red SOS in the mobile top bar. Opens safety steps and Call 112. |
| 10 | Photo upload | Simple picker with camera capture and thumbnails. |
| 11 | Requests | Own tab, styled like Arbio's "Upgrade Your Stay". |
| 12 | Notices | Line on Home when active, plus a list on Issues. Amber = disruption, red = safety. |
| 13 | Not-connected features | Fully clickable with mock data; a small grey "Demo" tag where the data is fake. |
| 14 | Talk to Station | Home chat line opens a full-height conversation; real voice runtime. |
| 15 | History | One combined timeline with filter chips. |
| 16 | Device panel | Own page under More. |
| — | Desktop layout | Text-only sidebar (no background or border), centred column. Not Arbio's single-scroll reservation page. |
| — | Colour meaning | Lime = your turn. Amber = in progress. Red = safety. Nothing else uses colour. |

## Changes during integration (Task 11)

- Settings has a Light / Dark / System choice too, so phones (no sidebar) can change the theme.
- Requests that wait on the guest (pay, confirm, take the offered flat) open by default; an offered alternative flat gets the lime dot (your turn).
- After a guest proposes an entry time, the issue shows "Technician confirmed" and moves to Scheduled once staff confirm (the mock does this after about 10 s).
