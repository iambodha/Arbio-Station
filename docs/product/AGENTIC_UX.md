# Agentic ops v2: what Arbio asked for, and the shared shapes

Arbio wants an **agentic ticketing system**:
- parent ticket → sub tickets;
- clear **ownership**;
- **who did what** tracked;
- building-aware decisions (shower broken + free flat → move the guest, repair is low; no free flat → repair is top priority);
- an **agentic loop that learns**, with a **human in charge whose task is "read and confirm"**.

The backend core already does most of this. Ops v2 must make it obvious and simple, and the agent must feel real.

## Design rules for ops
- **One thing to do, first.** Every ticket page starts with Station's suggestion as one plain sentence, one "why" line, and **Confirm** / **Other options** / **Reject**. Everything else is secondary and collapsed.
- **Plain language only.** Never show file names, ids, config keys or rule references (`units.json unt-…`, `HOW_WE_WORK.md §7.2`, `priority.severityByCategory…`, `ONE TAP`, `cas-…` as headings). Readable labels only: "Unit: Lindenhof Loft 31", "Booking of Anna Z.", "Arbio rule: repairs can wait when nobody is in the flat".
- **Ownership as one line:** "Owner: Guest Communication · nobody yet [Take it]" / "You own this · [Hand over] [Release]".
- **Who did what as one list:** time · actor (person name, or "Station" for the agent, or the guest) · what, in one short line.
- **Station is a visible teammate:** an agent strip at the top of the app ("Station handled 4 things on its own today · 2 need you"), an activity feed, a Learning page.
- **Calm layout:** one column, at most about 880 px wide, generous white space, Arbio ark tokens (`@arbio-station/ui`). Small mono labels only for section titles.

## Shared API additions (FROZEN for this pass; the API agent implements them, the ops agent consumes them)

All are additive. Ops must fall back gracefully when a field is missing.

### DecisionCard: extra fields (in `/inbox`, `/tickets/:id/detail` → `decisions`)

```ts
headline: string;            // one plain sentence, ≤ 100 chars: "Move Anna to Balcony 21 tonight; fix the shower tomorrow"
why: string;                 // one plain sentence: "Balcony 21 is free until Tuesday, so the repair can wait."
basedOn: { kind: 'unit' | 'reservation' | 'conversation' | 'rule' | 'job' | 'knowledge' | 'occupancy' | 'other'; label: string }[]; // readable, no ids
suggestedBy: { kind: 'ai' | 'rules'; model?: string };  // ai = Gemini planner, rules = deterministic planner
optionLabels: { id: string; label: string; plain: string }[]; // recommended first, then alternatives; `plain` = one human sentence per option
```

### GET /agent/summary (staff)
```ts
{ autoHandledToday: number; waitingForYou: number; confirmedRate7d: number | null; proposals7d: number; learnedRules: number }
```

### GET /agent/activity?limit=30 (staff), newest first
```ts
{ items: { id: string; at: string; ticketId: string | null; ticketTitle: string | null;
           kind: 'auto_done' | 'proposed' | 'confirmed' | 'changed' | 'rejected' | 'learned' | 'opened';
           text: string;                       // plain sentence: "Station set the priority to low: Balcony 21 is free"
           actor: { type: 'agent' | 'staff' | 'guest' | 'system'; name: string } }[] }
```

### GET /learning (existing, lead only)

The ops agent reads the real shape in `apps/api/src/station/routes.ts` and `packages/tickets/src/agent/learning*.ts`. The API agent adds a `plain` sentence to each suggestion and autonomy suggestion: `plain: string`, e.g. "You chose 'move the guest' 5 of 5 times when a flat was free. Make it Station's default?".

### TimelineEntry.label

Plain sentences with the actor's name where known. The API agent improves the label text; the shape is unchanged.
